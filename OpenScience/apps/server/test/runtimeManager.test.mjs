import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { AgentRunStore } from "../src/agentRuns.mjs";
import { createWebApiApp } from "../src/server.mjs";
import { assertDockerDataVolumeSupport } from "../src/dockerMounts.mjs";
import { materializeCapsuleMethods } from "../src/capsuleMethods.mjs";
import {
  RUNTIME_KERNEL_NAME,
  RuntimeManager,
  buildRuntimeLaunchPlan,
  capsuleMethodsHostDir,
  capsuleMethodsRuntimePath,
  cleanupDockerContainer,
  childSessionHeads,
  dshProfileInput,
  requestRuntime,
  runtimeCapsuleMethodsDir,
  runtimeContainerName,
  parseByteSize,
  recordPidSample,
  runtimeDshHome,
  runtimeTmpDir,
  syncRuntimeDshProfile,
} from "../src/runtimeManager.mjs";
import { expectedPluginTools, pluginProofMismatch, pluginUpstreamHealth, provenPluginSettings, readRuntimeResponseBody } from "../src/runtimeManager.mjs";
import { renderProfilePatch, runtimeEnvironment } from "../src/dshProfilePatch.mjs";
import { PLUGIN_ID, PLUGIN_REGISTRY, PLUGIN_SUPPORT_SNAPSHOT, pluginEntry, pluginRegistryFrom } from "../src/pluginService.mjs";
import { RUN_CONTEXT_PROTOCOL } from "@evimed/domain";
import { ATTENDANCE_RECEIPTS_KEPT, attendanceInputDigest, attendanceReceiptFor, attendanceReceiptsFileFor, runContextAuthorityPublicKey, verifyRunContextAuthority } from "@evimed/harness-port/run-context-authority";

/** The signed receipt the control plane wrote for one request, from its session's one receipts file. */
async function attendanceReceipt(project, sessionId, requestId) {
  return attendanceReceiptFor(JSON.parse(await readFile(path.join(project.workspaceDir, attendanceReceiptsFileFor(sessionId)), "utf8")), requestId);
}
import { releaseManifestFixture, runtimeReleaseConfig } from "./releaseFixture.mjs";

/**
 * The two provenance rows `runtimeReleasePolicyError` compares that
 * `runtimeReleaseConfig` does not carry: it still exports the retired kernel's
 * version field, which is now `undefined`, so a production launch built from it
 * alone fails on `dshVersion` before it reaches whatever the test is about.
 */
const dshReleaseConfig = Object.freeze({
  ...runtimeReleaseConfig,
  dshVersion: releaseManifestFixture.runtime.dshVersion,
  socketBundleVersion: releaseManifestFixture.runtime.socketVersion,
});

const project = {
  id: "paper1",
  userId: "alice",
  workspaceDir: "/srv/open-science/users/alice/projects/paper1/workspace",
  runtimeDir: "/srv/open-science/users/alice/projects/paper1/runtime",
};

test("a test deployment with the browser proxy uses the hosted permission and UI policy", () => {
  const config = {
    production: false,
    modelGatewayInternalUrl: "http://gateway:8787/internal/model/v1",
    runtimeSandboxEnforcement: "partial",
  };
  const plan = { sandboxMode: "docker", dshHomeDir: "/runtime/dsh-home", capsuleMethodCount: 0 };
  for (const runtimeUiProxyEnabled of [false, true]) {
    const patch = renderProfilePatch(dshProfileInput(
      { ...config, runtimeUiProxyEnabled }, project, plan, "deepseek-flash", "/runtime/workload-token",
    ));
    if (runtimeUiProxyEnabled) {
      assert.match(patch, /defaultPreset: 'evimed-hosted'/);
      assert.match(patch, /- id: ui-settings-models\n  disabled: true/);
      assert.doesNotMatch(patch, /\n      danger-full-access:/);
    } else {
      assert.match(patch, /defaultPreset: 'workspace-write'/);
      assert.doesNotMatch(patch, /- id: ui-settings-models/);
    }
  }
});

test('the control-plane search-hint switch reaches the socket environment through profile input', () => {
  const config = { production: false, modelGatewayInternalUrl: 'http://gateway:8787/internal/model/v1', runtimeSandboxEnforcement: 'partial' };
  const plan = { sandboxMode: 'docker', dshHomeDir: '/runtime/dsh-home', capsuleMethodCount: 0 };
  for (const enabled of [false, true]) {
    const input = dshProfileInput({ ...config, memorySearchHintEnabled: enabled }, project, plan, 'deepseek-flash', '/runtime/workload-token');
    assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_SEARCH_HINT_ENABLED, enabled ? '1' : '0');
  }
});

test('the standing-instruction switch reaches both profile input and the container launch environment', () => {
  const config = { production: false, modelGatewayInternalUrl: 'http://gateway:8787/internal/model/v1', runtimeSandboxEnforcement: 'partial', runtimeSandboxMode: 'docker', runtimeContainerImage: 'evimed-runtime-dsh:test', runtimeNetworkMode: 'bridge' };
  const plan = { sandboxMode: 'docker', dshHomeDir: '/runtime/dsh-home', capsuleMethodCount: 0 };
  for (const enabled of [undefined, false, true]) {
    const input = dshProfileInput({ ...config, memoryStandingInstructionsEnabled: enabled }, project, plan, 'deepseek-flash', '/runtime/workload-token');
    assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_STANDING_INSTRUCTIONS_ENABLED, enabled ? '1' : '0');
    const launch = buildRuntimeLaunchPlan({ ...config, memoryStandingInstructionsEnabled: enabled }, project, 49152);
    assert.ok(launch.args.includes(`EVIMED_MEMORY_STANDING_INSTRUCTIONS_ENABLED=${enabled ? '1' : '0'}`));
  }
});

test("a session that has chosen no thinking intensity starts from the deployment's configured one", () => {
  // The composer's thinking-intensity seat reads the session's own choice, else the model's default effort -- which the adapter takes from this
  // row. So the profile has to carry the deployment's effort, and a session that picked one keeps its own (the kernel stores that per session).
  const config = {
    production: false,
    modelGatewayInternalUrl: "http://gateway:8787/internal/model/v1",
    runtimeSandboxEnforcement: "partial",
  };
  const plan = { sandboxMode: "docker", dshHomeDir: "/runtime/dsh-home", capsuleMethodCount: 0 };
  const patchFor = (settings) => renderProfilePatch(dshProfileInput({ ...config, ...settings }, project, plan, "deepseek-flash", "/runtime/workload-token"));
  assert.match(patchFor({}), /\n    reasoningEffort: 'high'\n/, "unconfigured, the default is high");
  for (const deepseekReasoningEffort of ["off", "low", "high", "max"]) {
    assert.match(patchFor({ deepseekReasoningEffort }), new RegExp(`\\n    reasoningEffort: '${deepseekReasoningEffort}'\\n`));
  }
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeRuntime(projectId, workspaceDir = project.workspaceDir) {
  return {
    kind: RUNTIME_KERNEL_NAME,
    url: `http://127.0.0.1/${projectId}`,
    close: async () => {},
    password: null,
    sandboxMode: "host",
    networkMode: null,
    workspaceDir,
    proxyWorkspaceDir: workspaceDir,
    startedAt: new Date().toISOString(),
    pid: 123,
    exitedAt: null,
  };
}

for (const mode of ["ordinary", "composite", "personal"]) {
  test(`actual startup ${mode} preserves the selected personal preparation boundary`, async () => {
    const manager = new RuntimeManager({ runtimeProvider: "docker", runtimeMode: "kernel", dataDir: "/unused-test-data" });
    const personal = { reference: null, pins: [], revision: 7 };
    const composite = { identity: { baseRuntimeImageDigest: "sha256:" + "a".repeat(64) },
      bindings: { personalRevision: 7 }, projection: { plugins: [], personal: { reference: null, pins: [] } } };
    const frozenComposite = structuredClone(composite);
    let preparationCalls = 0;
    let preparedRevision = 7;
    manager.personalSkillGenerations = { prepareForRuntime: async () => {
      preparationCalls += 1;
      preparedRevision += 1;
      return personal;
    } };
    manager.syncCapsuleMethods = async () => ({ count: 0 });
    const boundary = new Error("Stop before container or kernel startup");
    let plan;
    manager.provider = { preflight: async () => {}, prepare: async (_project, input) => { plan = input; throw boundary; } };
    const key = manager.key(project);
    if (mode === "composite") manager.extensionGenerationOverrides.set(key, composite);
    if (mode === "personal") manager.personalSkillOverrides.set(key, personal);
    await assert.rejects(manager.startKernel(project), error => error === boundary);
    assert.equal(preparationCalls, mode === "ordinary" ? 1 : 0);
    assert.equal(preparedRevision, mode === "ordinary" ? 8 : 7);
    assert.equal(plan.personalSkillGeneration, mode === "composite" ? null : personal);
    assert.equal(plan.extensionGeneration, mode === "composite" ? composite : null);
    assert.deepEqual(composite, frozenComposite);
    assert.deepEqual(personal, { reference: null, pins: [], revision: 7 });
  });
}

test("composite override still verifies its frozen personal reference before provider startup", async () => {
  const manager = new RuntimeManager({ runtimeProvider: "docker", runtimeMode: "kernel", dataDir: "/unused-test-data" });
  let preparationCalls = 0;
  let providerCalls = 0;
  manager.personalSkillGenerations = { prepareForRuntime: async () => { preparationCalls += 1; return null; } };
  manager.syncCapsuleMethods = async () => ({ count: 0 });
  manager.provider = { preflight: async () => {}, prepare: async () => { providerCalls += 1; } };
  manager.extensionGenerationOverrides.set(manager.key(project), {
    identity: { baseRuntimeImageDigest: "sha256:" + "a".repeat(64) },
    projection: { plugins: [], personal: { reference: { ownerHash: "foreign-owner" }, pins: [] } },
  });
  await assert.rejects(manager.startKernel(project), { code: "extension_contract_invalid" });
  assert.equal(preparationCalls, 0);
  assert.equal(providerCalls, 0);
});

async function fakeDockerRmBin(root) {
  const bin = path.join(root, "docker-rm-stub.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] !== "rm" || args[1] !== "-f") {
  console.error("unexpected command: " + args.join(" "));
  process.exit(2);
}

if (process.env.RM_MODE === "removed") {
  console.log(args[2]);
  process.exit(0);
}
if (process.env.RM_MODE === "missing") {
  console.error("Error: No such container: " + args[2]);
  process.exit(1);
}
console.error("permission denied while connecting to the container socket");
process.exit(125);
`,
    { mode: 0o755 },
  );
  return bin;
}

async function fakeDockerInfoBin(root, version) {
  const bin = path.join(root, `docker-info-${version.replace(/[^0-9]/g, "-")}.mjs`);
  await writeFile(
    bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "info") {
  process.stdout.write(${JSON.stringify(`${version}\n`)});
  process.exit(0);
}
process.exit(2);
`,
    { mode: 0o755 },
  );
  return bin;
}


/** Records, at the moment `docker run` is invoked, whether the control plane
 *  had already written the generated profile into the host directory that
 *  becomes `$DSH_HOME`. The container is built from an image that carries no
 *  gateway address, no MCP command and no model: if the patch is not on disk
 *  before the container starts, the kernel boots and can satisfy nothing. */
async function fakeDockerProfileOrderBin(root) {
  const bin = path.join(root, "docker-profile-order-stub.mjs");
  await writeFile(
    bin,
    String.raw`#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { parse } from ${JSON.stringify(import.meta.resolve("yaml"))};

const args = process.argv.slice(2);
if (args[0] === "rm") {
  process.stderr.write("Error: No such container: " + args[2] + "\n");
  process.exit(1);
}
if (args[0] !== "run") process.exit(2);
const mount = args.find((arg) => arg.includes(",dst=/runtime"));
const runtimeRoot = mount.slice(mount.indexOf("src=") + 4, mount.indexOf(",dst="));
const patch = path.join(runtimeRoot, "dsh-home", "control-plane-patch.yml");
const credentials = path.join(runtimeRoot, "dsh-home", ".credentials.yaml");
const present = fs.existsSync(patch) && fs.existsSync(credentials);
fs.writeFileSync(process.env.RUNTIME_ORDER_LOG, present ? "present" : "absent");
if (!present) process.exit(0);
const rows = parse(fs.readFileSync(patch, "utf8"));
// 0.1.7: presets are rows, and the registry row names the default. There are
// no preset roots any more; the preset itself ships in the socket bundle.
const preset = rows.find((row) => row.id === "agent-preset-registry").config;
if (preset.default !== "evimed-universal" || rows.some((row) => row.id === "agent-presets")) process.exit(3);
if (!rows.flatMap((row) => row.insert ?? []).some((row) => row.id === "mcp-evimed")) process.exit(4);
const store = parse(fs.readFileSync(credentials, "utf8"));
const secret = Buffer.from(store.records["client-connection/browser-session"].payload.secret, "base64url");
if (secret.length !== 32) process.exit(5);
const socketPath = path.join(runtimeRoot, "control", "dsh.sock");
const sessions = [];
function authenticated(req) {
  const name = "dsh-auth-" + createHash("sha256").update(req.headers.host).digest("base64url");
  const value = String(req.headers.cookie ?? "").split("; ").find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
  if (!value) return false;
  const [version, body, signature] = value.split(".");
  if (version !== "v1" || !body || !signature) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  return payload.authority === req.headers.host && payload.version === 1 && payload.expiresAt > Date.now();
}
const server = http.createServer(async (req, res) => {
  if (!authenticated(req)) { req.resume(); res.writeHead(401); res.end(); return; }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const envelope = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  let value;
  if (req.url === "/api/session/create") {
    const request = envelope.payload.args.request;
    if (request.agentPreset !== preset.default) { res.writeHead(400); res.end(); return; }
    value = { sessionId: "authenticated-session" };
    sessions.push({ ...value, running: false });
  } else if (req.url === "/api/session/list") value = { items: sessions };
  else { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "server-response", result: { ok: true, value } }));
});
process.on("SIGTERM", () => server.close(() => { fs.rmSync(socketPath, { force: true }); process.exit(0); }));
server.listen(socketPath);
`,
    { mode: 0o755 },
  );
  return bin;
}

async function fakeDockerBootstrapOrderBin(root) {
  const bin = path.join(root, "docker-bootstrap-order-stub.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
import fs from "node:fs";

const args = process.argv.slice(2);
fs.appendFileSync(process.env.RUNTIME_ORDER_LOG, args[0] + "\\n");
if (args[0] === "rm") process.exit(0);
if (args[0] === "run") process.exit(0);
process.exit(2);
`,
    { mode: 0o755 },
  );
  return bin;
}

/** Logs every subcommand and refuses to remove the container, the way a docker
 *  socket the server may not write to does. */
async function fakeDockerCleanupFailureBin(root) {
  const bin = path.join(root, "docker-cleanup-failure-stub.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
import fs from "node:fs";

const args = process.argv.slice(2);
fs.appendFileSync(process.env.RUNTIME_ORDER_LOG, args[0] + "\\n");
if (args[0] === "rm") {
  process.stderr.write("permission denied while connecting to the container socket\\n");
  process.exit(125);
}
process.exit(0);
`,
    { mode: 0o755 },
  );
  return bin;
}

async function fakeUnixRuntimeDockerBin(root) {
  const bin = path.join(root, "docker-unix-runtime.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "info") {
  process.stdout.write("26.0.0\\n");
  process.exit(0);
}
if (args[0] === "rm") process.exit(0);
if (args[0] !== "run") process.exit(2);

const mount = args.find((arg) => arg.includes(",dst=/runtime-control"));
if (!mount) process.exit(3);
const fields = Object.fromEntries(mount.split(",").map((part) => {
  const index = part.indexOf("=");
  return index === -1 ? [part, ""] : [part.slice(0, index), part.slice(index + 1)];
}));
const runtimeRoot = fields.type === "volume"
  ? path.join(process.env.FAKE_VOLUME_ROOT, fields["volume-subpath"])
  : fields.src;
const socketPath = path.join(runtimeRoot, "dsh.sock");
fs.mkdirSync(path.dirname(socketPath), { recursive: true });
fs.rmSync(socketPath, { force: true });

const server = http.createServer((req, res) => {
  // The readiness probe is one real wire call now: DSH serves no /config, and
  // a probe that accepted a 404 hid both that and the race where the port is
  // bound before /api is mounted.
  if (req.url.startsWith("/api/session/list")) {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "server-response", result: { ok: true, value: { items: [] } } }));
    return;
  }
  if (req.url.startsWith("/config")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ready: true }));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});
const stop = () => server.close(() => {
  fs.rmSync(socketPath, { force: true });
  process.exit(0);
});
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
server.listen(socketPath);
`,
    { mode: 0o755 },
  );
  // Initialize the executable fixture before testing synchronous Docker availability.
  const initialized = await promisify(execFile)(bin, ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(initialized.stdout.trim(), "26.0.0");
  assert.equal(initialized.stderr, "");
  return bin;
}

test("actual Docker launch environment carries attendance public authority without its signing secret", () => {
  const secret = "api-only-runtime-attendance-secret";
  const config = { runtimeSandboxMode: "docker", runtimeContainerBin: "docker", runtimeContainerImage: "evimed-runtime-dsh:test", runtimeTransport: "unix", runtimeNetworkMode: "none", modelGatewaySigningSecret: secret };
  const local = buildRuntimeLaunchPlan(config, project, 49152);
  const key = runContextAuthorityPublicKey(secret);
  assert.equal(local.attendancePublicKey, key);
  for (const expected of [`EVIMED_ATTENDANCE_PUBLIC_KEY=${key}`, `EVIMED_ATTENDANCE_USER_ID=${project.userId}`, `EVIMED_ATTENDANCE_PROJECT_ID=${project.id}`]) {
    assert.ok(local.args.includes(expected), expected);
  }
  assert.ok(!local.args.some((arg) => String(arg).includes(secret)));
  const controller = buildRuntimeLaunchPlan({ ...config, modelGatewaySigningSecret: "" }, project, 49152, { attendancePublicKey: key });
  assert.equal(controller.attendancePublicKey, key);
  assert.ok(controller.args.includes(`EVIMED_ATTENDANCE_PUBLIC_KEY=${key}`));
});

test("buildRuntimeLaunchPlan generates a container sandbox launch command", () => {
  const plan = buildRuntimeLaunchPlan(
    {
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeTransport: "unix",
      runtimeNetworkMode: "bridge",
      runtimeCpuLimit: "1.5",
      runtimeMemoryLimit: "2g",
      runtimePidsLimit: 128,
      runtimeNoNewPrivileges: true,
      runtimeCapDrop: "ALL",
      runtimeReadOnlyRoot: true,
      runtimeTmpfs: "/tmp:rw,nosuid,nodev,size=64m",
      runtimeContainerUser: "1000:1000",
      allowRuntimeHostNetwork: false,
    },
    project,
    49152,
  );

  assert.equal(plan.command, "docker");
  assert.equal(plan.sandboxMode, "docker");
  assert.equal(plan.containerName, runtimeContainerName(project));
  assert.equal(plan.proxyWorkspaceDir, "/workspace");
  // No `--rm`, deliberately. Docker deletes the container the instant it dies,
  // so `docker inspect` finds nothing and the exit code, the OOM flag and the
  // last output are gone before anything asks. A 19-minute run ended with no
  // explanation available from any source — the corpse was already deleted and
  // this host's `docker events` keeps no history. Removal moved into the exit
  // handler, after the record is written.
  assert.deepEqual(plan.args.slice(0, 6), ["run", "--init", "--name", plan.containerName, "--label", "open-science.web.runtime=true"]);
  assert.equal(plan.args.includes("--rm"), false, "a container deleted on death cannot be asked why it died");
  assert.ok(plan.args.includes(`open-science.user=${project.userId}`));
  assert.ok(plan.args.includes(`open-science.project=${project.id}`));
  assert.ok(plan.args.includes("--security-opt"));
  assert.ok(plan.args.includes("no-new-privileges"));
  assert.ok(plan.args.includes("--cap-drop"));
  assert.ok(plan.args.includes("ALL"));
  assert.ok(plan.args.includes("--pids-limit"));
  assert.ok(plan.args.includes("128"));
  assert.ok(plan.args.includes("--read-only"));
  assert.ok(plan.args.includes("--tmpfs"));
  assert.ok(plan.args.includes("/tmp:rw,nosuid,nodev,size=64m"));
  assert.ok(plan.args.includes("--user"));
  assert.ok(plan.args.includes("1000:1000"));
  assert.ok(plan.args.includes("--network"));
  assert.ok(plan.args.includes("bridge"));
  assert.ok(plan.args.includes("--cpus"));
  assert.ok(plan.args.includes("1.5"));
  assert.ok(plan.args.includes("--memory"));
  assert.ok(plan.args.includes("2g"));
  // Nothing is published. The kernel's web host binds loopback inside the
  // container, so a published port maps to an interface nothing listens on; the
  // port travels as environment and the control plane dials the unix socket.
  assert.equal(plan.args.includes("--publish"), false);
  assert.ok(plan.args.includes("OPEN_SCIENCE_RUNTIME_PORT=49152"));
  assert.ok(plan.args.includes(`type=bind,src=${project.workspaceDir},dst=/workspace`));
  assert.ok(plan.args.includes("HOME=/runtime/home"));
  assert.equal(plan.args.at(-2), "evimed-runtime-dsh:test");
  assert.equal(plan.args.at(-1), "open-science-dsh-serve");
  assert.ok(plan.runtimeDirs.includes(path.join(project.runtimeDir, "container-runtime")));
  assert.ok(plan.runtimeDirs.includes(path.join(project.runtimeDir, "container-runtime/home")));
});

test("the GEO method pack is a skill root of a 循证 GEO project's runtime and of no other", async () => {
  // 51 skills were 60% of the model's skill catalogue in every session (2026-10-14 audit, measured by
  // scripts/ops/skill-catalogue-size.mjs). The preset mounts the pack's root only where EVIMED_GEO_SKILLS=1, and the control
  // plane says per project: the launch plan carries the answer it was given, and `geoSkillsFor` is where it is read.
  const config = {
    runtimeSandboxMode: "docker", runtimeContainerBin: "docker", runtimeContainerImage: "evimed-runtime-dsh:test", runtimeTransport: "unix",
    runtimeNetworkMode: "bridge", runtimeCpuLimit: "1.5", runtimeMemoryLimit: "2g", runtimePidsLimit: 128, runtimeNoNewPrivileges: true,
    runtimeCapDrop: "ALL", runtimeReadOnlyRoot: true, runtimeTmpfs: "/tmp:rw,nosuid,nodev,size=64m", runtimeContainerUser: "1000:1000",
    allowRuntimeHostNetwork: false,
  };
  const ordinary = buildRuntimeLaunchPlan(config, project, 49152);
  const geo = buildRuntimeLaunchPlan(config, project, 49152, { geoSkills: true });
  assert.ok(ordinary.args.includes("EVIMED_GEO_SKILLS=0"), "a project nobody said is a GEO project sends the explicit no");
  assert.equal(ordinary.args.includes("EVIMED_GEO_SKILLS=1"), false);
  assert.ok(geo.args.includes("EVIMED_GEO_SKILLS=1"));
  assert.equal(geo.args.includes("EVIMED_GEO_SKILLS=0"), false);
  assert.equal(ordinary.geoSkills, false);
  assert.equal(geo.geoSkills, true, "the plan keeps the answer it was built with: the controller call and a cloud session's environment read it there");
  assert.equal(buildRuntimeLaunchPlan(config, project, 49152, { geoSkills: "yes" }).geoSkills, false, "only a boolean true mounts the pack");

  const open = { geoEnabled: true, geoAudience: "all" };
  const seen = [];
  const manager = new RuntimeManager(open);
  assert.equal(await manager.geoSkillsFor(project), false, "no lookup assigned (the module is off): no pack");
  manager.geoProjectOf = async (userId, projectId) => { seen.push([userId, projectId]); return projectId === "paper1"; };
  assert.equal(await manager.geoSkillsFor(project), true);
  assert.deepEqual(seen, [["alice", "paper1"]], "asked about the control-plane project of the runtime, by its owner");
  assert.equal(await manager.geoSkillsFor({ ...project, id: "paper2" }), false);
  manager.geoProjectOf = async () => { throw new Error("database unavailable"); };
  assert.equal(await manager.geoSkillsFor(project), false, "a lookup that fails launches the conversation without the pack instead of waiting on it");
  manager.geoProjectOf = async () => 1;
  assert.equal(await manager.geoSkillsFor(project), false, "only a true answer counts");
  const closed = new RuntimeManager({ geoEnabled: true, geoAudience: "operators", operatorUsers: ["someone-else"], geoPreviewUsers: [] });
  closed.geoProjectOf = async () => true;
  assert.equal(await closed.geoSkillsFor(project), false, "an account the module is not open to gets no pack, whatever the project");
  const off = new RuntimeManager({ geoEnabled: false });
  off.geoProjectOf = async () => true;
  assert.equal(await off.geoSkillsFor(project), false);
});

test("buildRuntimeLaunchPlan shares only project volume subpaths over a Unix socket", () => {
  const dataDir = "/data";
  const volumeProject = {
    ...project,
    rootDir: "/data/users/alice/projects/paper1",
    workspaceDir: "/data/users/alice/projects/paper1/workspace/session-1",
    runtimeDir: "/data/users/alice/projects/paper1/runtime",
  };
  const plan = buildRuntimeLaunchPlan(
    {
      dataDir,
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeDataVolume: "open-science-data",
      runtimeTransport: "unix",
      runtimeNetworkMode: "none",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
    },
    volumeProject,
    4096,
  );

  assert.equal(plan.runtimeUrl, "http://dsh.runtime");
  assert.equal(plan.socketPath, "/data/.runtime-sockets/810502d24441cfd45914a2ac/dsh.sock");
  assert.equal(plan.args.includes("--publish"), false);
  assert.ok(
    plan.args.includes(
      "type=volume,src=open-science-data,dst=/workspace,volume-subpath=users/alice/projects/paper1/workspace/session-1",
    ),
  );
  assert.ok(
    plan.args.includes(
      "type=volume,src=open-science-data,dst=/runtime,volume-subpath=users/alice/projects/paper1/runtime/container-runtime",
    ),
  );
  assert.ok(
    plan.args.includes(
      "type=volume,src=open-science-data,dst=/runtime-control,volume-subpath=.runtime-sockets/810502d24441cfd45914a2ac",
    ),
  );
  assert.ok(plan.args.includes("OPEN_SCIENCE_RUNTIME_SOCKET=/runtime-control/dsh.sock"));
  assert.equal(plan.args.at(-1), "open-science-dsh-serve");
});

test("buildRuntimeLaunchPlan rejects unsafe volume names and paths outside the data volume", () => {
  const base = {
    dataDir: "/data",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: "docker",
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeDataVolume: "open-science-data",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
  };
  assert.throws(
    () => buildRuntimeLaunchPlan({ ...base, runtimeDataVolume: "unsafe/volume" }, project, 4096),
    (error) => error?.code === "invalid_runtime_data_volume",
  );
  assert.throws(
    () => buildRuntimeLaunchPlan(base, project, 4096),
    (error) => error?.code === "runtime_data_path_outside_volume",
  );
});

test("Unix runtime sockets use a bounded hashed path for long tenant and project identifiers", () => {
  const userId = "u".repeat(64);
  const projectId = "p".repeat(64);
  const dataDir = "/data";
  const rootDir = path.join(dataDir, "users", userId, "projects", projectId);
  const plan = buildRuntimeLaunchPlan(
    {
      dataDir,
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeDataVolume: "open-science-data",
      runtimeTransport: "unix",
      runtimeNetworkMode: "none",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
    },
    {
      id: projectId,
      userId,
      rootDir,
      workspaceDir: path.join(rootDir, "workspace"),
      runtimeDir: path.join(rootDir, "runtime"),
    },
    4096,
  );

  assert.ok(Buffer.byteLength(plan.socketPath) < 108);
  assert.match(plan.socketPath, /^\/data\/\.runtime-sockets\/[a-f0-9]{24}\/dsh\.sock$/);
  assert.equal(plan.socketPath.includes(userId), false);
  assert.equal(plan.socketPath.includes(projectId), false);
});

test("named-volume subpaths require Docker Engine 26 or newer", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-docker-version-"));
  try {
    const oldDocker = await fakeDockerInfoBin(tmp, "25.0.5");
    const currentDocker = await fakeDockerInfoBin(tmp, "26.0.0");
    assert.throws(
      () =>
        assertDockerDataVolumeSupport({
          runtimeDataVolume: "open-science-data",
          runtimeContainerBin: oldDocker,
        }),
      (error) => error?.code === "runtime_volume_subpath_unsupported",
    );
    assert.deepEqual(
      assertDockerDataVolumeSupport({
        runtimeDataVolume: "open-science-data",
        runtimeContainerBin: currentDocker,
      }),
      { version: "26.0.0", major: 26 },
    );
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("requestRuntime carries HTTP and streaming bodies over a Unix socket", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-runtime-socket-"));
  const socketPath = path.join(tmp, "dsh.sock");
  const server = createServer((req, res) => {
    assert.equal(req.url, "/event?directory=%2Fworkspace");
    assert.equal(req.headers.authorization, "Basic test");
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: ready\n\n");
    res.end("data: done\n\n");
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    const response = await requestRuntime(
      { url: "http://dsh.runtime", socketPath },
      "http://dsh.runtime/event?directory=%2Fworkspace",
      { headers: { authorization: "Basic test" } },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    assert.equal(await new Response(response.body).text(), "data: ready\n\ndata: done\n\n");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("RuntimeManager reads authoritative kernel session status without waking a stopped runtime", async () => {
  // The retired kernel answered `GET /session/status` with a typed status per
  // session, and this test pinned three of them plus the refusal to invent one
  // for a type it did not know. DSH has no such endpoint: `session/list` says
  // which sessions are running, and everything else is idle. The two halves
  // worth keeping are unchanged — a status is read from the kernel rather than
  // guessed, and an answer that cannot be read is an error rather than a
  // fabricated `idle`.
  let running = ["ses_busy"];
  let malformed = false;
  const server = createServer((req, res) => {
    assert.equal(req.url, "/api/session/list");
    req.resume();
    if (malformed) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("not json at all");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      type: "server-response",
      result: { ok: true, value: { items: running.map((sessionId) => ({ sessionId, running: true })) } },
    }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const runtimeProject = { ...project, rootDir: "/srv/open-science/users/alice/projects/paper1" };
  const manager = new RuntimeManager({ maxJsonBytes: 1024 * 1024, runtimeIdleTimeoutMs: 0 });
  const runtime = {
    ...fakeRuntime(runtimeProject.id, runtimeProject.workspaceDir),
    url: `http://127.0.0.1:${address.port}`,
    project: runtimeProject,
  };
  manager.runtimes.set(manager.key(runtimeProject), runtime);
  try {
    assert.equal(await manager.sessionStatus(runtimeProject, "ses_busy", { wake: false }), "busy");
    assert.equal(await manager.sessionStatus(runtimeProject, "ses_idle", { wake: false }), "idle");
    running = [];
    assert.equal(await manager.sessionStatus(runtimeProject, "ses_busy", { wake: false }), "idle");

    malformed = true;
    await assert.rejects(
      () => manager.sessionStatus(runtimeProject, "ses_busy", { wake: false }),
      (error) => error?.code === "runtime_wire_protocol_mismatch",
    );

    // And a stopped runtime is never woken to answer a monitoring read.
    malformed = false;
    manager.runtimes.delete(manager.key(runtimeProject));
    let starts = 0;
    manager.start = async () => { starts += 1; throw new Error("must not start"); };
    await assert.rejects(
      () => manager.sessionStatus(runtimeProject, "ses_busy", { wake: false }),
      (error) => error?.code === "runtime_not_running",
    );
    assert.equal(starts, 0);
  } finally {
    await manager.closeAll();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("RuntimeManager retries when an individual readiness probe stalls", { timeout: 3_000 }, async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-runtime-readiness-"));
  const socketPath = path.join(tmp, "dsh.sock");
  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    if (requests === 1) return;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ready: true }));
  });
  const manager = new RuntimeManager({ runtimeProxyConnectTimeoutMs: 1_500 });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    await manager.waitUntilReady({
      url: "http://dsh.runtime",
      socketPath,
      password: null,
      child: { exitCode: null, signalCode: null },
      spawnError: null,
    });
    assert.equal(requests, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("RuntimeManager starts and stops a volume-backed Docker runtime over a Unix socket", async () => {
  const tmp = await mkdtemp("/tmp/osrt-");
  const dataDir = path.join(tmp, "data");
  const projectRoot = path.join(dataDir, "users", "alice", "projects", "paper1");
  const runtimeProject = {
    id: "paper1",
    userId: "alice",
    rootDir: projectRoot,
    baseDir: path.join(projectRoot, "workspace"),
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
    metaDir: path.join(projectRoot, ".openscience"),
  };
  await Promise.all([
    mkdir(runtimeProject.workspaceDir, { recursive: true }),
    mkdir(runtimeProject.runtimeDir, { recursive: true }),
    mkdir(runtimeProject.metaDir, { recursive: true }),
  ]);
  const docker = await fakeUnixRuntimeDockerBin(tmp);
  const previousRoot = process.env.FAKE_VOLUME_ROOT;
  process.env.FAKE_VOLUME_ROOT = dataDir;
  const manager = new RuntimeManager({
    dataDir,
    deepseekProviderEnabled: false,
    deepseekModel: "deepseek-v4-pro",
    modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
    production: false,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: docker,
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeDataVolume: "open-science-data",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    runtimeNoNewPrivileges: true,
    runtimeCapDrop: "ALL",
    runtimeReadOnlyRoot: true,
    runtimeTmpfs: "/tmp:rw,nosuid,nodev,size=16m",
    runtimeSkillDirs: [],
    allowRuntimeHostNetwork: false,
    runtimeProxyConnectTimeoutMs: 3_000,
    runtimeQuotaCheckIntervalMs: 0,
    runtimeIdleTimeoutMs: 0,
    maxProjectBytes: 1024 * 1024,
    maxProjectUsageScanEntries: 100,
    maxLogFileBytes: 1024 * 1024,
  });
  try {
    const runtime = await manager.start(runtimeProject);
    assert.equal(runtime.kind, RUNTIME_KERNEL_NAME);
    assert.equal(runtime.url, "http://dsh.runtime");
    assert.match(runtime.socketPath, /[/\\]\.runtime-sockets[/\\][a-f0-9]{24}[/\\]dsh\.sock$/);
    const response = await requestRuntime(runtime, `${runtime.url}/config`);
    assert.equal(response.status, 200);
    assert.deepEqual(await new Response(response.body).json(), { ready: true });

    await manager.stop(runtimeProject);
    await assert.rejects(() => readFile(runtime.socketPath), (error) => error?.code === "ENOENT");
  } finally {
    await manager.closeAll();
    if (previousRoot == null) delete process.env.FAKE_VOLUME_ROOT;
    else process.env.FAKE_VOLUME_ROOT = previousRoot;
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("RuntimeManager refuses a symlinked project runtime socket", async () => {
  const tmp = await mkdtemp("/tmp/osrt-link-");
  const dataDir = path.join(tmp, "data");
  const projectRoot = path.join(dataDir, "users", "alice", "projects", "paper1");
  const runtimeDir = path.join(projectRoot, "runtime");
  const socketPath = path.join(dataDir, ".runtime-sockets", "810502d24441cfd45914a2ac", "dsh.sock");
  const socketTarget = path.join(tmp, "outside.sock");
  await Promise.all([
    mkdir(path.join(projectRoot, "workspace"), { recursive: true }),
    mkdir(path.dirname(socketPath), { recursive: true }),
    mkdir(path.join(projectRoot, ".openscience"), { recursive: true }),
  ]);
  await symlink(socketTarget, socketPath);
  const docker = await fakeDockerInfoBin(tmp, "26.0.0");
  const manager = new RuntimeManager({
    dataDir,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: docker,
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeDataVolume: "open-science-data",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    runtimeSkillDirs: [],
    allowRuntimeHostNetwork: false,
  });
  try {
    await assert.rejects(
      () =>
        manager.startKernel({
          id: "paper1",
          userId: "alice",
          rootDir: projectRoot,
          workspaceDir: path.join(projectRoot, "workspace"),
          runtimeDir,
          metaDir: path.join(projectRoot, ".openscience"),
        }),
      (error) => error?.code === "runtime_socket_symlink",
    );
  } finally {
    await manager.closeAll();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("buildRuntimeLaunchPlan can disable read-only root for incompatible images", () => {
  const plan = buildRuntimeLaunchPlan(
    {
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeNetworkMode: "bridge",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      runtimeReadOnlyRoot: false,
      runtimeTmpfs: "",
      allowRuntimeHostNetwork: false,
    },
    project,
    49152,
  );

  assert.equal(plan.args.includes("--read-only"), false);
  assert.equal(plan.args.includes("--tmpfs"), false);
});

test("cleanupDockerContainer distinguishes removed, missing, and failed containers", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "open-science-docker-rm-"));
  try {
    const docker = await fakeDockerRmBin(tmp);
    const plan = {
      command: docker,
      containerName: "open-science-test-container",
      cwd: tmp,
      env: { ...process.env, RM_MODE: "removed" },
    };

    let result = await cleanupDockerContainer(plan);
    assert.equal(result.cleaned, true);
    assert.equal(result.failed, false);
    assert.equal(result.reason, "removed");

    result = await cleanupDockerContainer({ ...plan, env: { ...process.env, RM_MODE: "missing" } });
    assert.equal(result.cleaned, false);
    assert.equal(result.missing, true);
    assert.equal(result.failed, false);
    assert.equal(result.reason, "missing");

    result = await cleanupDockerContainer({ ...plan, env: { ...process.env, RM_MODE: "failed" } });
    assert.equal(result.cleaned, false);
    assert.equal(result.missing, false);
    assert.equal(result.failed, true);
    assert.equal(result.reason, "rm_failed");
    assert.match(result.error, /permission denied/);
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("RuntimeManager startup cleanup removes stale docker runtime state", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "open-science-runtime-orphan-"));
  try {
    const docker = await fakeDockerRmBin(tmp);
    const projectRoot = path.join(tmp, "users", "alice", "projects", "paper1");
    const currentProject = {
      id: "paper1",
      userId: "alice",
      rootDir: projectRoot,
      workspaceDir: path.join(projectRoot, "workspace"),
      runtimeDir: path.join(projectRoot, "runtime"),
      metaDir: path.join(projectRoot, ".openscience"),
    };
    await mkdir(currentProject.workspaceDir, { recursive: true });
    await mkdir(currentProject.runtimeDir, { recursive: true });
    await mkdir(currentProject.metaDir, { recursive: true });
    await writeFile(
      path.join(currentProject.metaDir, "runtime-state.json"),
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        userId: "alice",
        projectId: "paper1",
        event: "started",
        running: true,
        kind: RUNTIME_KERNEL_NAME,
        startedAt: "2026-07-09T00:00:00.000Z",
        pid: null,
        exitedAt: null,
        sandboxMode: "docker",
        networkMode: "bridge",
        containerName: "open-science-stale",
        skillsCopied: 1,
      }),
      "utf8",
    );

    const manager = new RuntimeManager({
      runtimeMode: "kernel",
      runtimeContainerBin: docker,
      runtimeNetworkMode: "bridge",
      maxLogFileBytes: 1024 * 1024,
    });
    const previousMode = process.env.RM_MODE;
    process.env.RM_MODE = "removed";
    let summary;
    try {
      summary = await manager.cleanupOrphanedRuntimes([currentProject]);
    } finally {
      if (previousMode == null) delete process.env.RM_MODE;
      else process.env.RM_MODE = previousMode;
    }

    assert.deepEqual(summary, { scanned: 1, skipped: 0, cleaned: 1, missing: 0, failed: 0 });
    const state = JSON.parse(await readFile(path.join(currentProject.metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.event, "orphan_cleanup");
    assert.equal(state.running, false);
    assert.equal(state.containerName, "open-science-stale");
    assert.equal(state.error, null);
    const logs = (await readFile(path.join(currentProject.metaDir, "runtime.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(logs.some((row) => row.event === "startup_orphan_cleanup" && row.result === "removed"));
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("RuntimeManager startup cleanup records failed stale docker cleanup", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "open-science-runtime-orphan-fail-"));
  try {
    const docker = await fakeDockerRmBin(tmp);
    const projectRoot = path.join(tmp, "users", "alice", "projects", "paper1");
    const currentProject = {
      id: "paper1",
      userId: "alice",
      rootDir: projectRoot,
      workspaceDir: path.join(projectRoot, "workspace"),
      runtimeDir: path.join(projectRoot, "runtime"),
      metaDir: path.join(projectRoot, ".openscience"),
    };
    await mkdir(currentProject.workspaceDir, { recursive: true });
    await mkdir(currentProject.runtimeDir, { recursive: true });
    await mkdir(currentProject.metaDir, { recursive: true });
    await writeFile(
      path.join(currentProject.metaDir, "runtime-state.json"),
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        userId: "alice",
        projectId: "paper1",
        event: "starting",
        running: false,
        kind: RUNTIME_KERNEL_NAME,
        startedAt: null,
        pid: null,
        exitedAt: null,
        sandboxMode: "docker",
        networkMode: "bridge",
        containerName: "open-science-stale",
      }),
      "utf8",
    );

    const manager = new RuntimeManager({
      runtimeMode: "kernel",
      runtimeContainerBin: docker,
      runtimeNetworkMode: "bridge",
      maxLogFileBytes: 1024 * 1024,
    });
    const previousMode = process.env.RM_MODE;
    delete process.env.RM_MODE;
    let summary;
    try {
      summary = await manager.cleanupOrphanedRuntimes([currentProject]);
    } finally {
      if (previousMode == null) delete process.env.RM_MODE;
      else process.env.RM_MODE = previousMode;
    }

    assert.deepEqual(summary, { scanned: 1, skipped: 0, cleaned: 0, missing: 0, failed: 1 });
    const state = JSON.parse(await readFile(path.join(currentProject.metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.event, "failed");
    assert.equal(state.running, false);
    assert.equal(state.error, "runtime_cleanup_failed");
    const logs = (await readFile(path.join(currentProject.metaDir, "runtime.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(logs.some((row) => row.event === "startup_orphan_cleanup_failed" && /permission denied/.test(row.error)));
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});



test("the runtime bootstrap refuses a symlinked $DSH_HOME instead of writing credentials through it", async () => {
  // What is left of "reject a symlinked deployment target" now that nothing is
  // copied into a project. The kernel's whole per-project configuration is one
  // directory the control plane writes before the container starts, and it
  // holds the gateway token and the workload token: a symlink anywhere along
  // that path would place both outside the project.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-dsh-home-link-"));
  try {
    const projectRoot = path.join(tmp, "project");
    const outside = path.join(tmp, "outside");
    await mkdir(path.join(projectRoot, "runtime"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, path.join(projectRoot, "runtime", "dsh-home"));

    await assert.rejects(
      () => syncRuntimeDshProfile(
        {
          deepseekProviderEnabled: true,
          deepseekModel: "deepseek-v4-pro",
          modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
          modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
          evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
          evimedWorkloadTokenTtlSeconds: 300,
          runtimeSandboxEnforcement: "full",
          production: false,
        },
        { id: "paper1", userId: "alice", rootDir: projectRoot, workspaceDir: path.join(projectRoot, "workspace") },
        {
          sandboxMode: "docker",
          dshHomeDir: path.join(projectRoot, "runtime", "dsh-home"),
          proxyWorkspaceDir: "/workspace",
        },
      ),
      /symbolic links are not allowed/,
    );
    assert.deepEqual(await readdir(outside), [], "nothing may be written through the link");
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});








test("RuntimeManager cleans stale containers before bootstrap and records bootstrap failures without spawning", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-rt-boot-fail-"));
  const projectRoot = path.join(tmp, "project");
  const runtimeProject = {
    ...project,
    rootDir: projectRoot,
    baseDir: path.join(projectRoot, "workspace"),
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
    metaDir: path.join(projectRoot, ".openscience"),
  };
  const docker = await fakeDockerBootstrapOrderBin(tmp);
  const orderLog = path.join(tmp, "runtime-order.log");
  await Promise.all([
    mkdir(runtimeProject.workspaceDir, { recursive: true }),
    mkdir(runtimeProject.runtimeDir, { recursive: true }),
    mkdir(runtimeProject.metaDir, { recursive: true }),
  ]);
  const previousOrderLog = process.env.RUNTIME_ORDER_LOG;
  process.env.RUNTIME_ORDER_LOG = orderLog;
  const manager = new RuntimeManager({
    production: false,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: docker,
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
    runtimeProxyConnectTimeoutMs: 1_000,
    maxLogFileBytes: 1024 * 1024,
    // The bootstrap failure: a model the gateway does not certify. The
    // retired kernel reached the same point through a skill directory that
    // would not copy; nothing is copied any more, and the profile sync is what
    // stands between cleanup and spawn now.
    deepseekProviderEnabled: true,
    deepseekModel: "deepseek-v9-imaginary",
    modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
    modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
  });
  try {
    // The specific cause reaches the caller; the ledger keeps recording the
    // stage, so an operator can see both what failed and where.
    await assert.rejects(
      () => manager.startKernel(runtimeProject),
      (error) => error?.code === "runtime_model_gateway_model_invalid",
    );
    assert.equal(await readFile(orderLog, "utf8"), "rm\n");
    const state = JSON.parse(await readFile(path.join(runtimeProject.metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.event, "failed");
    assert.equal(state.running, false);
    assert.equal(state.error, "runtime_bootstrap_failed");
    const events = (await readFile(path.join(runtimeProject.metaDir, "runtime.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(events.some((event) => event.event === "bootstrap_failed"));
  } finally {
    if (previousOrderLog == null) delete process.env.RUNTIME_ORDER_LOG;
    else process.env.RUNTIME_ORDER_LOG = previousOrderLog;
    await manager.closeAll();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});


test("RuntimeManager records cleanup failure and stops before bootstrap or spawn", async () => {
  // The retired kernel could also run as a bare host process, and this test
  // covered the kill of a host pid that would not die. There is no host
  // runtime now -- the launch plan refuses every mode but `docker` -- so the
  // surviving half is the one that always mattered: a cleanup that failed must
  // stop the start, before the profile is written and before anything spawns.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-rt-clean-fail-"));
  const projectRoot = path.join(tmp, "project");
  const runtimeProject = {
    ...project,
    rootDir: projectRoot,
    baseDir: path.join(projectRoot, "workspace"),
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
    metaDir: path.join(projectRoot, ".openscience"),
  };
  await Promise.all([
    mkdir(runtimeProject.workspaceDir, { recursive: true }),
    mkdir(runtimeProject.runtimeDir, { recursive: true }),
    mkdir(runtimeProject.metaDir, { recursive: true }),
  ]);
  const orderLog = path.join(tmp, "runtime-order.log");
  const previousOrderLog = process.env.RUNTIME_ORDER_LOG;
  process.env.RUNTIME_ORDER_LOG = orderLog;
  const manager = new RuntimeManager({
    production: false,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: await fakeDockerCleanupFailureBin(tmp),
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
    maxLogFileBytes: 1024 * 1024,
    deepseekProviderEnabled: true,
    deepseekModel: "deepseek-v4-pro",
    modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
    modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
    evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
    evimedWorkloadTokenTtlSeconds: 300,
    runtimeSandboxEnforcement: "full",
  });
  try {
    await assert.rejects(
      () => manager.startKernel(runtimeProject),
      (error) => error?.code === "runtime_cleanup_failed",
    );
    assert.equal(await readFile(orderLog, "utf8"), "rm\n", "a failed cleanup must not be followed by a run");
    await assert.rejects(
      () => readFile(path.join(runtimeProject.runtimeDir, "container-runtime", "dsh-home", "control-plane-patch.yml")),
      (error) => error?.code === "ENOENT",
      "and the kernel's credentials must not be written for a start that was refused",
    );
    const state = JSON.parse(await readFile(path.join(runtimeProject.metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.event, "failed");
    assert.equal(state.error, "runtime_cleanup_failed");
    const events = (await readFile(path.join(runtimeProject.metaDir, "runtime.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(events.some((event) => event.event === "cleanup_failed" && /permission denied/.test(event.error)));
  } finally {
    if (previousOrderLog == null) delete process.env.RUNTIME_ORDER_LOG;
    else process.env.RUNTIME_ORDER_LOG = previousOrderLog;
    await manager.closeAll();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

for (const providerEnabled of [true, false]) {
test(`RuntimeManager bootstraps authenticated sessions before startup with provider enabled=${providerEnabled}`, async () => {
  // The retired kernel read its specialty packages out of a per-project config
  // tree that had to be materialized before it spawned, and this test watched
  // that ordering. Nothing is copied per project any more -- the image carries
  // the skills and the capability catalogue read-only -- but the ordering
  // survives intact and matters more: the image alone carries no gateway
  // address, no MCP command and no model, so a container started before the
  // generated patch is on disk boots, answers its own health probe, and can
  // satisfy nothing a run needs.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-rt-profile-order-"));
  const projectRoot = path.join(tmp, "project");
  const runtimeProject = {
    ...project,
    rootDir: projectRoot,
    baseDir: path.join(projectRoot, "workspace"),
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
    metaDir: path.join(projectRoot, ".openscience"),
  };
  await Promise.all([
    mkdir(runtimeProject.workspaceDir, { recursive: true }),
    mkdir(runtimeProject.runtimeDir, { recursive: true }),
    mkdir(runtimeProject.metaDir, { recursive: true }),
  ]);
  const orderLog = path.join(tmp, "profile-order.log");
  const previousOrderLog = process.env.RUNTIME_ORDER_LOG;
  process.env.RUNTIME_ORDER_LOG = orderLog;
  const manager = new RuntimeManager({
    production: false,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: await fakeDockerProfileOrderBin(tmp),
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
    runtimeProxyConnectTimeoutMs: 3_000,
    runtimeReadyTimeoutMs: 3_000,
    maxJsonBytes: 1024 * 1024,
    maxLogFileBytes: 1024 * 1024,
    deepseekProviderEnabled: providerEnabled,
    deepseekModel: "deepseek-v4-pro",
    modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
    modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
    evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
    evimedWorkloadTokenTtlSeconds: 300,
    runtimeSandboxEnforcement: "full",
  });
  try {
    const runtime = await manager.start(runtimeProject);
    assert.ok(runtime.cookie, "the real startup path must mint a cookie from the credentials it wrote");
    const unauthenticated = await requestRuntime(runtime, `${runtime.url}/api/session/list`, { method: "POST" });
    assert.equal(unauthenticated.status, 401, "the fake kernel must refuse a probe that sends no cookie");
    await unauthenticated.body?.cancel();
    const wrongCookie = await requestRuntime(runtime, `${runtime.url}/api/session/list`, { method: "POST", headers: { cookie: "dsh-auth-wrong=v1.invalid.invalid" } });
    assert.equal(wrongCookie.status, 401);
    await wrongCookie.body?.cancel();
    const session = await manager.createRuntimeSession(runtimeProject);
    assert.equal(session.id, "authenticated-session");
    assert.equal(await manager.sessionStatus(runtimeProject, session.id), "idle");
    assert.equal(manager.assertActiveModelGatewayToken(runtime.modelGatewayToken).jti, runtime.modelGatewayTokenJti);
    await manager.stop(runtimeProject);
    assert.throws(() => manager.assertActiveModelGatewayToken(runtime.modelGatewayToken), (error) => error?.code === "model_gateway_token_invalid");
    assert.equal(
      await readFile(orderLog, "utf8"),
      "present",
      "the container was started before the control plane wrote its profile",
    );

    // Negative control: the probe above is only evidence if it can say `absent`.
    // A stub that reported `present` unconditionally would pass while the
    // ordering was reversed — the exact "execution without assertion" this
    // ordering test exists to rule out.
    const empty = path.join(tmp, "empty-runtime-root");
    await mkdir(empty, { recursive: true });
    await new Promise((resolve, reject) => {
      const probe = spawn(
        process.execPath,
        [manager.config.runtimeContainerBin, "run", "--mount", `type=bind,src=${empty},dst=/runtime`],
        { env: { ...process.env, RUNTIME_ORDER_LOG: orderLog }, stdio: "ignore" },
      );
      probe.once("error", reject);
      probe.once("exit", () => resolve(undefined));
    });
    assert.equal(await readFile(orderLog, "utf8"), "absent");
    const dshHome = path.join(runtimeProject.runtimeDir, "container-runtime", "dsh-home");
    assert.match(await readFile(path.join(dshHome, "control-plane-patch.yml"), "utf8"), /baseURL: /);
    const credentials = await readFile(path.join(dshHome, ".credentials.yaml"), "utf8");
    assert.match(credentials, /client-connection\/browser-session:/);
    assert.equal(credentials.includes("EVIMED_WORKLOAD_TOKEN:"), providerEnabled);
  } finally {
    if (previousOrderLog == null) delete process.env.RUNTIME_ORDER_LOG;
    else process.env.RUNTIME_ORDER_LOG = previousOrderLog;
    await manager.closeAll();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
}

test("runtime guard stops await one terminal AgentRun transition and history monitoring never wakes a stopped runtime", async () => {
  for (const scenario of [
    { name: "workload-refresh", expected: "failed" },
    { name: "idle-timeout", expected: "canceled" },
    { name: "quota-guard", expected: "failed" },
  ]) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), `open-science-runtime-stop-${scenario.name}-`));
    const runtimeProject = {
      id: scenario.name,
      userId: "alice",
      rootDir: tmp,
      baseDir: path.join(tmp, "workspace"),
      workspaceDir: path.join(tmp, "workspace"),
      runtimeDir: path.join(tmp, "runtime"),
      metaDir: path.join(tmp, ".openscience"),
    };
    await Promise.all([
      mkdir(runtimeProject.workspaceDir, { recursive: true }),
      mkdir(runtimeProject.runtimeDir, { recursive: true }),
      mkdir(runtimeProject.metaDir, { recursive: true }),
    ]);
    const binding = {
      sessionId: `ses_${scenario.name}`,
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    };
    const runs = new AgentRunStore({ get: async () => binding }, {
      model: "deepseek/deepseek-v4-pro",
      monitorIntervalMs: 60_000,
      monitorMaxPolls: 100,
      readSessionHistory: async () => [],
    });
    await runs.start(runtimeProject, { sessionId: binding.sessionId });
    const callbacks = [];
    let closeCalls = 0;
    const manager = new RuntimeManager({
      runtimeIdleTimeoutMs: 1,
      runtimeQuotaCheckIntervalMs: 0,
      maxProjectBytes: 1024,
      maxLogFileBytes: 1024 * 1024,
    }, {
      workloadTokenWriter: async () => { throw new Error("refresh failed"); },
      onRuntimeStop: async (stoppedProject, status) => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        callbacks.push(status);
        await runs.closeProject(stoppedProject, status);
      },
    });
    const runtime = {
      ...fakeRuntime(runtimeProject.id, runtimeProject.workspaceDir),
      project: runtimeProject,
      workloadTokenFile: scenario.name === "workload-refresh" ? path.join(tmp, "token") : null,
      close: async () => { closeCalls += 1; },
    };
    const key = manager.key(runtimeProject);
    manager.runtimes.set(key, runtime);
    try {
      if (scenario.name === "workload-refresh") {
        const monitor = { timer: null };
        manager.evimedWorkloadRefreshTimers.set(key, monitor);
        await manager.refreshEviMedRuntimeToken(runtimeProject, monitor);
      } else if (scenario.name === "idle-timeout") {
        manager.runtimeActivity.set(key, { activeProxies: 0, idleTimer: null });
        await manager.stopIdleRuntime(runtimeProject);
      } else {
        await manager.stopQuotaGuardRuntime(runtimeProject, "quota_exceeded", "project_quota_exceeded");
      }

      assert.deepEqual(callbacks, [scenario.expected], scenario.name);
      assert.equal(closeCalls, 1, scenario.name);
      assert.equal((await runs.list(runtimeProject))[0].status, scenario.expected, scenario.name);
      await manager.stop(runtimeProject);
      assert.deepEqual(callbacks, [scenario.expected], `${scenario.name} callback must be single-shot`);
      let starts = 0;
      manager.start = async () => { starts += 1; throw new Error("must not start"); };
      await assert.rejects(
        () => manager.sessionMessages(runtimeProject, binding.sessionId, { wake: false }),
        (error) => error?.code === "runtime_not_running",
      );
      assert.equal(starts, 0, `${scenario.name} history read must not wake runtime`);
    } finally {
      await manager.closeAll();
      await runs.closeAll();
      await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("buildRuntimeLaunchPlan rejects host networking unless explicitly allowed", () => {
  assert.throws(
    () =>
      buildRuntimeLaunchPlan(
        {
          runtimeSandboxMode: "docker",
          runtimeContainerBin: "docker",
          runtimeContainerImage: "evimed-runtime-dsh:test",
          runtimeNetworkMode: "host",
          runtimeCpuLimit: "1",
          runtimeMemoryLimit: "1g",
          runtimePidsLimit: 64,
          allowRuntimeHostNetwork: false,
        },
        project,
        49152,
      ),
    /Host or shared-container networking is disabled/,
  );
});

test("buildRuntimeLaunchPlan rejects production network egress unless explicitly allowed", () => {
  assert.throws(
    () =>
      buildRuntimeLaunchPlan(
        {
          production: true,
          runtimeSandboxMode: "docker",
          runtimeContainerBin: "docker",
          runtimeContainerImage: "evimed-runtime-dsh:test",
          runtimeNetworkMode: "bridge",
          runtimeCpuLimit: "1",
          runtimeMemoryLimit: "1g",
          runtimePidsLimit: 64,
          allowRuntimeHostNetwork: false,
          allowRuntimeNetworkEgress: false,
        },
        project,
        49152,
      ),
    /OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS=true/,
  );
});

test("buildRuntimeLaunchPlan rejects production network egress without policy acknowledgement", () => {
  assert.throws(
    () =>
      buildRuntimeLaunchPlan(
        {
          production: true,
          runtimeSandboxMode: "docker",
          runtimeContainerBin: "docker",
          runtimeContainerImage: "evimed-runtime-dsh:test",
          runtimeNetworkMode: "bridge",
          runtimeCpuLimit: "1",
          runtimeMemoryLimit: "1g",
          runtimePidsLimit: 64,
          allowRuntimeHostNetwork: false,
          allowRuntimeNetworkEgress: true,
          runtimeNetworkEgressPolicyAck: false,
        },
        project,
        49152,
      ),
    /OPEN_SCIENCE_RUNTIME_NETWORK_EGRESS_POLICY_ACK=true/,
  );
});

test("buildRuntimeLaunchPlan allows production network egress with opt-in and policy acknowledgement", () => {
  const plan = buildRuntimeLaunchPlan(
    {
      production: true,
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      ...dshReleaseConfig,
      runtimeNetworkMode: "bridge",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
      allowRuntimeNetworkEgress: true,
      runtimeNetworkEgressPolicyAck: true,
    },
    project,
    49152,
  );

  assert.ok(plan.args.includes("--network"));
  assert.ok(plan.args.includes("bridge"));
});

test("buildRuntimeLaunchPlan never refuses a production launch over release provenance, it carries the finding", () => {
  // Owner ruling 2026-10-04: the release manifest is our own evidence about the
  // deployment, so a missing or disagreeing one may fail readiness and be
  // logged, and may not stop a researcher from starting a runtime. This used to
  // throw 503 `release_manifest_missing` / `release_manifest_mismatch`.
  const base = {
    production: true,
    runtimeSandboxMode: "docker",
    runtimeContainerBin: "docker",
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
  };
  const missing = buildRuntimeLaunchPlan(base, project, 49152);
  assert.deepEqual(missing.releaseProvenance, { code: "release_manifest_missing" });
  assert.equal(missing.args[0], "run", "the launch is built as usual");
  assert.ok(missing.args.includes("evimed-runtime-dsh:test"), "the configured image is the one launched");

  const mismatched = buildRuntimeLaunchPlan(
    { ...base, ...dshReleaseConfig, runtimeContainerImage: "evimed-runtime-dsh:mismatch" },
    project,
    49152,
  );
  assert.deepEqual(mismatched.releaseProvenance, { code: "release_manifest_mismatch", field: "runtimeContainerImage" });
  assert.ok(mismatched.args.includes("evimed-runtime-dsh:mismatch"), "the operator's image is launched, not the manifest's");

  // Every row the manifest check compares is still compared; only what happens
  // next changed. A drifting kernel version names the field.
  const drifted = buildRuntimeLaunchPlan({ ...base, ...dshReleaseConfig, dshVersion: "9.9.9-alpha.1" }, project, 49152);
  assert.deepEqual(drifted.releaseProvenance, { code: "release_manifest_mismatch", field: "dshVersion" });

  // A deployment that agrees with its manifest has nothing to report, and a
  // non-production one is never held to a manifest at all.
  assert.equal(buildRuntimeLaunchPlan({ ...base, ...dshReleaseConfig }, project, 49152).releaseProvenance, null);
  assert.equal(buildRuntimeLaunchPlan({ ...base, production: false }, project, 49152).releaseProvenance, null);
});

test("a launch that went ahead without a verified release is logged once and counted, and nothing can fail it", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "os-release-unverified-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const ledgerProject = { ...project, rootDir: root, metaDir: path.join(root, ".openscience") };
  await mkdir(ledgerProject.metaDir, { recursive: true });
  const manager = new RuntimeManager({ runtimeIdleTimeoutMs: 0, releaseId: "release-under-test" });
  assert.deepEqual(manager.statsAll().unverifiedReleaseLaunches, []);
  await manager.recordUnverifiedRelease(ledgerProject, { code: "release_manifest_mismatch", field: "dshVersion" });
  await manager.recordUnverifiedRelease(ledgerProject, { code: "release_manifest_mismatch", field: "uvVersion" });
  await manager.recordUnverifiedRelease(ledgerProject, { code: "release_manifest_missing" });
  assert.deepEqual(manager.statsAll().unverifiedReleaseLaunches, [
    { code: "release_manifest_mismatch", launches: 2 },
    { code: "release_manifest_missing", launches: 1 },
  ]);
  const events = (await readFile(path.join(ledgerProject.metaDir, "runtime.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events.length, 3, "one structured event per launch");
  assert.deepEqual(events.map((event) => [event.event, event.code, event.field ?? null]), [
    ["release_provenance_unverified", "release_manifest_mismatch", "dshVersion"],
    ["release_provenance_unverified", "release_manifest_mismatch", "uvVersion"],
    ["release_provenance_unverified", "release_manifest_missing", null],
  ]);
  assert.equal(events[0].releaseId, "release-under-test");
  assert.equal(events[0].userId, "alice");
  // The ledger is unwritable (a project directory that is gone): the launch
  // still proceeds, because a log line is never a reason to refuse one.
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  await assert.doesNotReject(manager.recordUnverifiedRelease(ledgerProject, { code: "release_manifest_missing" }));
});

test("buildRuntimeLaunchPlan refuses a host runtime in production despite the opt-in", () => {
  // The host launch plan handed the child the server's own environment, which
  // holds the upstream API key, so production had to refuse it whatever the
  // operator set. It is refused for a second reason now: the kernel's EviMed
  // composition — the preset, the research MCP, the capability trees — is baked
  // into the runtime image, and the generated profile names those paths. A
  // kernel started from a host binary finds none of them, boots, answers its
  // own health probe and can satisfy nothing.
  assert.throws(
    () =>
      buildRuntimeLaunchPlan(
        {
          production: true,
          runtimeSandboxMode: "host",
          allowUnsandboxedRuntime: true,
        },
        project,
        49152,
      ),
    (error) => error?.code === "invalid_runtime_sandbox"
      && /requires OPEN_SCIENCE_RUNTIME_SANDBOX_MODE=docker|set OPEN_SCIENCE_RUNTIME_SANDBOX_MODE=docker/.test(error.message),
  );
});

test("buildRuntimeLaunchPlan rejects an unsandboxed host runtime, opt-in or not", () => {
  for (const allowUnsandboxedRuntime of [false, true]) {
    assert.throws(
      () =>
        buildRuntimeLaunchPlan(
          {
            runtimeSandboxMode: "host",
            allowUnsandboxedRuntime,
          },
          project,
          49152,
        ),
      (error) => error?.code === "invalid_runtime_sandbox",
      `allowUnsandboxedRuntime=${allowUnsandboxedRuntime}`,
    );
  }
});

test("there is no launch plan but the container one: every other sandbox mode is refused by name", () => {
  // This slot used to assert the shape of the host plan — its command, its cwd,
  // and that proxying used the host workspace path rather than a container one.
  // There is no host plan to describe: the function returns a docker plan or
  // throws. Refusing by name is the point. A mode that fell through to a host
  // launch would produce a runtime that starts, serves, and finds none of the
  // composition the image carries — a failure that looks exactly like nothing
  // having happened.
  for (const runtimeSandboxMode of ["host", "none", "process", "", undefined]) {
    assert.throws(
      () => buildRuntimeLaunchPlan({ runtimeSandboxMode, allowUnsandboxedRuntime: true }, project, 49152),
      (error) => error?.code === "invalid_runtime_sandbox",
      String(runtimeSandboxMode),
    );
  }
});

test("RuntimeManager serializes concurrent starts for the same project", async () => {
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
  });
  let starts = 0;
  const fake = {
    kind: RUNTIME_KERNEL_NAME,
    url: "http://127.0.0.1:49152",
    close: async () => {},
    password: null,
    sandboxMode: "host",
    networkMode: null,
    workspaceDir: project.workspaceDir,
    proxyWorkspaceDir: project.workspaceDir,
    startedAt: new Date().toISOString(),
    pid: 123,
    exitedAt: null,
  };
  manager.startKernel = async () => {
    starts += 1;
    await new Promise((resolve) => setTimeout(resolve, 25));
    return fake;
  };

  const [a, b] = await Promise.all([manager.start(project), manager.start(project)]);

  assert.equal(a, fake);
  assert.equal(b, fake);
  assert.equal(starts, 1);
});

test("RuntimeManager stops an in-flight start after stop is requested", async t => {
  const { manager, owned: project } = await stopFixture(t);
  manager.runtimes.clear();
  let releaseStart;
  let closed = false;
  manager.startKernel = async () => {
    await new Promise((resolve) => {
      releaseStart = resolve;
    });
    return {
      ...fakeRuntime(project.id, project.workspaceDir),
      close: async () => {
        closed = true;
      },
    };
  };

  const started = manager.start(project);
  for (let i = 0; i < 20 && manager.starts.size === 0; i++) await sleep(1);
  let stopSettled = false;
  const stopped = manager.stop(project).then(value => { stopSettled = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopSettled, false, "stop covers startup and provider cleanup");
  assert.equal(closed, false);

  releaseStart();
  await Promise.allSettled([started]);
  await stopped;
  for (let i = 0; i < 20 && !closed; i++) await sleep(1);

  assert.equal(closed, true);
  assert.equal(manager.runtimes.size, 0);
});

test("RuntimeManager enforces global runtime capacity including in-flight starts", async () => {
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 1,
    maxRunningRuntimesPerUser: 10,
  });
  let releaseFirst;
  const projectB = { ...project, id: "paper2" };
  manager.startKernel = async (currentProject) => {
    if (currentProject.id === project.id) {
      await new Promise((resolve) => {
        releaseFirst = resolve;
      });
    }
    return fakeRuntime(currentProject.id);
  };

  const first = manager.start(project);
  for (let i = 0; i < 20 && manager.starts.size === 0; i++) await sleep(1);

  await assert.rejects(
    () => manager.start(projectB),
    (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.code, "runtime_capacity_full");
      assert.match(err.message, /server/);
      return true;
    },
  );

  releaseFirst();
  await first;
  await manager.closeAll();
});

test("RuntimeManager enforces per-user runtime capacity across projects", async () => {
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 10,
    maxRunningRuntimesPerUser: 1,
  });
  manager.startKernel = async (currentProject) => fakeRuntime(`${currentProject.userId}-${currentProject.id}`);
  const projectB = { ...project, id: "paper2" };
  const bobProject = { ...project, userId: "bob", id: "paper2" };

  await manager.start(project);
  await assert.rejects(
    () => manager.start(projectB),
    (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.code, "runtime_limit_exceeded");
      assert.match(err.message, /user/);
      return true;
    },
  );

  const bobRuntime = await manager.start(bobProject);
  assert.equal(bobRuntime.url, "http://127.0.0.1/bob-paper2");
  await manager.closeAll();
});

test("an idle runtime yields its slot to the same user's next project, unless the ledger still runs something there", async () => {
  // A stop closes a ledger run that is still `running` as cancelled, and
  // between the kernel going idle and the monitor finishing a run the kernel
  // alone would call a run that just delivered idle.
  for (const [ledgerRunning, yields] of [[false, true], [true, false]]) {
    const manager = new RuntimeManager({
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      maxRunningRuntimes: 10,
      maxRunningRuntimesPerUser: 1,
    }, { hasRunningRuns: async () => ledgerRunning });
    manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
    manager.runtimeBusy = async () => false;
    const stopped = [];
    manager.stopIdleRuntime = async (stopping, options) => {
      stopped.push({ id: stopping.id, event: options?.event });
      manager.runtimes.delete(manager.key(stopping));
    };
    const projectB = { ...project, id: "paper2", workspaceDir: "/srv/open-science/users/alice/projects/paper2/workspace" };
    await manager.start(project);
    if (yields) {
      const started = await manager.start(projectB);
      assert.equal(started.url, "http://127.0.0.1/alice-paper2");
      assert.deepEqual(stopped, [{ id: "paper1", event: "yielded" }]);
    } else {
      await assert.rejects(() => manager.start(projectB), (err) => err.code === "runtime_limit_exceeded");
      assert.deepEqual(stopped, [], "a project with a running run keeps its runtime");
    }
    await manager.closeAll();
  }
});

test("opening a project takes the researcher's own idle runtime a hidden tab still holds — never a working one, never another researcher's", async () => {
  // 2026-09-23 UI plan §2.2: the shell keeps the last project's conversation
  // connected but hidden, and refusing on that connection turned a project
  // switch into a 429 and a retry seven seconds later.
  const projectB = { ...project, id: "paper2", workspaceDir: "/srv/open-science/users/alice/projects/paper2/workspace" };
  for (const [busy, ledgerRunning, yields] of [[false, false, true], [true, false, false], [false, true, false]]) {
    const manager = new RuntimeManager({
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      maxRunningRuntimes: 10,
      maxRunningRuntimesPerUser: 1,
    }, { hasRunningRuns: async () => ledgerRunning });
    manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
    manager.runtimeBusy = async () => busy;
    const stopped = [];
    manager.stopIdleRuntime = async (stopping, options) => {
      stopped.push({ id: stopping.id, event: options?.event, evenIfConnected: options?.evenIfConnected });
      manager.runtimes.delete(manager.key(stopping));
    };
    await manager.start(project);
    manager.beginProxy(project);
    // A warm-up, or any request of a surface already open, keeps the old rule.
    await assert.rejects(() => manager.start(projectB), (err) => err.code === "runtime_limit_exceeded");
    assert.deepEqual(stopped, []);
    if (yields) {
      const started = await manager.start(projectB, { opening: true });
      assert.equal(started.url, "http://127.0.0.1/alice-paper2");
      assert.deepEqual(stopped, [{ id: "paper1", event: "yielded", evenIfConnected: true }]);
    } else {
      await assert.rejects(() => manager.start(projectB, { opening: true }), (err) => err.code === "runtime_limit_exceeded");
      assert.deepEqual(stopped, [], busy ? "a turn under way keeps its runtime" : "a run the ledger holds keeps its runtime");
    }
    manager.endProxy(project);
    await manager.closeAll();
  }

  // Another researcher's runtime is never taken on a connection, however long
  // it has been idle.
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 1,
    maxRunningRuntimesPerUser: 2,
    runtimeIdleYieldAfterMs: 30 * 60_000,
  }, { hasRunningRuns: async () => false });
  manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
  manager.runtimeBusy = async () => false;
  const stopped = [];
  manager.stopIdleRuntime = async (stopping) => { stopped.push(stopping.userId); manager.runtimes.delete(manager.key(stopping)); };
  const bobProject = { ...project, userId: "bob", id: "paper9", workspaceDir: "/srv/open-science/users/bob/projects/paper9/workspace" };
  await manager.start(bobProject);
  manager.beginProxy(bobProject);
  manager.activityFor(manager.key(bobProject)).lastUseAt = Date.now() - 5 * 60 * 60_000;
  await assert.rejects(() => manager.start(project, { opening: true }), (err) => err.code === "runtime_capacity_full");
  assert.deepEqual(stopped, []);
  manager.endProxy(bobProject);
  await manager.closeAll();
});

test("an opening that joins a start already under way still makes room as an opening", async () => {
  // A warm-up of the same project may be measuring the project when the
  // frame's own start arrives; they are one start, and it makes room when the
  // measurement is done — as an opening, because one asked in the meantime.
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 10,
    maxRunningRuntimesPerUser: 1,
  }, { hasRunningRuns: async () => false });
  manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
  manager.runtimeBusy = async () => false;
  const stopped = [];
  manager.stopIdleRuntime = async (stopping, options) => {
    stopped.push({ id: stopping.id, evenIfConnected: options?.evenIfConnected });
    manager.runtimes.delete(manager.key(stopping));
  };
  await manager.start(project);
  manager.beginProxy(project);
  const projectB = { ...project, id: "paper2", workspaceDir: "/srv/open-science/users/alice/projects/paper2/workspace" };
  let measured;
  manager.enforceProjectQuota = () => new Promise((resolve) => { measured = resolve; });
  const warmUp = manager.start(projectB);
  for (let i = 0; i < 20 && !measured; i++) await sleep(1);
  const opening = manager.start(projectB, { opening: true });
  measured();
  const [warmed, opened] = await Promise.all([warmUp, opening]);
  assert.equal(warmed, opened, "one start, joined");
  assert.deepEqual(stopped, [{ id: "paper1", evenIfConnected: true }]);
  assert.equal(manager.openingStarts.size, 0, "nothing is left marked once the start settles");
  manager.endProxy(project);
  await manager.closeAll();
});

test("a speculative warm-up takes free room only: it retires nothing, leaves no start error, and an opening that joins it makes room", async () => {
  // Production, 2026-09-24: opening one project's group in the sidebar warmed
  // it by retiring the researcher's other idle runtime, and the click into
  // that other project that followed was refused and not usable in 60 s.
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 10,
    maxRunningRuntimesPerUser: 1,
  }, { hasRunningRuns: async () => false });
  manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
  manager.runtimeBusy = async () => false;
  const stopped = [];
  manager.stopIdleRuntime = async (stopping) => { stopped.push(stopping.id); manager.runtimes.delete(manager.key(stopping)); };
  const projectB = { ...project, id: "paper2", workspaceDir: "/srv/open-science/users/alice/projects/paper2/workspace" };
  await manager.start(project);

  await assert.rejects(() => manager.start(projectB, { speculative: true }), (err) => err.code === "runtime_limit_exceeded");
  assert.deepEqual(stopped, [], "the idle runtime of the project the researcher may click next stays up");
  assert.equal(manager.startFailures.has(manager.key(projectB)), false, "a guess refused for room is not the project's start error");
  assert.equal(manager.speculativeStarts.size, 0);

  // In free room a guess starts as any warm-up does.
  const roomy = new RuntimeManager({ runtimeMode: "kernel", runtimeSandboxMode: "docker", maxRunningRuntimes: 10, maxRunningRuntimesPerUser: 2 });
  roomy.startKernel = manager.startKernel;
  await roomy.start(project);
  assert.equal((await roomy.start(projectB, { speculative: true })).url, "http://127.0.0.1/alice-paper2");
  await roomy.closeAll();

  // A guess the frame's own start joins before room is made is an opening.
  let measured;
  manager.enforceProjectQuota = () => new Promise((resolve) => { measured = resolve; });
  const guess = manager.start(projectB, { speculative: true });
  for (let i = 0; i < 20 && !measured; i++) await sleep(1);
  const opening = manager.start(projectB, { opening: true });
  measured();
  const [guessed, opened] = await Promise.all([guess, opening]);
  assert.equal(guessed, opened, "one start, joined");
  assert.deepEqual(stopped, ["paper1"]);
  assert.equal(manager.speculativeStarts.size, 0, "nothing is left marked once the start settles");
  await manager.closeAll();
});

test("an opening held only by the deployment's ceiling takes another researcher's long-idle runtime before its owner's hidden one", async () => {
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 2,
    maxRunningRuntimesPerUser: 2,
    runtimeIdleYieldAfterMs: 30 * 60_000,
  }, { hasRunningRuns: async () => false });
  manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
  manager.runtimeBusy = async () => false;
  const stopped = [];
  manager.stopIdleRuntime = async (stopping, options) => {
    stopped.push({ user: stopping.userId, id: stopping.id, evenIfConnected: options?.evenIfConnected });
    manager.runtimes.delete(manager.key(stopping));
  };
  const bobProject = { ...project, userId: "bob", id: "paper9", workspaceDir: "/srv/open-science/users/bob/projects/paper9/workspace" };
  await manager.start(bobProject);
  manager.activityFor(manager.key(bobProject)).lastUseAt = Date.now() - 45 * 60_000;
  await manager.start(project);
  manager.beginProxy(project);
  // Alice has one runtime of her two: the ceiling that binds is the
  // deployment's, and it is Bob's forty-five idle minutes that pay for it.
  await manager.start({ ...project, id: "paper2", workspaceDir: "/srv/open-science/users/alice/projects/paper2/workspace" }, { opening: true });
  assert.deepEqual(stopped, [{ user: "bob", id: "paper9", evenIfConnected: false }]);
  assert.equal(manager.runtimes.has(manager.key(project)), true, "her hidden conversation keeps its runtime");
  manager.endProxy(project);
  await manager.closeAll();
});

test("a stop that yields a runtime a tab still holds goes ahead, and the ledger says a connection was open", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "os-yield-connected-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const held = { ...project, rootDir: root, metaDir: path.join(root, ".openscience"), workspaceDir: path.join(root, "workspace") };
  await mkdir(held.metaDir, { recursive: true });
  const manager = new RuntimeManager({ runtimeMode: "kernel", runtimeSandboxMode: "docker" });
  let closed = 0;
  manager.startKernel = async (currentProject) => ({ ...fakeRuntime("alice-paper1", currentProject.workspaceDir), project: currentProject, close: async () => { closed++; } });
  await manager.start(held);
  manager.beginProxy(held);
  // Without the yield's permission a connection postpones the stop, as before.
  await manager.stopIdleRuntime(held, { event: "yielded" });
  assert.equal(manager.runtimes.has(manager.key(held)), true);
  await manager.stopIdleRuntime(held, { event: "yielded", evenIfConnected: true });
  assert.equal(manager.runtimes.has(manager.key(held)), false);
  assert.equal(closed, 1);
  const rows = (await readFile(path.join(held.metaDir, "runtime.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const yielded = rows.find((row) => row.event === "yielded");
  assert.equal(yielded?.openConnections, 1);
  manager.endProxy(held);
  await manager.closeAll();
});

test("a full deployment takes another researcher's runtime only once it has idled past the yield age", async () => {
  // Runtimes stay warm for hours (2026-09-22). At the global ceiling a start
  // may retire another user's runtime, but only one idle past
  // runtimeIdleYieldAfterMs, least recently used first; a fresher one keeps
  // its owner's warm start, and the ceiling refuses as before.
  for (const [idleMinutes, yields] of [[45, true], [10, false]]) {
    const manager = new RuntimeManager({
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      maxRunningRuntimes: 1,
      maxRunningRuntimesPerUser: 1,
      runtimeIdleYieldAfterMs: 30 * 60_000,
    }, { hasRunningRuns: async () => false });
    manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
    manager.runtimeBusy = async () => false;
    const stopped = [];
    manager.stopIdleRuntime = async (stopping, options) => {
      stopped.push({ user: stopping.userId, id: stopping.id, event: options?.event });
      manager.runtimes.delete(manager.key(stopping));
    };
    const bobProject = { ...project, userId: "bob", id: "paper9", workspaceDir: "/srv/open-science/users/bob/projects/paper9/workspace" };
    await manager.start(project);
    manager.activityFor(manager.key(project)).lastUseAt = Date.now() - idleMinutes * 60_000;
    if (yields) {
      const started = await manager.start(bobProject);
      assert.equal(started.url, "http://127.0.0.1/bob-paper9");
      assert.deepEqual(stopped, [{ user: "alice", id: "paper1", event: "yielded" }]);
    } else {
      await assert.rejects(() => manager.start(bobProject), (err) => err.code === "runtime_capacity_full");
      assert.deepEqual(stopped, [], "a runtime used ten minutes ago keeps its owner's warm start");
    }
    await manager.closeAll();
  }
});

test("a parked tab does not keep another researcher's long-idle runtime from a run's dispatch that needs the slot", async () => {
  // Release 5, live (2026-10-05): two tabs left open held two of four slots for two hours, the other two were working,
  // and a dispatch waited its whole allowance and was refused. An open connection is not use: past the yield age the
  // runtime gives way to a run being sent. A fresher one and a working one stay; so does it for every other start — an
  // opening, a plain start (a parked frame reconnecting, or the tabs would retire each other in turn), a pointer's guess.
  const cases = [
    [45, false, { dispatch: true }, true],
    [10, false, { dispatch: true }, false], [45, true, { dispatch: true }, false],
    [45, false, { opening: true }, false], [45, false, {}, false], [45, false, { speculative: true }, false],
  ];
  for (const [idleMinutes, busy, options, yields] of cases) {
    const manager = new RuntimeManager({
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      maxRunningRuntimes: 1,
      maxRunningRuntimesPerUser: 1,
      runtimeIdleYieldAfterMs: 30 * 60_000,
      runtimeStartWaitMs: 0,
    }, { hasRunningRuns: async () => false });
    manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
    manager.runtimeBusy = async () => busy;
    const stopped = [];
    manager.stopIdleRuntime = async (stopping, stop) => {
      stopped.push({ user: stopping.userId, id: stopping.id, event: stop?.event, evenIfConnected: stop?.evenIfConnected });
      manager.runtimes.delete(manager.key(stopping));
    };
    const bobProject = { ...project, userId: "bob", id: "paper9", workspaceDir: "/srv/open-science/users/bob/projects/paper9/workspace" };
    await manager.start(project);
    const parked = manager.activityFor(manager.key(project));
    parked.activeProxies = 1;
    parked.lastUseAt = Date.now() - idleMinutes * 60_000;
    // A dispatch comes through `startWhenRoom`, which is what says so.
    const begin = () => (options.dispatch ? manager.startWhenRoom(bobProject) : manager.start(bobProject, options));
    const label = `idle ${idleMinutes} min, busy ${busy}, ${JSON.stringify(options)}`;
    if (yields) {
      const started = await begin();
      assert.equal(started.url, "http://127.0.0.1/bob-paper9", label);
      assert.deepEqual(stopped, [{ user: "alice", id: "paper1", event: "yielded", evenIfConnected: true }], label);
    } else {
      await assert.rejects(begin, (err) => err.code === "runtime_capacity_full", label);
      assert.deepEqual(stopped, [], `${label}: the parked runtime stays`);
    }
    await manager.closeAll();
  }
});

test("another researcher's idle runtime never pays for this researcher's own ceiling", async () => {
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 10,
    maxRunningRuntimesPerUser: 1,
    runtimeIdleYieldAfterMs: 30 * 60_000,
  }, { hasRunningRuns: async () => false });
  manager.startKernel = async (currentProject) => ({ ...fakeRuntime(`${currentProject.userId}-${currentProject.id}`, currentProject.workspaceDir), project: currentProject });
  manager.runtimeBusy = async () => true;
  const stopped = [];
  manager.stopIdleRuntime = async (stopping) => { stopped.push(stopping.userId); manager.runtimes.delete(manager.key(stopping)); };
  const bobProject = { ...project, userId: "bob", id: "paper9", workspaceDir: "/srv/open-science/users/bob/projects/paper9/workspace" };
  await manager.start(bobProject);
  manager.activityFor(manager.key(bobProject)).lastUseAt = Date.now() - 5 * 60 * 60_000;
  await manager.start(project);
  // Alice's own runtime is working, so her second project is refused; Bob's
  // long-idle runtime is not hers to spend on her per-user ceiling.
  await assert.rejects(() => manager.start({ ...project, id: "paper2", workspaceDir: "/srv/open-science/users/alice/projects/paper2/workspace" }),
    (err) => err.code === "runtime_limit_exceeded");
  assert.deepEqual(stopped, []);
  await manager.closeAll();
});

test("the kernel names the entrypoint, the socket and the authority — and nothing about the isolation", () => {
  // This used to build two plans, one per kernel, and assert that only the
  // entrypoint differed. There is one kernel, so the comparison has no second
  // side; the property it protected survives as a pinned set. Everything below
  // is EviMed's isolation rather than the kernel's, and it is enumerated
  // exhaustively so that a widened blast radius fails here instead of shipping.
  const dataDir = "/data";
  const volumeProject = {
    ...project,
    rootDir: "/data/users/alice/projects/paper1",
    workspaceDir: "/data/users/alice/projects/paper1/workspace/session-1",
    runtimeDir: "/data/users/alice/projects/paper1/runtime",
  };
  const dsh = buildRuntimeLaunchPlan(
    {
      dataDir,
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeDataVolume: "open-science-data",
      runtimeTransport: "unix",
      runtimeNetworkMode: "none",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      runtimeNoNewPrivileges: true,
      runtimeCapDrop: "ALL",
      runtimeReadOnlyRoot: true,
      runtimeTmpfs: "/tmp:rw,nosuid,nodev,size=64m",
      runtimeContainerUser: "1000:1000",
      allowRuntimeHostNetwork: false,
    },
    volumeProject,
    4096,
  );

  // The three places the kernel's name is allowed to appear, all derived from
  // one binding so a ledger record, a socket name and an authority cannot
  // drift apart.
  assert.equal(dsh.runtimeUrl, `http://${RUNTIME_KERNEL_NAME}.runtime`);
  assert.ok(dsh.socketPath.endsWith(`/${RUNTIME_KERNEL_NAME}.sock`), dsh.socketPath);
  assert.equal(dsh.args.at(-1), `open-science-${RUNTIME_KERNEL_NAME}-serve`);

  assert.ok(dsh.args.includes("DSH_TELEMETRY_DISABLED=1"), "telemetry has no redaction rules and must be off in the container too");
  assert.ok(dsh.args.includes("DSH_PERMISSION_MODE=workspace-write"));
  assert.ok(dsh.args.includes(`DSH_HOME=${runtimeDshHome}`), "session logs belong on the project volume, not in the container");

  // The Host the control plane will send has to be a host the container will
  // accept. DSH's /api fence refuses any request whose Host is neither loopback
  // nor a declared trusted host — every request, not only ones with browser
  // markers — so a container that declares a different authority starts cleanly
  // and then refuses every call. The mock kernel cannot catch this: it does not
  // enforce the fence.
  assert.ok(
    dsh.args.includes(`OPEN_SCIENCE_RUNTIME_AUTHORITY=${new URL(dsh.runtimeUrl).host}`),
    "the container must be told the authority the control plane will send",
  );

  // The isolation, pinned. Named exhaustively rather than compared against a
  // second plan: every flag here is a bound the container is confined by, and
  // one that quietly stops being emitted is exactly the change this test
  // exists to catch.
  const isolationArgs = dsh.args.filter((arg) => /^(--cap-drop|--security-opt|--read-only|--pids-limit|--network|--mount|--user|--memory|--cpus)$|^type=volume/.test(String(arg)));
  assert.ok(dsh.args.includes("--tmpfs"), "the 64 MiB /tmp bound is part of the isolation");
  assert.deepEqual(isolationArgs, [
    "--security-opt",
    "--cap-drop",
    "--pids-limit",
    "--read-only",
    "--user",
    "--network",
    "--cpus",
    "--memory",
    "--mount",
    "type=volume,src=open-science-data,dst=/workspace,volume-subpath=users/alice/projects/paper1/workspace/session-1",
    "--mount",
    "type=volume,src=open-science-data,dst=/runtime,volume-subpath=users/alice/projects/paper1/runtime/container-runtime",
    "--mount",
    "type=volume,src=open-science-data,dst=/runtime-control,volume-subpath=.runtime-sockets/810502d24441cfd45914a2ac",
  ]);
});

// Both defects below were invisible to every test in this suite until the real
// launcher was run: the fake kernel accepts any argv and enforces no fence, so
// a container that could never have started looked perfectly healthy.
test("the launcher is invoked in a form dsh accepts", async () => {
  const { readFile } = await import("node:fs/promises");
  const serve = await readFile(new URL("../../../deploy/runtime-dsh/open-science-dsh-serve.sh", import.meta.url), "utf8");

  // `web` is an alias for `--profile web`; the launcher refuses both at once
  // with "web takes none of parent --profile, --patch, --dump-config, or
  // --dump-default-config", so the container exits on its first line.
  const invocation = serve.split("\n").find((line) => line.startsWith("dsh --profile"));
  assert.ok(invocation, "the serve script must launch the kernel");
  assert.equal(/\bweb\b/.test(invocation), false, invocation);
  assert.match(invocation, /--trusted-host "\$\{authority\}"/);

  const plan = buildRuntimeLaunchPlan(
    {
      dataDir: "/tmp/os-dsh-argv",
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeTransport: "unix",
      runtimeNetworkMode: "none",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
    },
    {
      id: "p1",
      userId: "u1",
      rootDir: "/tmp/os-dsh-argv/p1",
      workspaceDir: "/tmp/os-dsh-argv/p1/workspace",
      runtimeDir: "/tmp/os-dsh-argv/p1/runtime",
    },
    4096,
  );
  // The plan names the script above and passes it nothing. It used to hand the
  // launcher its own argv on the TCP transport; that transport is refused now,
  // because the entrypoint that seeds the profile is the same script that runs
  // the socat bridge and a TCP runtime skipped it and died during boot saying
  // it had no profile.
  const argv = plan.args.slice(plan.args.indexOf("evimed-runtime-dsh:test") + 1);
  assert.deepEqual(argv, ["open-science-dsh-serve"]);
  assert.equal(
    new URL("../../../deploy/runtime-dsh/open-science-dsh-serve.sh", import.meta.url).pathname.split("/").at(-1),
    `${argv[0]}.sh`,
    "the entrypoint the plan names must be the script that was just read",
  );
  assert.throws(
    () => buildRuntimeLaunchPlan(
      {
        dataDir: "/tmp/os-dsh-argv",
        runtimeSandboxMode: "docker",
        runtimeContainerBin: "docker",
        runtimeContainerImage: "evimed-runtime-dsh:test",
        runtimeTransport: "tcp",
        runtimeNetworkMode: "none",
        runtimeCpuLimit: "1",
        runtimeMemoryLimit: "1g",
        runtimePidsLimit: 64,
        allowRuntimeHostNetwork: false,
      },
      { id: "p1", userId: "u1", rootDir: "/tmp/os-dsh-argv/p1", workspaceDir: "/tmp/os-dsh-argv/p1/workspace", runtimeDir: "/tmp/os-dsh-argv/p1/runtime" },
      4096,
    ),
    (error) => error?.code === "invalid_runtime_transport",
  );
});

// The plugin side has no other way to learn the ledger's run id — the wire
// protocol's session.create/session.prompt only ever carry a session id — so
// without this file `evimed-run-policy`'s own runId stays empty, every write
// it makes to the run-mirror tables is gated on that id, and
// .evimed-run/state.json (what the control plane and browser read for
// evidence/plan/gate state) is never produced. Found while wiring the SSE
// event pump: nothing exercised this path before.
async function dshDispatchFixture() {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "os-dsh-brief-index-"));
  const project = {
    id: "paper-brief",
    userId: "alice",
    rootDir,
    metaDir: path.join(rootDir, ".openscience"),
    workspaceDir: path.join(rootDir, "workspace"),
    runtimeDir: path.join(rootDir, "runtime"),
  };
  // A real project has its workspace directory from creation; the brief writer
  // creates subdirectories inside that scope but never the scope root itself.
  await mkdir(project.workspaceDir, { recursive: true, mode: 0o700 });
  const manager = new RuntimeManager({ runtimeMode: "mock", allowMockRuntime: true, production: false });
  return { rootDir, project, manager };
}

test("a deliberate stop reads the transcript while the container still answers, and a crash does not pretend to", async (t) => {
  // Wired is not fed. What matters is not that the hook exists but *when* it
  // fires: `sessionTranscript` resolves the runtime through the manager's map,
  // and every stop path used to delete from that map and close the container
  // before notifying. So the assertion is taken from inside the hook — could a
  // reader standing here still read? Before this change the answer was no on
  // every path, and every stopped run recorded `history_unavailable`.
  const readable = [];
  const fixture = async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "os-dsh-prestop-"));
    const project = {
      id: "paper-stop", userId: "alice", rootDir,
      metaDir: path.join(rootDir, ".openscience"),
      workspaceDir: path.join(rootDir, "workspace"),
      runtimeDir: path.join(rootDir, "runtime"),
    };
    await mkdir(project.workspaceDir, { recursive: true, mode: 0o700 });
    const manager = new RuntimeManager({ runtimeMode: "mock", allowMockRuntime: true, production: false }, {
      onRuntimeStopping: async (stopping) => {
        // The one question: is the runtime still resolvable from here?
        readable.push(Boolean(manager.runtimes.get(manager.key(stopping))));
      },
    });
    t.after(async () => { await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
    return { project, manager };
  };

  const stopped = await fixture();
  await stopped.manager.start(stopped.project);
  await stopped.manager.stop(stopped.project);
  assert.deepEqual(readable, [true], "stop() must notify before it drops the runtime");

  readable.length = 0;
  const idled = await fixture();
  await idled.manager.start(idled.project);
  await idled.manager.stopIdleRuntime(idled.project);
  assert.deepEqual(readable, [true], "the idle reaper takes the container away too");

  readable.length = 0;
  const closed = await fixture();
  await closed.manager.start(closed.project);
  await closed.manager.closeAll();
  assert.deepEqual(readable, [true], "shutdown finishes every running run, so it owes them the same read");

  // A stop with nothing running still notifies nobody, and a second stop of an
  // already-stopped runtime must not fire a snapshot for a container that is
  // gone — that would hold a snapshot no finish will ever drain.
  readable.length = 0;
  const twice = await fixture();
  await twice.manager.start(twice.project);
  await twice.manager.stop(twice.project);
  await twice.manager.stop(twice.project);
  assert.deepEqual(readable, [true], "the second stop has no runtime to read");
});

test("a hook that throws or hangs does not keep a container alive", async (t) => {
  // The stop is the caller; the hook is best effort. A pre-read that fails is
  // the old behaviour (`history_unavailable`), never a stuck stop.
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "os-dsh-prestop-fail-"));
  const project = {
    id: "paper-stop-fail", userId: "alice", rootDir,
    metaDir: path.join(rootDir, ".openscience"),
    workspaceDir: path.join(rootDir, "workspace"),
    runtimeDir: path.join(rootDir, "runtime"),
  };
  await mkdir(project.workspaceDir, { recursive: true, mode: 0o700 });
  const manager = new RuntimeManager({ runtimeMode: "mock", allowMockRuntime: true, production: false }, {
    onRuntimeStopping: async () => { throw new Error("transcript unreadable"); },
  });
  t.after(async () => { await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await manager.start(project);
  await manager.stop(project);
  assert.equal(manager.runtimes.get(manager.key(project)), undefined, "the runtime is gone even though the pre-read threw");
});

test("child activity accepts only kernel-confirmed direct children of the requested root", () => {
  const rows = childSessionHeads([
    { sessionId: "child-b", parentSessionId: "root", origin: "subagent", running: true, projections: { asOfSeq: 19 } },
    { sessionId: "child-a", header: { parentSession: "root", origin: "subagent" }, running: false, asOfSeq: 7 },
    { sessionId: "foreign-parent", parentSessionId: "other", origin: "subagent", running: true, projections: { asOfSeq: 200 } },
    { sessionId: "not-child", origin: "user", running: true, projections: { asOfSeq: 300 } },
    { sessionId: "bad-head", parentSessionId: "root", origin: "subagent", running: true, projections: { asOfSeq: -1 } },
  ], "root", ["child-b", "child-a", "foreign-parent", "not-child", "bad-head", "not-listed"]);
  assert.deepEqual(rows, [
    { sessionId: "child-a", asOfSeq: 7, running: false },
    { sessionId: "child-b", asOfSeq: 19, running: true },
  ]);
});

test("dispatching a DSH prompt writes the run's own id into the workspace brief", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await manager.start(project);
  await manager.dispatchPrompt(project, "ses_brief", { text: "hello", runId: "run_brief_1" });
  const written = JSON.parse(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", "ses_brief", "index.json"), "utf8"));
  assert.equal(written.sessionId, "ses_brief");
  assert.equal(written.runId, "run_brief_1");
  assert.match(written.contextRevision, /^req_/);
  assert.equal(written.protocol, RUN_CONTEXT_PROTOCOL, "the index states the hand-off revision it was written under, for the image to check");
});

test("dispatching a DSH prompt without a run id leaves the brief index unwritten", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await manager.start(project);
  await manager.dispatchPrompt(project, "ses_no_id", { text: "hello" });
  await assert.rejects(() => readFile(path.join(project.workspaceDir, ".evimed-brief", "index.json"), "utf8"), { code: "ENOENT" });
});

test("dispatchPrompt materializes the research context beside the run id", async (t) => {
  // There is one dispatcher now — the kernel-specific one merged into it — so
  // the property worth keeping at this slot is the other half of what it
  // writes. The context does not travel with the prompt: the protocol has no
  // `system` field, and inventing a side channel for it would break the
  // runtime's own invariant that everything the model sees is in the log. It
  // goes into the workspace and the socket injects it at session start.
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await manager.start(project);
  await manager.dispatchPrompt(project, "ses_general", { text: "hello", system: "# Brief\n", runId: "run_brief_2" });
  const written = JSON.parse(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", "ses_general", "index.json"), "utf8"));
  assert.equal(written.runId, "run_brief_2");
  assert.match(written.contextRevision, /^req_/);
  assert.equal(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", "ses_general", "context.md"), "utf8"), "# Brief\n");
  // A dispatch that says nothing about memory writes no memory file.
  const memoryFile = path.join(project.workspaceDir, ".evimed-brief", "sessions", "ses_general", "memory.md");
  await assert.rejects(readFile(memoryFile, "utf8"));
  // The recalled memories ride beside the context, for the socket to hand to
  // every delegated child; and an empty recall clears the previous one rather
  // than leaving it for the next dispatch's children to inherit.
  const block = "<evimed-memory index=\"1\" id=\"record:r1\">回答尽量简短</evimed-memory>\n";
  await manager.dispatchPrompt(project, "ses_general", { text: "again", system: "# Brief\n", memoryContext: block, runId: "run_brief_3" });
  assert.equal(await readFile(memoryFile, "utf8"), block);
  await manager.dispatchPrompt(project, "ses_general", { text: "third", system: "# Brief\n", memoryContext: "", runId: "run_brief_4" });
  assert.equal(await readFile(memoryFile, "utf8"), "");
});

test("scheduled dispatch authority is session scoped and survives a steer only for that run", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  manager.config.modelGatewaySigningSecret = "only-the-control-plane-knows-this-fixture-secret";
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await manager.start(project);
  const sessionId = "ses_scheduled_authority";
  const index = async () => JSON.parse(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", sessionId, "index.json"), "utf8"));
  await manager.dispatchPrompt(project, sessionId, { text: "scheduled", runId: "run_scheduled", requestId: "req_scheduled", unattended: true, strictContext: true });
  assert.equal((await index()).unattended, true);
  const publicKey = runContextAuthorityPublicKey(manager.config.modelGatewaySigningSecret);
  assert.equal(verifyRunContextAuthority(await index(), { publicKey, userId: project.userId, projectId: project.id, sessionId }).unattended, true);
  assert.ok(!JSON.stringify(await index()).includes(manager.config.modelGatewaySigningSecret));
  await manager.dispatchPrompt(project, sessionId, { text: "continue", runId: "run_scheduled", requestId: "req_steer", mode: "steer", strictContext: true });
  assert.equal((await index()).unattended, true);
  const steerReceipt = await attendanceReceipt(project, sessionId, "req_steer");
  assert.equal(verifyRunContextAuthority(steerReceipt, { publicKey, userId: project.userId, projectId: project.id, sessionId }).unattended, true);
  await manager.dispatchPrompt(project, sessionId, { text: "my follow-up", runId: "run_attended", requestId: "req_attended", strictContext: true, unattended: false });
  assert.notEqual((await index()).unattended, true);
});

test("a research team's first prompt is queued after its signed session index and context are visible", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  manager.config.modelGatewaySigningSecret = "fixture-research-team-dispatch-secret";
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await manager.start(project);
  const sessionId = "ses_research_team";
  const requestId = "req_first_round";
  const system = "<evimed-research-team>Run the round</evimed-research-team>";
  const brief = path.join(project.workspaceDir, ".evimed-brief", "sessions", sessionId);
  const publicKey = runContextAuthorityPublicKey(manager.config.modelGatewaySigningSecret);
  const call = manager.callKernel.bind(manager);
  const visited = [];
  manager.callKernel = async (runtime, target, method, args, signal) => {
    if (method === "session/create" || method === "session/prompt") {
      const index = JSON.parse(await readFile(path.join(brief, "index.json"), "utf8"));
      const proof = verifyRunContextAuthority(index, { publicKey, userId: project.userId, projectId: project.id, sessionId });
      assert.equal(proof?.researchTeam, true);
      assert.equal(proof?.contextRevision, requestId);
      assert.equal(await readFile(path.join(brief, "context.md"), "utf8"), system);
      visited.push(method);
    }
    return call(runtime, target, method, args, signal);
  };
  await manager.dispatchPrompt(project, sessionId, {
    text: "first round", system, runId: "run_first_round", requestId, strictContext: true, unattended: true, researchTeam: true,
  });
  assert.deepEqual(visited, ["session/create", "session/prompt"]);
});

test("a dispatch that does not say whether a person attends it is signed unattended, in its index and its receipt", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  manager.config.modelGatewaySigningSecret = "only-the-control-plane-knows-this-fixture-secret";
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await manager.start(project);
  const publicKey = runContextAuthorityPublicKey(manager.config.modelGatewaySigningSecret);
  const sessionId = "ses_background_step";
  const verify = (value) => verifyRunContextAuthority(value, { publicKey, userId: project.userId, projectId: project.id, sessionId });
  const index = async () => JSON.parse(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", sessionId, "index.json"), "utf8"));
  // A programme step, a learning job or an evaluation dispatch whose caller forgot to say: nobody is assumed to be there.
  await manager.dispatchPrompt(project, sessionId, { text: "a background step", runId: "run_background", requestId: "req_background", strictContext: true });
  assert.equal(verify(await index()).unattended, true);
  const receipt = await attendanceReceipt(project, sessionId, "req_background");
  assert.equal(verify(receipt).unattended, true);
  // A dispatch without a run of its own (a skill invocation that did not say) is no exception.
  await manager.dispatchPrompt(project, sessionId, { text: "/a-skill", requestId: "req_no_run" });
  assert.equal(verify(await attendanceReceipt(project, sessionId, "req_no_run")).unattended, true);
  // The person's own dispatch says so, and its steer keeps it.
  await manager.dispatchPrompt(project, sessionId, { text: "my question", runId: "run_person", requestId: "req_person", strictContext: true, unattended: false });
  await manager.dispatchPrompt(project, sessionId, { text: "and also", runId: "run_person", requestId: "req_person_steer", mode: "steer", strictContext: true });
  assert.equal(verify(await index()).unattended, false);
  assert.equal(verify(await attendanceReceipt(project, sessionId, "req_person_steer")).unattended, false);
});

test("native attendance proof does not depend on optional learning and is mirrored before forwarding", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  manager.config.modelGatewaySigningSecret = "only-the-control-plane-knows-this-fixture-secret";
  manager.config.learningEnabled = false;
  const mirrored = [];
  manager.mirrorWorkspaceWrite = async (_project, relative, text, required) => { mirrored.push({ relative, text, required }); };
  const request = { sessionId: "native_human", requestId: "human-request-without-handbook", content: [{ type: "text", text: "每周一提醒我" }] };
  await manager.writePromptAttendance(project, request, { unattended: false });
  const relative = attendanceReceiptsFileFor(request.sessionId);
  const proof = await attendanceReceipt(project, request.sessionId, request.requestId);
  const verified = verifyRunContextAuthority(proof, { publicKey: runContextAuthorityPublicKey(manager.config.modelGatewaySigningSecret),
    userId: project.userId, projectId: project.id, sessionId: request.sessionId });
  assert.equal(verified.unattended, false);
  assert.equal(verified.inputDigest, attendanceInputDigest("每周一提醒我"), "the receipt signs the exact words of the input");
  assert.equal(proof.contextRevision, request.requestId);
  assert.equal(mirrored[0].relative, relative);
  assert.equal(mirrored[0].required, true);
});

test("attendance receipts stay one bounded file per session however many prompts it receives", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  manager.config.modelGatewaySigningSecret = "only-the-control-plane-knows-this-fixture-secret";
  await Promise.all(Array.from({ length: ATTENDANCE_RECEIPTS_KEPT + 8 }, (_, n) => manager.writePromptAttendance(project,
    { sessionId: "busy_session", requestId: `request-${n}`, content: [{ type: "text", text: `prompt ${n}` }] }, { unattended: false })));
  await manager.writePromptAttendance(project, { sessionId: "other_session", requestId: "only", content: [] }, { unattended: true });
  const directory = path.join(project.workspaceDir, ".evimed-brief", "attendance");
  assert.equal((await readdir(directory)).length, 2, "one file per session, not one per request");
  const file = JSON.parse(await readFile(path.join(project.workspaceDir, attendanceReceiptsFileFor("busy_session")), "utf8"));
  assert.equal(file.receipts.length, ATTENDANCE_RECEIPTS_KEPT, "concurrent writes of one session lose no receipt and keep only the latest");
  assert.equal(attendanceReceiptFor(file, `request-${ATTENDANCE_RECEIPTS_KEPT + 7}`)?.contextRevision, `request-${ATTENDANCE_RECEIPTS_KEPT + 7}`);
  assert.equal(attendanceReceiptFor(file, "request-0"), null);
});

test("an attendance receipt that cannot be written is counted and never refuses the prompt", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  manager.config.modelGatewaySigningSecret = "only-the-control-plane-knows-this-fixture-secret";
  await manager.start(project);
  // An AgentBay file API that did not answer, a full disk: every remote mirror write fails.
  manager.provider.mirrorWrite = async () => { throw Object.assign(new Error("mirror unavailable"), { code: "agentbay_file_unavailable" }); };
  assert.equal(await manager.writePromptAttendance(project, { sessionId: "native_human", requestId: "native-request" }, { unattended: false, origin: "native" }), false);
  assert.equal(await manager.writePromptAttendance(project, { sessionId: "native_human", requestId: "bad\nid" }, { unattended: false, origin: "native" }), false);
  const sent = [];
  const callKernel = manager.callKernel.bind(manager);
  manager.callKernel = async (runtime, target, method, args, ...rest) => { sent.push({ method, args }); return callKernel(runtime, target, method, args, ...rest); };
  const sessionId = "ses_receipt_down";
  await manager.dispatchPrompt(project, sessionId, { text: "a person's question", runId: "run_receipt_down", requestId: "req_receipt_down", unattended: false });
  assert.ok(sent.some((call) => call.method === "session/prompt" && call.args.request.requestId === "req_receipt_down"), "the prompt went out");
  assert.deepEqual(manager.statsAll().attendanceReceiptWriteFailures, { native: 2, dispatch: 1 });
});

test("a reserved session receives strict context before its first DSH create", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const session = await manager.reserveRuntimeSession(project);
  assert.equal(await manager.sessionStatus(project, session.id), "idle");
  await manager.dispatchPrompt(project, session.id, {
    text: "bounded episode", system: "# Session context\n", memoryContext: "# Session memory\n", runId: "run_strict_1", requestId: "req_strict_1", strictContext: true,
    unattended: true,
  });
  const root = path.join(project.workspaceDir, ".evimed-brief", "sessions", session.id);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "index.json"), "utf8")), {
    protocol: RUN_CONTEXT_PROTOCOL,
    runId: "run_strict_1",
    sessionId: session.id,
    contextRevision: "req_strict_1",
    unattended: true,
  });
  assert.equal(await readFile(path.join(root, "context.md"), "utf8"), "# Session context\n");
  assert.equal(await readFile(path.join(root, "memory.md"), "utf8"), "# Session memory\n", "strict context keeps the memory session-scoped too");
});

test("a follow-up and repair commit distinct session context revisions", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await manager.start(project);
  const sessionId = "ses_revisions";
  await manager.dispatchPrompt(project, sessionId, {
    text: "first", system: "# First context\n", runId: "run_same", requestId: "req_first", strictContext: true, unattended: false,
  });
  await manager.dispatchPrompt(project, sessionId, {
    text: "repair", system: "# Repair context\n", runId: "run_same", requestId: "req_repair", strictContext: true, unattended: false,
  });
  const root = path.join(project.workspaceDir, ".evimed-brief", "sessions", sessionId);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "index.json"), "utf8")), {
    protocol: RUN_CONTEXT_PROTOCOL,
    runId: "run_same",
    sessionId,
    contextRevision: "req_repair",
  });
  assert.equal(await readFile(path.join(root, "context.md"), "utf8"), "# Repair context\n");
});

test("the capability a dispatch was routed to is stated in the session's index, and only there", async (t) => {
  // 2026-10-10 review D5: the runtime used to learn the route by parsing a sentence out of context.md, a file that also embeds
  // the researcher's recalled memories and knowledge text. The index is the control plane's own structured word.
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await manager.start(project);
  const sessionId = "ses_routed";
  const root = path.join(project.workspaceDir, ".evimed-brief", "sessions", sessionId);
  const index = async () => JSON.parse(await readFile(path.join(root, "index.json"), "utf8"));

  await manager.dispatchPrompt(project, sessionId, {
    text: "first", system: "# Context\n", routedCapability: "method-distillation", runId: "run_a", requestId: "req_1", strictContext: true,
  });
  assert.equal((await index()).capability, "method-distillation");
  assert.equal(await readFile(path.join(root, "context.md"), "utf8"), "# Context\n", "the context carries no route of its own to read");

  // A steer into the running run writes no context, so the context on disk is still the routed one: its index says so too.
  await manager.dispatchPrompt(project, sessionId, {
    text: "<evimed-correction>x</evimed-correction>", runId: "run_a", requestId: "req_2", mode: "steer", strictContext: true,
  });
  assert.equal((await index()).capability, "method-distillation");
  assert.equal((await index()).contextRevision, "req_2");

  // Another run does not inherit it: a dispatch states its route, an unrouted one states none.
  await manager.dispatchPrompt(project, sessionId, {
    text: "second", system: "# Context 2\n", routedCapability: null, runId: "run_b", requestId: "req_3", strictContext: true,
  });
  assert.equal("capability" in await index(), false);
  await manager.dispatchPrompt(project, sessionId, {
    text: "<evimed-correction>y</evimed-correction>", runId: "run_c", requestId: "req_4", mode: "steer", strictContext: true,
  });
  assert.equal("capability" in await index(), false, "and a steer of a run that never stated one has nothing to keep");
  await manager.dispatchPrompt(project, sessionId, {
    text: "third", system: "# Context 3\n", routedCapability: "method-distillation", runId: "run_d", requestId: "req_5", strictContext: true,
  });
  await manager.dispatchPrompt(project, sessionId, {
    text: "<evimed-correction>z</evimed-correction>", runId: "run_e", requestId: "req_6", mode: "steer", strictContext: true,
  });
  assert.equal("capability" in await index(), false, "a steer keeps the route of its own run, not of the run before it");

  // Not an id: refused where it is written, not read back as one.
  await assert.rejects(() => manager.dispatchPrompt(project, sessionId, {
    text: "bad", system: "# Context\n", routedCapability: "../../etc", runId: "run_f", requestId: "req_7", strictContext: true,
  }), { code: "invalid_id" });
});

test("the brief writers file a dispatch under its session and refuse a call without one; nothing is written project-wide any more", async (t) => {
  // 2026-10-10 review D9: every caller passes a session id since e2eca41c4, and the branches that wrote the project-wide
  // context, memory and index were left behind. A call that names no session is a mistake, and it is refused where it is made
  // rather than written to a file every session of the project would read.
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  for (const call of [
    () => manager.writeRunContextFile(project, "# Context\n"),
    () => manager.writeRunMemoryFile(project, "memory"),
    () => manager.writeRunBriefIndex(project, "run_1"),
    () => manager.writeRunContextFile(project, "# Context\n", { sessionId: null }),
  ]) {
    await assert.rejects(call, { code: "invalid_id" });
  }
  await assert.rejects(() => readFile(path.join(project.workspaceDir, ".evimed-brief", "context.md"), "utf8"), { code: "ENOENT" });
  await assert.rejects(() => readFile(path.join(project.workspaceDir, ".evimed-brief", "memory.md"), "utf8"), { code: "ENOENT" });
  await assert.rejects(() => readFile(path.join(project.workspaceDir, ".evimed-brief", "index.json"), "utf8"), { code: "ENOENT" });
  await manager.writeRunContextFile(project, "# Context\n", { sessionId: "ses_own" });
  assert.equal(await readFile(path.join(project.workspaceDir, ".evimed-brief", "sessions", "ses_own", "context.md"), "utf8"), "# Context\n");
});

test("a bounded runtime excludes interactive prompts until its episode releases the runtime", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => {
    await manager.closeAll();
    await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const session = await manager.reserveBoundedRuntimeSession(project, {
    runId: "episode_bound", dailyLimit: 20, weeklyLimit: 80, runLimit: 8,
  });
  assert.equal(manager.boundedRuntimeScope(project).runId, "episode_bound");
  await assert.rejects(() => manager.createRuntimeSession(project), { code: "runtime_reserved_for_autopilot" });
  await assert.rejects(() => manager.dispatchPrompt(project, session.id, { text: "interactive" }), { code: "runtime_reserved_for_autopilot" });
  await manager.dispatchPrompt(project, session.id, { text: "autopilot", allowBounded: true });
  assert.equal(await manager.endBoundedRuntime(project, "episode_bound"), true);
  assert.equal(manager.boundedRuntimeScope(project), null);
});

test("the kernel spills onto the project volume, not into the 64 MiB tmpfs", async () => {
  // `--tmpfs /tmp:...size=64m` is a security bound. Both spill writers resolve
  // their directory from `os.tmpdir()` — `dsh-spill-local` writes the FULL text
  // of every tool result over `maxInlineBytes`, `dsh-subprocess-local` writes
  // captured bash output — and TMPDIR was set nowhere, so both landed on that
  // 64 MiB. Neither is pruned and the container is long-lived per project, so
  // it accumulates across a whole session history.
  //
  // What happens when it fills is the part worth a test: `spill-policy` catches
  // the failed write, warns INSIDE the container where nothing reads it, and
  // returns — which keeps the full untruncated text inline. The cap stops
  // applying silently and every oversized result enters the model's context
  // whole.
  const plan = buildRuntimeLaunchPlan(
    {
      dataDir: "/tmp/os-dsh-tmpdir",
      runtimeKernel: "dsh",
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeTransport: "unix",
      runtimeNetworkMode: "none",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
      // The production default, spelled out: without it the plan emits no
      // `--tmpfs` at all and the control below would pass by absence rather
      // than because the bound survived.
      runtimeTmpfs: "/tmp:rw,nosuid,nodev,size=64m",
    },
    {
      id: "p1",
      userId: "u1",
      rootDir: "/tmp/os-dsh-tmpdir/p1",
      workspaceDir: "/tmp/os-dsh-tmpdir/p1/workspace",
      runtimeDir: "/tmp/os-dsh-tmpdir/p1/runtime",
    },
    4096,
  );

  assert.ok(plan.args.includes(`TMPDIR=${runtimeTmpDir}`), "the kernel's temp root must be off the tmpfs");

  // The container path has to resolve to a host directory this plan creates,
  // or the container starts with a TMPDIR it cannot write to — which fails the
  // same way the tmpfs did, only sooner. Derived from the mount rather than
  // matched as a string: the host path ends in `container-runtime/tmp` while
  // the container sees `/runtime/tmp`, and an assertion on either spelling
  // alone would pass while they pointed at different places.
  const mount = plan.args.find((arg) => typeof arg === "string" && arg.includes(",dst=/runtime"));
  assert.ok(mount, "the project volume must be mounted at /runtime");
  const hostRuntimeRoot = mount.slice(mount.indexOf("src=") + 4, mount.indexOf(",dst="));
  const expectedHostTmp = path.join(hostRuntimeRoot, runtimeTmpDir.slice("/runtime/".length));
  assert.ok(
    plan.runtimeDirs.includes(expectedHostTmp),
    `the plan must create ${expectedHostTmp}; it creates ${JSON.stringify(plan.runtimeDirs)}`,
  );

  // Negative controls.
  // The tmpfs itself must stay: it is a security bound, and moving the spill
  // off it is not a reason to stop bounding /tmp.
  assert.ok(plan.args.includes("--tmpfs"), "the tmpfs bound must survive the fix");
  // And the spill must not be pointed anywhere the project cannot own: this is
  // per-project state, quota-accounted, deleted with the project.
  assert.match(runtimeTmpDir, /^\/runtime\//, "the spill belongs on the project volume");
  assert.notEqual(runtimeTmpDir, runtimeDshHome, "and not inside the kernel's home, which holds credentials");
});

test("a container that dies on its own is asked why, and only then removed", async () => {
  // Two halves that must both hold. Recording the cause is useless if the
  // container leaks; removing it first is what made the cause unavailable.
  const source = await readFile(new URL("../src/runtimeManager.mjs", import.meta.url), "utf8");
  // Comments stripped: they name the very things being checked, and a check
  // that matches its own explanation proves nothing — a mistake this audit has
  // now made three times.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  // The runtime's own exit handler, not the two unrelated ones earlier in the
  // file — `indexOf` found `waitForProcess`'s first and the assertions below
  // then measured the wrong function.
  const marker = 'appendRuntimeEvent(project, "exited"';
  const at = code.indexOf(marker);
  assert.ok(at > 0, "the runtime exit handler must record an `exited` event");
  const handlerStart = code.lastIndexOf('once("exit"', at);
  assert.ok(handlerStart > 0, "that record must live inside an exit handler");
  const body = code.slice(handlerStart, code.indexOf("recordRuntimeState", at));

  // The exit status is an argument, not something to go looking for. It was
  // discarded by a `()` parameter list for the life of this handler.
  // Asserted on the assignments, not on the parameter list or the field names.
  // `once("exit", () => {` also matches a pattern looking for an open paren,
  // and `exitCode` still appears in the record even when nothing sets it — the
  // first version of this control stayed green with the status discarded.
  for (const [field, from] of [["exitCode", "code"], ["exitSignal", "signal"]]) {
    const assignment = new RegExp(`runtime\\.${field}\\s*=[^;]*\\b${from}\\b`);
    assert.match(body, assignment, `${field} must be taken from the callback's own ${from} argument`);
  }
  assert.match(body, /runtime\.exitOutput\s*=/, "the container's last words must be captured onto the record");
  for (const field of ["exitCode", "exitSignal", "exitOutput"]) {
    assert.ok(body.includes(`${field}: runtime.${field}`) || body.includes(`${field}: runtime.exitOutput`), `the exited record must carry ${field}`);
  }
  // Removal comes after the record, or the evidence is gone again. The
  // removal is the provider's (`afterExit`), and the Docker provider's is the
  // container removal — both halves are held.
  const recordAt = body.indexOf(marker);
  const removeAt = body.indexOf("this.provider.afterExit(project, plan)");
  assert.ok(recordAt >= 0, "the exit must be recorded");
  assert.ok(removeAt >= 0, "a container that dies on its own must still be removed, or dropping --rm leaks it");
  assert.ok(removeAt > recordAt, "ask, then remove — the other order is what deleted the evidence");
  const dockerAfterExit = code.slice(code.indexOf("afterExit(project, plan) {", code.indexOf("class DockerRuntimeProvider")));
  assert.match(dockerAfterExit.slice(0, dockerAfterExit.indexOf("\n  }\n")), /cleanupDockerContainer\(plan\)/,
    "the Docker provider's own after-exit step is the container removal");

  // And the controller reports what a code alone cannot distinguish.
  const controller = await readFile(new URL("../src/runtimeControllerServer.mjs", import.meta.url), "utf8");
  assert.match(controller, /\{\{\.State\.OOMKilled\}\}/, "137 with and without an OOM kill lead to opposite fixes");
  assert.match(controller, /oomKilled:/);
});

test("every runtime record names the kernel through the one binding, not a literal", async () => {
  // Twelve literals said `opencode`, so every `exited`, `cleanup_failed` and
  // state record a DSH container produced was labelled with the other kernel.
  // Harmless alone, and kernel-blind for any reader that branches on it —
  // the same family as the image-label and release-manifest comparisons that
  // each had to learn the switch separately. One kernel does not retire the
  // property: a name written out by hand is a name that drifts from the socket
  // and the authority derived from the binding.
  const source = await readFile(new URL("../src/runtimeManager.mjs", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const literals = code.match(/kind: "(?:opencode|dsh)"/g) ?? [];
  assert.deepEqual(literals, [], `${literals.length} runtime records still hardcode the kernel name`);
  const bound = code.match(/kind: RUNTIME_KERNEL_NAME/g) ?? [];
  assert.ok(bound.length >= 9, `only ${bound.length} records ask the binding which kernel is running`);
  // And the binding is what the socket and the authority are built from, so the
  // three cannot drift apart.
  assert.match(code, /RUNTIME_AUTHORITY = `\$\{RUNTIME_KERNEL_NAME\}\.runtime`/);
  assert.match(code, /RUNTIME_SOCKET_FILE_NAME = `\$\{RUNTIME_KERNEL_NAME\}\.sock`/);
});

test("pid pressure is reported while the run is alive, and only once", () => {
  // The ceiling that killed three runs left one line of container output as its
  // only trace, readable solely after the fact. This says it during the run.
  //
  // Asserted against the real `recordPidSample`. The first version of this test
  // substituted the manager's method with a reimplementation of the same rule
  // and passed — proving the copy in the test, which is the exact defect this
  // audit has spent the day removing, committed while removing it.
  const runtime = {};
  assert.equal(recordPidSample(runtime, 40, 100), false, "well under the ceiling is not pressure");
  assert.equal(recordPidSample(runtime, 79, 100), false, "one below four fifths is still not pressure");
  assert.equal(recordPidSample(runtime, 80, 100), true, "four fifths of the ceiling is worth saying out loud");
  assert.equal(recordPidSample(runtime, 95, 100), false, "said once per runtime, not once per poll");

  // The peak is kept regardless, because "how close did it get" is the question
  // a raised ceiling has to answer, and a run that never crossed the threshold
  // still has an answer to it.
  assert.equal(runtime.peakPids, 95);

  // Negative controls: a missing or nonsensical limit must not report pressure,
  // and must not claim a peak it did not measure.
  const bare = {};
  assert.equal(recordPidSample(bare, 500, 0), false, "no ceiling means no pressure to report");
  assert.equal(recordPidSample(bare, Number.NaN, 100), false);
  assert.equal(bare.peakPids, undefined, "a rejected sample is not a measurement");
});

test("the memory ceiling is read in docker's own grammar, and an unreadable one disables the check", () => {
  // `runtimeMemoryLimit` is a string because `docker run --memory` takes one.
  // Comparing a byte count against "8g" without parsing it is how a pressure
  // check reports nothing forever — the shape of defect this whole audit is
  // about, and the reason this tiny function has a test at all.
  assert.equal(parseByteSize("4g"), 4 * 1024 ** 3);
  assert.equal(parseByteSize("8g"), 8 * 1024 ** 3);
  assert.equal(parseByteSize("512m"), 512 * 1024 ** 2);
  assert.equal(parseByteSize("2G"), 2 * 1024 ** 3, "docker accepts either case");
  assert.equal(parseByteSize("1024"), 1024, "a bare number is bytes");

  // Negative controls: anything unreadable must return 0, which the caller
  // treats as "no ceiling to compare against" rather than as a ceiling of zero
  // — the latter would report pressure on every sample of every run.
  for (const bad of ["bad", "", null, undefined, "-1g", "g", "4x"]) {
    assert.equal(parseByteSize(bad), 0, `${JSON.stringify(bad)} is not a size`);
  }
  // A zero the pattern accepts is the case the positivity guard exists for:
  // these reach the arithmetic and come out 0, and a caller that read 0 as a
  // real ceiling would report pressure on every sample of every run. The first
  // version of this control removed that guard and stayed green, because every
  // input it tried was already rejected by the pattern one line earlier —
  // a mutation that changed no behaviour rather than a weak assertion.
  for (const zero of ["0g", "0", "0.0m", "00"]) {
    assert.equal(parseByteSize(zero), 0, `${JSON.stringify(zero)} must not read as a ceiling`);
  }
  // The case the guard is actually for, and it took two failed controls to
  // find: the pattern puts no bound on digit count, so a long enough literal
  // overflows to Infinity. An infinite ceiling makes the pressure check
  // unreachable — every real reading is below it — which is the "reports
  // nothing forever" failure in its purest form.
  assert.equal(parseByteSize(`${"9".repeat(400)}g`), 0, "an overflowed ceiling is not a ceiling");
});

// --- abandoned response bodies -------------------------------------------

test("a body read abandoned over the size limit kills the stream, not just the reader lock", async () => {
  // `releaseLock()` alone detaches the reader and leaves the response paused
  // forever. On a unix-socket runtime that is one leaked fd here and one live
  // socat fork inside the container — measured at 1368 fds on the control
  // plane after a run whose transcript outgrew maxJsonBytes, because every
  // history poll threw 413 here and retried.
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024));
    },
    cancel() {
      cancelled = true;
    },
  });

  await assert.rejects(
    readRuntimeResponseBody(body, 4096),
    (error) => error?.code === "runtime_proxy_response_too_large",
  );

  assert.equal(cancelled, true, "the underlying stream must be cancelled, or its socket never closes");
});

test("an over-limit response releases its socket, proven at the socket, not at the API", async () => {
  // The unit test above can be satisfied by calling cancel() on a stream whose
  // socket stays open anyway. This one watches the server side of a real
  // connection: the server must observe the close. It fails on the unfixed
  // code by timing out — which is exactly how the leak behaved in production.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "open-science-leak-"));
  const socketPath = path.join(tmp, "runtime.sock");
  /** @type {(value: void) => void} */
  let sawClose;
  const closed = new Promise((resolve) => { sawClose = resolve; });
  const server = createServer((req, res) => {
    res.socket?.once("close", () => sawClose());
    res.writeHead(200, { "content-type": "application/octet-stream" });
    // More than the read limit below, in several chunks, then never end: a
    // transcript endpoint mid-stream. The close must come from the client.
    for (let i = 0; i < 8; i += 1) res.write(Buffer.alloc(64 * 1024));
  });
  await new Promise((resolve) => server.listen(socketPath, () => resolve(undefined)));
  try {
    const runtime = { socketPath, url: "http://runtime.local", password: null };
    const response = await requestRuntime(runtime, "http://runtime.local/session/history", {});
    assert.equal(response.status, 200);

    await assert.rejects(
      readRuntimeResponseBody(response.body, 128 * 1024),
      (error) => error?.code === "runtime_proxy_response_too_large",
    );

    /** @type {NodeJS.Timeout | undefined} */
    let guard;
    await Promise.race([
      closed,
      new Promise((_, reject) => {
        guard = setTimeout(() => reject(new Error("the server never saw the connection close: the socket leaked")), 5_000);
        guard.unref?.();
      }),
    ]);
    clearTimeout(guard);
  } finally {
    // Force-close whatever is still open. When this test FAILS, the leaked
    // socket itself would otherwise keep the event loop alive and hang the
    // whole test process — the bug preventing its own test run from ending.
    server.closeAllConnections?.();
    server.close();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});


test("the path form of the kernel's browser application is retired by name", async (t) => {
  // It could serve the document and every asset and still not work: the
  // application's plugin bundles and method calls are absolute paths built
  // from `location.origin`, so under a prefix they arrived at this control
  // plane and were answered with its own single-page document. Every request
  // read 200 and the page died at boot with "bootstrap facade is missing".
  // 410 rather than 404 because the path was linked to.
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-runtime-ui-path-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  const address = await app.listen(0, "127.0.0.1");
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const response = await fetch(`http://127.0.0.1:${address.port}/api/runtime-ui/default/`);
  assert.equal(response.status, 410);
  assert.equal((await response.json()).code, "runtime_ui_path_retired");
});

test("the retired pass-through stays retired when the browser application is enabled", async (t) => {
  // Enabling one surface must not resurrect the other: `/api/opencode/` is the
  // route already-deployed clients type, and it has to keep saying what
  // replaced it rather than starting to work again.
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-runtime-ui-on-"));
  const app = createWebApiApp({
    dataDir, port: 0, runtimeMode: "mock", devAuth: true, runtimeUiProxyEnabled: true,
  });
  const address = await app.listen(0, "127.0.0.1");
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const retired = await fetch(`http://127.0.0.1:${address.port}/api/opencode/default/session`, {
    headers: { "x-open-science-project": "default" },
  });
  assert.equal(retired.status, 410);
  assert.equal((await retired.json()).code, "runtime_passthrough_retired");
});

/**
 * An app with the browser-application origin bound, and a logged-in cookie for
 * it. The cookie is the same one the control plane issued: ports are not part
 * of a site, so the browser sends it to both.
 */
async function uiSurfaceFixture(t, overrides = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-runtime-ui-origin-"));
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "mock",
    devAuth: true,
    runtimeUiProxyEnabled: true,
    runtimeUiPort: 0,
    publicUrl: "https://science.example",
    runtimeUiPublicOrigin: "https://science.example:8443",
    ...overrides,
  });
  const address = await app.listen(0, "127.0.0.1");
  t.after(async () => {
    await app.close();
    // A mock runtime can finish its last workspace write during the recursive
    // walk. Retry that bounded race rather than leave an ENOTEMPTY hook failure.
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const seeded = await fetch(`http://127.0.0.1:${address.port}/api/projects`);
  const cookie = (seeded.headers.getSetCookie?.() ?? []).map((item) => item.split(";")[0]).join("; ");
  assert.ok(cookie, "the fixture needs a session cookie");
  const ui = app.runtimeUi.address();
  assert.ok(ui, "the browser-application origin must be bound when the surface is on");
  const me = await fetch(`http://127.0.0.1:${address.port}/api/me`, { headers: { cookie } });
  const csrfToken = (await me.json()).data.csrfToken;
  const response = await fetch(`http://127.0.0.1:${address.port}/api/runtime-ui/frames`, { method: "POST", headers: { cookie, "content-type": "application/json", "x-open-science-csrf": csrfToken }, body: JSON.stringify({ projectId: "default" }) });
  assert.equal(response.status, 201);
  const frame = (await response.json()).data;
  const frameCookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  return { app, address, cookie: `${cookie}; ${frameCookie}`, loginCookie: cookie, csrfToken, frame, uiBase: `http://127.0.0.1:${ui.port}${new URL(frame.frameUrl).pathname.slice(0, -1)}` };
}

test("the browser application's origin is bound only when the deployment serves it", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-runtime-ui-off-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  await app.listen(0, "127.0.0.1");
  t.after(async () => {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  assert.equal(app.runtimeUi.address(), null, "an unserved surface must not hold a port open");
});

test("the browser application's origin refuses anyone who is not logged in", async (t) => {
  const { uiBase } = await uiSurfaceFixture(t);
  const anonymous = await fetch(`${uiBase}/`, { redirect: "manual" });
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("content-type") ?? "", /text\/html/, "a frame shows a page, not JSON");
});

test("a framed prompt is refused when the account is over its cap, and reading is not", async (t) => {
  // The primary surface never passes through `/api/agent-runs/dispatch`, so a
  // cap that only guarded dispatch would be one the product's main path walks
  // around. It refuses the method that spends, not every method: reading your
  // own finished work is not spending, and locking someone out of it because
  // they are over a limit is the wrong refusal.
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-runtime-ui-spend-"));
  await mkdir(path.join(dataDir, ".openscience"), { recursive: true });
  await writeFile(
    path.join(dataDir, ".openscience", "usage.jsonl"),
    `${JSON.stringify({
      at: new Date().toISOString(),
      resourceType: "model",
      userId: "dev",
      projectId: "default",
      model: "deepseek-v4-pro",
      cacheHit: 0,
      cacheMiss: 1000,
      output: 500,
      cost: 40,
      currency: "CNY",
      priced: true,
    })}\n`,
    "utf8",
  );
  const { uiBase, cookie } = await uiSurfaceFixture(t, { dataDir, userDailySpendLimit: 10 });

  const prompted = await fetch(`${uiBase}/api/session/prompt`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://science.example:8443", "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "1", method: "session/prompt", payload: { args: {} } }),
  });
  assert.equal(prompted.status, 402);

  // A read of the same session is not refused for the same reason. Whatever
  // else the mock runtime answers, it is not a refusal about money.
  const read = await fetch(`${uiBase}/api/session/page`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://science.example:8443", "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "2", method: "session/page", payload: { request: {} } }),
  });
  assert.notEqual(read.status, 402);
});

test("the hosted browser application cannot reach the methods that change the deployment", async (t) => {
  // The panels that call these are hidden in the profile, but hiding a panel
  // hides a button: the page is JavaScript and can call anything. Each of
  // these either rewrites the runtime's own configuration, chooses a model the
  // release receipt does not certify, swaps the composition every gate
  // assumes, or reaches outside the project.
  const { uiBase, cookie } = await uiSurfaceFixture(t);
  const denied = [
    "settings/update",
    "settings/describe",
    "credentials/set",
    "llm/discoverModels",
    "directoryPicker/pick",
    "goals/create",
    "agentTeams/createTask",
    "cordis/dynamic-package",
    "messageFeedback/put",
    "agentPresets/select",
    "session/selectModel",
    "session/openWorkspacePath",
    "workspace/delete",
  ];
  for (const method of denied) {
    const response = await fetch(`${uiBase}/api/${method}`, {
      method: "POST",
      headers: { cookie, Origin: "https://science.example:8443", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 403, `${method} must be refused`);
    const body = await response.json();
    assert.equal(body.error.code, "runtime_ui_method_denied");
    assert.match(body.error.message, new RegExp(method.replace("/", "\\/")), "the refusal names the method");
  }

  // And the conversation itself is not collateral damage: whatever the kernel
  // answers, it is not this surface refusing the call.
  const allowed = await fetch(`${uiBase}/api/session/create`, {
    method: "POST",
    headers: { cookie, Origin: "https://science.example:8443", "content-type": "application/json" },
    body: "{}",
  });
  const body = await allowed.json().catch(() => ({}));
  assert.notEqual(body?.error?.code, "runtime_ui_method_denied");
});

test("a message steered into a running turn through the hosted frame reaches that run's ledger row", async (t) => {
  // The composition root must hand the frame surface the run ledger itself:
  // the kernel's composer is where the researcher types, and without this the
  // learning loop's correction trigger has no in-run source (2026-09-28).
  const f = await uiSurfaceFixture(t);
  const me = await (await fetch(`http://127.0.0.1:${f.address.port}/api/me`, { headers: { cookie: f.loginCookie } })).json();
  const user = await f.app.store.userById(String(me.data.user.id));
  const project = await f.app.store.requireProject(user, "default");
  f.app.agentRuns.scheduleMonitor = () => {};
  const { run } = await f.app.agentRuns.reserveRun(project,
    { sessionId: "s-frame", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null }, { baselineCursor: null });
  const steer = await fetch(`${f.uiBase}/api/session/prompt`, {
    method: "POST",
    headers: { cookie: f.cookie, Origin: "https://science.example:8443", "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: "steer", method: "session/prompt",
      payload: { args: { request: { requestId: "steer-1", sessionId: "s-frame", mode: "steer", content: [{ type: "text", text: "只纳入随机对照试验" }] } } } }),
  });
  await steer.text();
  assert.equal((await f.app.agentRuns.list(project)).find((item) => item.id === run.id)?.corrections, 1);
});

test("a frame is minted by the authenticated control plane only for an owned project", async (t) => {
  const { uiBase, loginCookie: cookie, csrfToken, address } = await uiSurfaceFixture(t);
  const created = await fetch(`http://127.0.0.1:${address.port}/api/projects`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ id: "second", name: "Second" }),
  });
  assert.ok([200, 201].includes(created.status));
  const create = (projectId) => fetch(`http://127.0.0.1:${address.port}/api/runtime-ui/frames`, {
    method: "POST", headers: { cookie, "content-type": "application/json", "x-open-science-csrf": csrfToken }, body: JSON.stringify({ projectId }),
  });
  const pinned = await create("second");
  assert.equal(pinned.status, 201);
  assert.match(pinned.headers.get("set-cookie"), /evimed_ui_frame=.+; Path=\/__evimed\/f\/[^/]+\/; HttpOnly/);
  assert.equal((await create("someone-elses")).status, 404);
  assert.equal((await fetch(`${uiBase}/?project=second`, { headers: { cookie }, redirect: "manual" })).status, 401);
});

test("an unauthenticated browser-application socket is refused", async (t) => {
  const { uiBase } = await uiSurfaceFixture(t);
  const port = Number(new URL(uiBase).port);
  const result = await new Promise((resolve) => {
    const req = httpRequest({
      hostname: "127.0.0.1",
      port,
      path: "/api/remote.mux",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    req.on("upgrade", (res, socket) => { socket.destroy(); resolve({ upgraded: true, status: res.statusCode }); });
    req.on("response", (res) => { res.resume(); resolve({ upgraded: false, status: res.statusCode }); });
    req.on("error", () => resolve({ upgraded: false, status: 0 }));
    req.end();
  });
  assert.equal(result.upgraded, false);
  assert.equal(result.status, 401);
});

test("a production deployment cannot serve the application at an address nobody can reach", async () => {
  // Switched on with no port is a listener on an arbitrary free one; switched
  // on with no public origin is a page that cannot name what to frame. Both
  // read, from the outside, exactly like the product having no session surface.
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-runtime-ui-readiness-"));
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "mock",
    allowMockRuntime: true,
    production: true,
    runtimeUiProxyEnabled: true,
    runtimeUiPort: 0,
    publicUrl: "https://science.example",
  });
  try {
    const address = await app.listen(0, "127.0.0.1");
    const ready = await fetch(`http://127.0.0.1:${address.port}/api/ready`);
    const body = await ready.json();
    const runtime = body?.data?.checks?.runtime ?? body?.checks?.runtime ?? {};
    assert.equal(runtime.ok, false, "readiness must refuse the pair");
    assert.equal(runtime.code, "runtime_ui_port_required");
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});


test("scoped native requests preserve raw combo queries exactly once, rewrite redirects and keep assets private", async (t) => {
  const f = await uiSurfaceFixture(t);
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    if (req.url.startsWith("/redirect")) { res.writeHead(302, { location: "/?native=yes", "cache-control": "public, max-age=3600" }); res.end(); return; }
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=3600", etag: '"shared"' });
    res.end("window.nativeAsset = true;");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    f.app.runtimeManager.start = async () => ({ url: `http://127.0.0.1:${upstream.address().port}`, cookie: "native=internal", close: async () => {} });
    for (const suffix of ["/plugins/??@deepseek-ai/client,@evimed/socket&rev=a%2Fb&x=1&x=2", "/api/session/page?cursor=%2B%2F&limit=20", "/assets/index.js"]) {
      const response = await fetch(`${f.uiBase}${suffix}`, { headers: { cookie: f.cookie } });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), "window.nativeAsset = true;");
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(response.headers.get("etag"), null);
      assert.equal(seen.at(-1), suffix);
    }
    const redirect = await fetch(`${f.uiBase}/redirect`, { headers: { cookie: f.cookie }, redirect: "manual" });
    assert.equal(redirect.headers.get("location"), `${new URL(f.frame.frameUrl).pathname}?native=yes`);
  } finally {
    // Release listeners before after-hooks: a failed temp-tree cleanup must not
    // skip the upstream closer and keep the entire test worker alive.
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("HTTP frame authentication is revalidated after runtime startup before sending native requests", async (t) => {
  const f = await uiSurfaceFixture(t);
  let requests = 0;
  const upstream = createServer((_req, res) => { requests++; res.end("should not reach"); });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    f.app.runtimeManager.start = async () => {
      await f.app.store.logout({ headers: { cookie: f.loginCookie } });
      return { url: `http://127.0.0.1:${upstream.address().port}`, cookie: "native=internal", close: async () => {} };
    };
    const response = await fetch(`${f.uiBase}/assets/index.js`, { headers: { cookie: f.cookie } });
    assert.equal(response.status, 401);
    assert.equal(requests, 0);
  } finally {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("frame policy inspection preserves the exact native workspace request body through the real proxy", async (t) => {
  const f = await uiSurfaceFixture(t);
  let received = "";
  const upstream = createServer((req, res) => {
    req.on("data", chunk => { received += chunk; });
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  try {
    f.app.runtimeManager.start = async () => ({ url: `http://127.0.0.1:${upstream.address().port}`, cookie: "native=internal", close: async () => {} });
    f.app.runtimeManager.runtimeWorkspaceRoot = () => "/workspace";
    const body = JSON.stringify({ type: "client-request", rpcId: "bind", method: "workspace/create", payload: { args: { request: { path: "/workspace" } } } });
    const response = await fetch(`${f.uiBase}/api/workspace/create`, { method: "POST", headers: { cookie: f.cookie, Origin: "https://science.example:8443", "content-type": "application/json" }, body });
    assert.equal(response.status, 200);
    assert.equal(received, body);
  } finally {
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  }
});

/** Records the full `docker run` argv, which is where the container's
 *  environment and its mounts are actually decided. */
async function fakeDockerArgvBin(root) {
  const bin = path.join(root, "docker-argv-stub.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
import fs from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "rm") {
  process.stderr.write("Error: No such container: " + args[2] + "\\n");
  process.exit(1);
}
if (args[0] !== "run") process.exit(2);
fs.writeFileSync(process.env.RUNTIME_ARGV_LOG, JSON.stringify(args));
process.exit(0);
`,
    { mode: 0o755 },
  );
  return bin;
}

/** A `CapsuleService` stand-in holding one capsule of entries. */
function fakeCapsuleService(items, entriesById) {
  return {
    // One capsule per person since 2026-10-24: what is in force is the account's list, read without a project.
    async active(_userId) { return { record: null, items }; },
    async entries(_userId, capsuleId) { return { items: entriesById[capsuleId] ?? [], nextCursor: null }; },
  };
}

function capsuleEntry(id, payload = {}) {
  return {
    id,
    revision: 1,
    payload: {
      capsuleId: "capsule-a",
      factKind: "method_preference",
      layer: "methods",
      status: "approved",
      origin: "explicit",
      content: "Always quote the source sentence.",
      ...payload,
    },
  };
}

test("buildRuntimeLaunchPlan leaves the capsule methods directory unnamed when the project has none", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-rt-capsule-empty-"));
  const emptyProject = { ...project, rootDir: tmp, runtimeDir: path.join(tmp, "runtime") };
  try {
    const config = {
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker",
      runtimeContainerImage: "evimed-runtime-dsh:test",
      runtimeTransport: "unix",
      runtimeNetworkMode: "none",
      runtimeCpuLimit: "1",
      runtimeMemoryLimit: "1g",
      runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
      deepseekProviderEnabled: true,
      deepseekModel: "deepseek-v4-pro",
      modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
      modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
      evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
      runtimeSandboxEnforcement: "full",
    };
    const plan = buildRuntimeLaunchPlan(config, emptyProject, 49152);
    // The empty string is the plugin's own schema default and its documented
    // "no capsule is mounted" value, so nothing is mounted and nothing is named.
    assert.ok(plan.args.includes("EVIMED_CAPSULE_METHODS_DIR="));
    assert.equal(plan.args.some((arg) => String(arg).includes(`dst=${runtimeCapsuleMethodsDir}`)), false);
    // `--mount type=bind` refuses a missing source, so a plan that named one
    // would fail the launch; the launch creates every other runtime directory
    // and must not create this one, because an unmounted methods directory is
    // a directory with no reader.
    assert.equal(plan.runtimeDirs.includes(capsuleMethodsHostDir(emptyProject)), false);
    assert.equal(existsSync(capsuleMethodsHostDir(emptyProject)), false);
    assert.equal(
      dshProfileInput(config, emptyProject, plan, "deepseek-v4-pro", `${runtimeDshHome}/evimed-workload-token`).capsuleMethodsDir,
      "",
    );
    // The whole rule, both values of it: there is no host-path form, because
    // `buildRuntimeLaunchPlan` refuses every sandbox mode but docker by name.
    assert.equal(capsuleMethodsRuntimePath({ capsuleMethodCount: 0 }), "");
    assert.equal(capsuleMethodsRuntimePath({ capsuleMethodCount: 2 }), runtimeCapsuleMethodsDir);
    assert.throws(
      () => buildRuntimeLaunchPlan({ ...config, runtimeSandboxMode: "host" }, emptyProject, 49152),
      (error) => error?.code === "invalid_runtime_sandbox",
    );
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an active capsule's approved methods reach the container environment and the profile input as one path", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-rt-capsule-mount-"));
  const projectRoot = path.join(tmp, "project");
  const runtimeProject = {
    ...project,
    rootDir: projectRoot,
    baseDir: path.join(projectRoot, "workspace"),
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
    metaDir: path.join(projectRoot, ".openscience"),
  };
  await Promise.all([
    mkdir(runtimeProject.workspaceDir, { recursive: true }),
    mkdir(runtimeProject.runtimeDir, { recursive: true }),
    mkdir(runtimeProject.metaDir, { recursive: true }),
  ]);
  const argvLog = path.join(tmp, "docker-argv.json");
  const previousArgvLog = process.env.RUNTIME_ARGV_LOG;
  process.env.RUNTIME_ARGV_LOG = argvLog;
  const manager = new RuntimeManager({
    production: false,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: await fakeDockerArgvBin(tmp),
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
    runtimeProxyConnectTimeoutMs: 1_000,
    runtimeReadyTimeoutMs: 1_000,
    maxLogFileBytes: 1024 * 1024,
    deepseekProviderEnabled: true,
    deepseekModel: "deepseek-v4-pro",
    modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
    modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
    evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
    evimedWorkloadTokenTtlSeconds: 300,
    runtimeSandboxEnforcement: "full",
  });
  manager.capsuleService = fakeCapsuleService(
    [{ capsuleId: "capsule-a", mode: "own" }],
    {
      "capsule-a": [
        capsuleEntry("mounted"),
        // Everything an imported work-style pack arrives as. It is present in
        // the capsule and must not be present in the run.
        capsuleEntry("imported", { status: "candidate", origin: "system" }),
      ],
    },
  );
  try {
    // The stub answers and exits, so the start itself fails; the argv it
    // recorded is the evidence.
    await assert.rejects(() => manager.startKernel(runtimeProject), (error) => error?.code === "runtime_exited");
    const args = JSON.parse(await readFile(argvLog, "utf8"));
    const hostDir = capsuleMethodsHostDir(runtimeProject);
    assert.ok(
      args.includes(`type=bind,src=${hostDir},dst=${runtimeCapsuleMethodsDir},readonly`),
      "the methods a run reads must be mounted read-only",
    );
    assert.ok(
      args.includes(`EVIMED_CAPSULE_METHODS_DIR=${runtimeCapsuleMethodsDir}`),
      "a name missing from the --env list leaves the plugin on its schema default",
    );
    assert.deepEqual((await readdir(hostDir)).sort(), ["_selection.json", "mounted"], "only the approved entry is materialized, beside the file that says why each learned method is there");
    // Outside the container's `/runtime` mount, which is read-write: inside it,
    // the same files would also be reachable at a writable path.
    const runtimeMountRoot = path.join(runtimeProject.runtimeDir, "container-runtime");
    assert.equal(hostDir.startsWith(runtimeMountRoot + path.sep), false);
    assert.ok(args.includes("--mount"));
    assert.equal(
      args.some((arg) => String(arg).startsWith("type=bind,") && String(arg).includes(`src=${runtimeMountRoot},`)
        && String(arg).includes(",readonly")),
      false,
      "the runtime root itself is mounted read-write, so the methods must not live under it",
    );
    assert.match(
      await readFile(path.join(hostDir, "mounted", "SKILL.md"), "utf8"),
      /^---\nname: method-mounted\n/,
    );

    // The other half of the same deployment: the patch input the kernel's own
    // profile is rendered from. The two are built by different functions and
    // have to describe one directory.
    const plan = buildRuntimeLaunchPlan(manager.config, runtimeProject, 49152);
    assert.equal(
      dshProfileInput(manager.config, runtimeProject, plan, "deepseek-v4-pro", `${runtimeDshHome}/evimed-workload-token`).capsuleMethodsDir,
      runtimeCapsuleMethodsDir,
    );
    assert.equal(
      args.find((arg) => String(arg).startsWith("EVIMED_CAPSULE_METHODS_DIR=")),
      `EVIMED_CAPSULE_METHODS_DIR=${dshProfileInput(manager.config, runtimeProject, plan, "deepseek-v4-pro", `${runtimeDshHome}/evimed-workload-token`).capsuleMethodsDir}`,
    );

    // How many methods this launch mounted, on the ledger row. Without it,
    // "the capsule service was never assigned" and "the capsule had methods and
    // they loaded" are the same observation from outside the container.
    const state = JSON.parse(await readFile(path.join(runtimeProject.metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.capsuleMethodsMounted, 1);
    const events = (await readFile(path.join(runtimeProject.metaDir, "runtime.jsonl"), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.find((event) => event.event === "starting").capsuleMethodsMounted, 1);
  } finally {
    if (previousArgvLog == null) delete process.env.RUNTIME_ARGV_LOG;
    else process.env.RUNTIME_ARGV_LOG = previousArgvLog;
    await manager.closeAll();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a project whose capsules hold no mountable method mounts an empty methods directory, which a later selection fills", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-rt-capsule-none-"));
  const projectRoot = path.join(tmp, "project");
  const runtimeProject = {
    ...project,
    rootDir: projectRoot,
    baseDir: path.join(projectRoot, "workspace"),
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
    metaDir: path.join(projectRoot, ".openscience"),
  };
  await Promise.all([
    mkdir(runtimeProject.workspaceDir, { recursive: true }),
    mkdir(runtimeProject.runtimeDir, { recursive: true }),
    mkdir(runtimeProject.metaDir, { recursive: true }),
  ]);
  const argvLog = path.join(tmp, "docker-argv.json");
  const previousArgvLog = process.env.RUNTIME_ARGV_LOG;
  process.env.RUNTIME_ARGV_LOG = argvLog;
  const manager = new RuntimeManager({
    production: false,
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    runtimeContainerBin: await fakeDockerArgvBin(tmp),
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
    runtimePidsLimit: 64,
    allowRuntimeHostNetwork: false,
    runtimeProxyConnectTimeoutMs: 1_000,
    runtimeReadyTimeoutMs: 1_000,
    maxLogFileBytes: 1024 * 1024,
    deepseekProviderEnabled: true,
    deepseekModel: "deepseek-v4-pro",
    modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
    modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
    evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
    evimedWorkloadTokenTtlSeconds: 300,
    runtimeSandboxEnforcement: "full",
  });
  manager.capsuleService = fakeCapsuleService(
    [{ capsuleId: "capsule-a", mode: "own" }],
    { "capsule-a": [capsuleEntry("retired-one", { status: "retired" })] },
  );
  try {
    await assert.rejects(() => manager.startKernel(runtimeProject), (error) => error?.code === "runtime_exited");
    const args = JSON.parse(await readFile(argvLog, "utf8"));
    // An empty directory is mounted (read-only, and named to the plugin): the methods a refresh writes later reach this runtime
    // without a restart, and a runtime launched with none is no longer one that can never be given any.
    assert.ok(args.includes(`EVIMED_CAPSULE_METHODS_DIR=${runtimeCapsuleMethodsDir}`));
    assert.ok(args.includes(`type=bind,src=${capsuleMethodsHostDir(runtimeProject)},dst=${runtimeCapsuleMethodsDir},readonly`));
    assert.deepEqual(await readdir(capsuleMethodsHostDir(runtimeProject)), ["_selection.json"], "no method directory: nothing was approved");
    const state = JSON.parse(await readFile(path.join(runtimeProject.metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.capsuleMethodsMounted, 0, "zero is a reading, not a missing field");
  } finally {
    if (previousArgvLog == null) delete process.env.RUNTIME_ARGV_LOG;
    else process.env.RUNTIME_ARGV_LOG = previousArgvLog;
    await manager.closeAll();
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the volume-backed hosted launch mounts the methods subpath, and mounts it read-only", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "os-rt-capsule-volume-"));
  const projectRoot = path.join(dataDir, "users/alice/projects/paper1");
  const volumeProject = {
    ...project,
    rootDir: projectRoot,
    workspaceDir: path.join(projectRoot, "workspace"),
    runtimeDir: path.join(projectRoot, "runtime"),
  };
  await mkdir(volumeProject.runtimeDir, { recursive: true });
  try {
    const written = await materializeCapsuleMethods({
      capsules: fakeCapsuleService([{ capsuleId: "capsule-a", mode: "own" }], { "capsule-a": [capsuleEntry("mounted")] }),
      project: volumeProject,
      directory: capsuleMethodsHostDir(volumeProject),
    });
    assert.equal(written.count, 1);
    const plan = buildRuntimeLaunchPlan(
      {
        dataDir,
        runtimeSandboxMode: "docker",
        runtimeContainerBin: "docker",
        runtimeContainerImage: "evimed-runtime-dsh:test",
        runtimeDataVolume: "open-science-data",
        runtimeTransport: "unix",
        runtimeNetworkMode: "none",
        runtimeCpuLimit: "1",
        runtimeMemoryLimit: "1g",
        runtimePidsLimit: 64,
        allowRuntimeHostNetwork: false,
      },
      volumeProject,
      4096,
    );
    const subpath = "users/alice/projects/paper1/runtime/capsule-methods";
    assert.ok(plan.args.includes(`type=volume,src=open-science-data,dst=${runtimeCapsuleMethodsDir},volume-subpath=${subpath},readonly`));
    // Negative control: the writable form of the same mount must not be there.
    assert.equal(
      plan.args.includes(`type=volume,src=open-science-data,dst=${runtimeCapsuleMethodsDir},volume-subpath=${subpath}`),
      false,
      "a writable methods mount would let a run rewrite the user's own approved method",
    );
    assert.ok(plan.args.includes(`EVIMED_CAPSULE_METHODS_DIR=${runtimeCapsuleMethodsDir}`));
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// --- the plugin proof ------------------------------------------------------
// `probePlugin` used to compare the kernel's proof against two literals of its
// own: the string "0.3.2" and five tool names. Both are recorded facts about
// an installed bundle, and a third copy of a fact is a third place for it to
// drift from the image.

const pluginSupportRecord = JSON.parse(
  await readFile(new URL("../../../runtime/skills/community/plugin-support.json", import.meta.url), "utf8"),
);
const recordedCite = pluginSupportRecord.communityToolBundles.find((/** @type {any} */ entry) => entry.name === PLUGIN_ID);
const twoPluginRegistry = pluginRegistryFrom(
  {
    communityToolBundles: [
      recordedCite,
      { name: "dsh-notes", version: "1.0.0", status: "installed", tools: ["note_add"] },
    ],
  },
  new Set([PLUGIN_ID, "dsh-notes"]),
);

test("the tools a probe demands are the tools the record states, in both deployment shapes", () => {
  assert.ok(recordedCite?.tools?.length > 0, "the support record must state dsh-cite's tools for this test to mean anything");
  // A checkout: the registry is derived from the record and carries them.
  assert.deepEqual([...expectedPluginTools(pluginEntry(PLUGIN_ID, pluginRegistryFrom(pluginSupportRecord)))].sort(), [...recordedCite.tools].sort());
  // A released web image: `deploy/web/Dockerfile` does not copy
  // `runtime/skills/community/`, so the registry falls back to the in-module
  // snapshot. It has to state the same tools, or the released control plane
  // expects zero registered tools while the runtime proves five — every apply
  // failing its probe into a rollback, in production only — and serves the
  // plugin card an empty tool list besides.
  const shipped = pluginEntry(PLUGIN_ID, pluginRegistryFrom(PLUGIN_SUPPORT_SNAPSHOT));
  assert.deepEqual([...shipped.tools].sort(), [...recordedCite.tools].sort(),
    "the shipped snapshot has drifted from runtime/skills/community/plugin-support.json");
  assert.deepEqual([...expectedPluginTools(shipped)].sort(), [...recordedCite.tools].sort());
  // And a bundle whose tools this deployment cannot state is not one whose
  // proof it can check: it fails the probe rather than passing on an empty
  // expectation.
  assert.throws(() => expectedPluginTools({ id: "dsh-notes", tools: [] }), { status: 502, code: "plugin_probe_invalid" });
  assert.deepEqual(expectedPluginTools({ id: "dsh-notes", tools: ["note_add"] }), ["note_add"]);
});

/** A manager with one running runtime and a scripted kernel proof.
 * @param {any} proof @param {Map<string,any>|null} registry */
function probeManager(proof, registry = null) {
  const manager = new RuntimeManager({});
  /** @type {string[]} */ const asked = [];
  manager.runtimes.set(`${project.userId}:${project.id}`, { modelGatewayTokenJti: "gen-1" });
  if (registry) manager.pluginService = { entry: (/** @type {string} */ id) => pluginEntry(id, registry) };
  manager.callKernel = async (/** @type {any} */ _r, /** @type {any} */ _p, /** @type {string} */ method) => { asked.push(method); return proof; };
  return { manager, asked };
}
const citeProof = { binaryVersion: recordedCite.version, enabled: true, revision: 7, timeoutMs: 4000, tools: [...recordedCite.tools].reverse() };
const citeExpected = { revision: 7, enabled: true, settings: { timeoutMs: 4000 } };

test("dsh-cite's probe verdict is the verdict it always was", async () => {
  const { manager, asked } = probeManager(citeProof);
  assert.deepEqual(await manager.probePlugin(project, citeExpected), { generation: "gen-1", upstream: null });
  assert.deepEqual(await manager.probePlugin(project, citeExpected, PLUGIN_ID), { generation: "gen-1", upstream: null },
    "naming the default plugin must be the same call as naming nothing");
  assert.deepEqual(asked, ["evimedPlugins/verify", "evimedPlugins/verify"]);
  // Each refusal names the comparison that failed, with both values: the first
  // production apply (2026-09-27) could not tell whether a comparison had
  // failed at all.
  for (const [broken, reason] of [
    [{ ...citeProof, binaryVersion: "0.0.0" }, `binaryVersion "0.0.0", expected "${recordedCite.version}"`],
    [{ ...citeProof, revision: 6 }, "revision 6, expected 7"],
    [{ ...citeProof, timeoutMs: 5000 }, "timeoutMs 5000, expected 4000"],
    [{ ...citeProof, tools: recordedCite.tools.slice(1) }, "tools ["],
    [{ ...citeProof, tools: [...recordedCite.tools, "cite_extra"] }, '"cite_extra"'],
    [{ ...citeProof, enabled: false, tools: [] }, "enabled false, expected true"],
    [{ ...citeProof, tools: undefined }, "the proof lists no tools"],
    [null, "the kernel returned no proof"],
  ]) {
    await assert.rejects(probeManager(broken).manager.probePlugin(project, citeExpected),
      (/** @type {any} */ error) => error.status === 502 && error.code === "plugin_probe_invalid" && error.message.includes(reason));
  }
  assert.equal(pluginProofMismatch(citeProof, citeExpected, recordedCite.version, ["timeoutMs"], [...recordedCite.tools]), null);
  // The source's health rides beside the proof and is never part of its
  // verdict: Crossref answering 429 (or timing out, as a quarter of requests
  // from the production host did on 2026-09-26) is a proved configuration with
  // a warning, not a refused one.
  for (const [upstream, reported] of [
    [{ ok: false, code: "http_429" }, { ok: false, code: "http_429" }],
    [{ ok: false, code: "citation_gateway_timeout" }, { ok: false, code: "citation_gateway_timeout" }],
    [{ ok: false, code: "Not A Code!" }, { ok: false, code: "upstream_unhealthy" }],
    [{ ok: false }, { ok: false, code: "upstream_unhealthy" }],
    [{ ok: true, code: "ignored" }, { ok: true, code: null }],
    [{ code: "http_429" }, null],
    ["unhealthy", null],
  ]) {
    assert.deepEqual(await probeManager({ ...citeProof, upstream }).manager.probePlugin(project, citeExpected),
      { generation: "gen-1", upstream: reported }, JSON.stringify(upstream));
  }
  assert.deepEqual(pluginUpstreamHealth({ ok: false, code: "http_504" }), { ok: false, code: "http_504" });
  // Disabled is proved by an empty registration, not by a smaller one.
  const disabled = { revision: 7, enabled: false, settings: { timeoutMs: 4000 } };
  assert.deepEqual(await probeManager({ ...citeProof, enabled: false, tools: [] }).manager.probePlugin(project, disabled), { generation: "gen-1", upstream: null });
  await assert.rejects(probeManager({ ...citeProof, enabled: false, tools: ["cite_health"] }).manager.probePlugin(project, disabled),
    { status: 502, code: "plugin_probe_invalid" });
});

test("the version a probe demands comes from the registry, so moving the pin moves the probe", async () => {
  // The literal this replaced could not do this: with "0.3.2" written into the
  // comparison, a registry that says the image installs 0.3.4 would certify a
  // container still running 0.3.2.
  const upgraded = pluginRegistryFrom({ communityToolBundles: [{ ...recordedCite, version: "0.3.4" }] });
  await assert.rejects(probeManager(citeProof, upgraded).manager.probePlugin(project, citeExpected),
    { status: 502, code: "plugin_probe_invalid" });
  assert.deepEqual(
    await probeManager({ ...citeProof, binaryVersion: "0.3.4" }, upgraded).manager.probePlugin(project, citeExpected),
    { generation: "gen-1", upstream: null },
  );
});

test("a probe reaches no verdict for a bundle whose configuration this deployment cannot read back", async () => {
  // `evimedPlugins/verify` takes no arguments and has one implementation, and
  // the proof it returns is dsh-cite's shape: a version, an enabled bit, a
  // revision, a `timeoutMs` and a tool list. A second registered bundle
  // declares no settings at all — `PLUGIN_SETTINGS_SCHEMAS` in
  // pluginService.mjs names dsh-cite alone, so `validatePluginConfig` forces
  // its saved configuration to `{}` — and the `timeoutMs` the kernel proves is
  // then some other registration's. So there is no verdict to reach, with its
  // own proof or with dsh-cite's, and the kernel is not asked for one.
  const notesProof = { binaryVersion: "1.0.0", enabled: true, revision: 7, timeoutMs: 4000, tools: ["note_add"] };
  const notesExpected = { revision: 7, enabled: true, settings: {} };
  for (const proof of [notesProof, citeProof]) {
    const notes = probeManager(proof, twoPluginRegistry);
    await assert.rejects(notes.manager.probePlugin(project, notesExpected, "dsh-notes"), { status: 502, code: "plugin_probe_invalid" });
    assert.deepEqual(notes.asked, [], "a configuration this deployment cannot prove must not reach the kernel");
  }
  // The rule at its own boundary: exactly the settings that one proof shape
  // restates. Adding a second setting to dsh-cite's schema without teaching the
  // proof to carry it turns every probe below red here, rather than certifying
  // a value the kernel never mentioned.
  assert.deepEqual(provenPluginSettings(pluginEntry(PLUGIN_ID)), ["timeoutMs"]);
  assert.throws(() => provenPluginSettings({ settings: {} }), { status: 502, code: "plugin_probe_invalid" });
  assert.throws(() => provenPluginSettings({ settings: { timeoutMs: {}, pageSize: {} } }), { status: 502, code: "plugin_probe_invalid" });
  // And the relationship that keeps the claim honest: every plugin this
  // deployment registers is one it can prove. Registering a second bundle
  // lands here, naming it, instead of in a user's failed apply.
  for (const entry of PLUGIN_REGISTRY.values()) {
    assert.doesNotThrow(() => provenPluginSettings(entry),
      `${entry.id} declares settings evimedPlugins/verify does not restate; teach the kernel's proof before registering it`);
  }
  // dsh-cite is untouched by the second registration.
  assert.deepEqual(await probeManager(citeProof, twoPluginRegistry).manager.probePlugin(project, citeExpected), { generation: "gen-1", upstream: null });
  // And a plugin this image never approved is refused before the kernel is asked.
  const unapproved = probeManager(citeProof);
  await assert.rejects(unapproved.manager.probePlugin(project, citeExpected, "dsh-browse"), { status: 404, code: "plugin_not_supported" });
  assert.deepEqual(unapproved.asked, [], "an unapproved plugin must not reach the kernel at all");
});

test("a launch plan carries one plugin's configuration, and a second bundle's cannot be rendered at all", () => {
  // Not a count of registered plugins: `pluginService.test.mjs` already holds
  // the registry to dsh-cite alone and `APPLY_PATH_PLUGIN_IDS` refuses a record
  // that says otherwise, so a count here would only repeat that failure with a
  // longer message. What is unpinned without this test is the launch half —
  // that the single `pluginConfig` a plan takes is one plugin's, and that a
  // configuration shaped like any other bundle's is refused rather than
  // rendered into a container that would read it as dsh-cite's.
  const base = {
    presetSkillsDir: "", capabilitiesDir: "", capabilitySkillsDir: "", capsuleMethodsDir: "",
    capsuleGatewayUrl: "", workloadTokenFile: "", bundleVersion: "",
    flags: /** @type {any} */ ({}), limits: /** @type {any} */ ({}),
  };
  const environment = runtimeEnvironment({ ...base, pluginConfig: { revision: 9, enabled: true, settings: { timeoutMs: 4000 } } });
  const other = runtimeEnvironment({ ...base, pluginConfig: { revision: 10, enabled: false, settings: { timeoutMs: 9000 } } });
  assert.deepEqual(
    Object.keys(other).filter((name) => other[name] !== environment[name]).sort(),
    ["EVIMED_CITE_CONFIG_REVISION", "EVIMED_CITE_ENABLED", "EVIMED_CITE_TIMEOUT_MS"],
    "the one configuration a plan carries must move exactly one plugin's variables",
  );
  // A second bundle's validated configuration is `{}` — it declares no settings
  // — and this is where that stops: the container environment is dsh-cite's
  // schema, so rendering another bundle's configuration is a refusal, not a
  // silent default. Teaching it means teaching dshProfilePatch.mjs, the
  // `evimed-citation-bridge` preset row and the controller protocol first.
  assert.throws(
    () => runtimeEnvironment({ ...base, pluginConfig: { revision: 9, enabled: true, settings: {} } }),
    { code: "plugin_config_invalid" },
  );

  const plan = buildRuntimeLaunchPlan(
    {
      dataDir: "/tmp/os-plugin-plan", runtimeKernel: "dsh", runtimeSandboxMode: "docker",
      runtimeContainerBin: "docker", runtimeContainerImage: "evimed-runtime-dsh:test", runtimeTransport: "unix",
      runtimeNetworkMode: "none", runtimeCpuLimit: "1", runtimeMemoryLimit: "1g", runtimePidsLimit: 64,
      allowRuntimeHostNetwork: false,
    },
    { id: "p1", userId: "u1", rootDir: "/tmp/os-plugin-plan/p1", workspaceDir: "/tmp/os-plugin-plan/p1/workspace", runtimeDir: "/tmp/os-plugin-plan/p1/runtime" },
    4096,
    { pluginConfig: { revision: 9, enabled: true, settings: { timeoutMs: 4000 } } },
  );
  assert.deepEqual(
    plan.args.filter((/** @type {any} */ arg) => typeof arg === "string" && arg.startsWith("EVIMED_CITE_")).sort(),
    ["EVIMED_CITE_CONFIG_REVISION=9", "EVIMED_CITE_ENABLED=1", "EVIMED_CITE_TIMEOUT_MS=4000"],
    "the saved configuration must reach the container's environment",
  );
});

test("a subagent session is read at the address the kernel's own catalogue gives it, for every caller", async () => {
  // The address used to be resolved inside the transcript collector only. The
  // delivery gate reads the same child sessions through `sessionMessages`, kept
  // asking at the bare id, had the refusal swallowed, and so never saw a source
  // file a child had preserved — every clinical-evidence run that delegated its
  // full-text retrieval was refused for it. Resolving here is what makes the
  // two readers the same reader.
  const manager = new RuntimeManager({});
  manager.runtimes.set(`${project.userId}:${project.id}`, { modelGatewayTokenJti: "gen-1" });
  /** @type {{method: string, args: any}[]} */ const calls = [];
  // The child session's head as `session/list` publishes it; moved below, as the kernel appending to the session would.
  let childHead = 3;
  manager.callKernel = async (/** @type {any} */ _r, /** @type {any} */ _p, /** @type {string} */ method, /** @type {any} */ args) => {
    calls.push({ method, args });
    if (method === "session/projections") {
      // The parent's `subagentCatalog` projection as 0.1.7 publishes it:
      // rows keyed on `id`. A child whose descriptor the catalogue could not
      // read carries mode `unknown`, which the kernel resolves on read.
      assert.deepEqual(args, { request: { sessionId: "root-1" } });
      return { asOfSeq: 7, values: { subagentCatalog: [
        { id: "child-1", createdAt: 1790564989642, mode: "one-shot", label: "子任务" },
      ] } };
    }
    if (method === "session/list") return { items: [{ sessionId: "child-1", projections: { asOfSeq: childHead } }, { sessionId: "root-1", projections: { asOfSeq: 3 } }] };
    if (method === "session/page") {
      if (args.request.address.kind === "session" && args.request.address.sessionId === "child-1") {
        throw Object.assign(new Error("subagent Sessions require their durable parent address"), { code: "runtime_session_error" });
      }
      return { entries: [], hasMore: false };
    }
    throw new Error(`unexpected kernel method ${method}`);
  };

  await manager.sessionTranscript(project, "child-1", { wake: false, parentSessionId: "root-1" });
  const page = calls.find((call) => call.method === "session/page");
  assert.deepEqual(page?.args.request.address, {
    kind: "subagent", parentSessionId: "root-1", childSessionId: "child-1", mode: "one-shot",
  });

  // `sessionMessages` is the gate's reader; it must reach the same address. The session's head moved since the read above, so this
  // read goes to the kernel: an unchanged head is served from the whole read kept for it (`transcriptReads`, E8-26), checked next.
  calls.length = 0;
  childHead = 4;
  await manager.sessionMessages(project, "child-1", { wake: false, parentSessionId: "root-1" });
  assert.equal(calls.find((call) => call.method === "session/page")?.args.request.address.kind, "subagent");
  // With the head unchanged no page is read, and what serves the gate's reader is the read kept under the subagent address: no read
  // of the child at its bare id was ever kept.
  calls.length = 0;
  const unchanged = manager.transcriptReadStats.unchanged;
  await manager.sessionMessages(project, "child-1", { wake: false, parentSessionId: "root-1" });
  assert.equal(calls.some((call) => call.method === "session/page"), false);
  assert.equal(manager.transcriptReadStats.unchanged, unchanged + 1);
  const kept = [...manager.transcriptReads.keys()].map((key) => JSON.parse(key)).filter((key) => key[2] === "child-1");
  assert.deepEqual(kept.map((key) => key[3]?.kind ?? null), ["subagent"]);

  // A root has no parent and is read at its own id; a child the catalogue does
  // not name gives no address, so that read goes out at the bare id rather than a guessed mode.
  calls.length = 0;
  await manager.sessionTranscript(project, "root-1", { wake: false });
  assert.equal(calls.find((call) => call.method === "session/page")?.args.request.address.kind, "session");
  assert.equal(await manager.subagentAddressFor(project, "root-1", "child-broken"), null);
});

test("a kernel file whose URL names its content is kept a year with its validators, and the document still is not", async (t) => {
  // Every session opened downloaded the whole kernel application again: the
  // proxy answered `private, no-store` for everything and dropped the ETag,
  // including files whose names are their content hashes (2026-09-18 plan,
  // session open).
  const f = await uiSurfaceFixture(t);
  const upstream = createServer((req, res) => {
    if (req.url.startsWith("/plugins/")) {
      // The kernel's own declaration for revisioned bundles.
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=31536000, immutable", etag: '"plugin"' });
      res.end("window.plugin = true;");
      return;
    }
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html", etag: '"doc"' });
      res.end('<!doctype html><html><head><script type="module" crossorigin src="./assets/index-Df-65__b.js"></script></head><body></body></html>');
      return;
    }
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=3600", etag: '"asset"', "last-modified": "Wed, 16 Sep 2026 00:00:00 GMT" });
    res.end("window.asset = true;");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    f.app.runtimeManager.start = async () => ({ url: `http://127.0.0.1:${upstream.address().port}`, cookie: "native=internal", close: async () => {} });
    const hashed = await fetch(`${f.uiBase}/assets/index-Df-65__b.js`, { headers: { cookie: f.cookie } });
    assert.equal(hashed.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(hashed.headers.get("etag"), '"asset"', "validators stay, so a revalidation can answer 304");
    assert.equal(hashed.headers.get("last-modified"), "Wed, 16 Sep 2026 00:00:00 GMT");
    const plugin = await fetch(`${f.uiBase}/plugins/??@evimed/dsh-socket/client.js&rev=0123456789ab`, { headers: { cookie: f.cookie } });
    assert.equal(plugin.headers.get("cache-control"), "private, max-age=31536000, immutable", "the kernel's own immutable answer is kept, privately");
    const unhashed = await fetch(`${f.uiBase}/assets/index.js`, { headers: { cookie: f.cookie } });
    assert.equal(unhashed.headers.get("cache-control"), "private, no-store");
    assert.equal(unhashed.headers.get("etag"), null);
    const documentResponse = await fetch(`${f.uiBase}/`, { headers: { cookie: f.cookie } });
    assert.equal(documentResponse.headers.get("cache-control"), "private, no-store", "the document binds a frame and is never kept");
    const html = await documentResponse.text();
    assert.ok(html.includes('src="/__evimed/k/assets/index-Df-65__b.js"'), `the document names the shared asset path: ${html}`);
  } finally {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("the project's stable asset path serves build files to its owner, with no frame, and nothing else", async (t) => {
  const f = await uiSurfaceFixture(t);
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { "content-type": "text/javascript", etag: '"a"' });
    res.end("window.stable = true;");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    f.app.runtimeManager.start = async () => ({ url: `http://127.0.0.1:${upstream.address().port}`, cookie: "native=internal", close: async () => {} });
    const origin = new URL(f.uiBase).origin;
    // The login alone, as a browser sends it here: the frame cookie's path is
    // the frame's own and does not cover this one.
    const asset = await fetch(`${origin}/__evimed/a/default/assets/vendor-CCJJTK99.js`, { headers: { cookie: f.loginCookie } });
    assert.equal(asset.status, 200);
    assert.equal(await asset.text(), "window.stable = true;");
    assert.equal(asset.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.deepEqual(seen, ["/assets/vendor-CCJJTK99.js"], "the kernel is asked for the file itself");
    for (const [label, route, init] of [
      ["another project", "/__evimed/a/not-mine/assets/x-12345678.js", {}],
      ["a path outside assets", "/__evimed/a/default/api/session/list", {}],
      ["a traversal", "/__evimed/a/default/assets/../index.html", {}],
      ["a write", "/__evimed/a/default/assets/x-12345678.js", { method: "POST" }],
    ]) {
      const response = await fetch(`${origin}${route}`, { ...init, headers: { cookie: f.loginCookie, Origin: "https://science.example:8443" } });
      assert.equal(response.status, 404, label);
    }
    assert.equal(seen.length, 1, "no refused request reached the kernel");
    const anonymous = await fetch(`${origin}/__evimed/a/default/assets/vendor-CCJJTK99.js`);
    assert.equal(anonymous.status, 401);
  } finally {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("every project's frames load the kernel application from one shared address, fetched once", async (t) => {
  // 2026-09-19: opening a conversation downloaded 4.5 MB, uncompressed, every
  // time — a 3.1 MB plugin bundle under the frame's own path — and a project
  // switch downloaded it again under the next project's. One address for every
  // frame, answered from memory after the first fetch and gzipped, is what
  // lets the browser keep a single copy.
  const f = await uiSurfaceFixture(t);
  const script = `window.app = "${"x".repeat(4096)}";`;
  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(req.url.startsWith("/plugins/") ? "window.plugins = true;" : script);
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const manager = f.app.runtimeManager;
  const user = await f.app.store.devUser();
  const key = `${user.id}:default`;
  try {
    manager.runtimes.set(key, { url: `http://127.0.0.1:${upstream.address().port}`, cookie: "native=internal", project: { id: "default", userId: user.id }, close: async () => {} });
    const origin = new URL(f.uiBase).origin;
    const headers = { cookie: f.loginCookie, "accept-encoding": "gzip" };
    const first = await fetch(`${origin}/__evimed/k/assets/index-Df-65__b.js`, { headers });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("content-encoding"), "gzip", "text crosses the network compressed");
    assert.equal(first.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(await first.text(), script);
    const again = await fetch(`${origin}/__evimed/k/assets/index-Df-65__b.js`, { headers: { cookie: f.loginCookie, "accept-encoding": "identity" } });
    assert.equal(again.headers.get("content-encoding"), null, "a browser that does not accept gzip gets the bytes as they are");
    assert.equal(await again.text(), script);
    const combo = "/plugins/??@deepseek-ai/dsh-client-ui-chat/client.js,@evimed/dsh-socket/client.js&rev=0123456789ab";
    const plugin = await fetch(`${origin}/__evimed/k${combo}`, { headers });
    assert.equal(plugin.status, 200);
    assert.equal(plugin.headers.get("cache-control"), "private, max-age=31536000, immutable");
    // Hashed grammar chunks (`/assets/langs/`) and fonts (`/assets/fonts/`) are shared immutable assets too.
    const langChunk = await fetch(`${origin}/__evimed/k/assets/langs/markdown-Cvjx9yec.js`, { headers });
    assert.equal(langChunk.status, 200);
    assert.equal(langChunk.headers.get("cache-control"), "private, max-age=31536000, immutable");
    const fontAsset = await fetch(`${origin}/__evimed/k/assets/fonts/KaTeX_Main-Regular-B22Nviop.woff2`, { headers });
    assert.equal(fontAsset.status, 200);
    assert.equal(fontAsset.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.deepEqual(seen, ["/assets/index-Df-65__b.js", combo, "/assets/langs/markdown-Cvjx9yec.js", "/assets/fonts/KaTeX_Main-Regular-B22Nviop.woff2"], "each file reached the kernel once; the second read came from memory");

    const unhashed = await fetch(`${origin}/__evimed/k/assets/logo.svg`, { headers });
    assert.equal(unhashed.headers.get("cache-control"), "private, no-store", "a file whose name is not its content is neither kept nor cached");
    await fetch(`${origin}/__evimed/k/assets/logo.svg`, { headers });
    assert.equal(seen.filter((url) => url === "/assets/logo.svg").length, 2);

    for (const [label, route, init] of [
      ["a method", "/__evimed/k/api/session/list", {}],
      ["a traversal", "/__evimed/k/assets/../index.html", {}],
      ["a nested traversal", "/__evimed/k/assets/langs/../../index.html", {}],
      ["an encoded nested traversal", "/__evimed/k/assets/langs/..%2Findex.html", {}],
      ["an unknown asset subdirectory", "/__evimed/k/assets/other/markdown-Cvjx9yec.js", {}],
      ["a plugin without a revision", "/__evimed/k/plugins/??@evimed/dsh-socket/client.js", {}],
      ["the document", "/__evimed/k/", {}],
      ["a write", "/__evimed/k/assets/index-Df-65__b.js", { method: "POST" }],
    ]) {
      const response = await fetch(`${origin}${route}`, { ...init, headers: { cookie: f.loginCookie, Origin: "https://science.example:8443" } });
      assert.equal(response.status, 404, label);
    }
    const anonymous = await fetch(`${origin}/__evimed/k/assets/index-Df-65__b.js`);
    assert.equal(anonymous.status, 401);

    // A miss with no runtime of this account running has nowhere to come from.
    manager.runtimes.delete(key);
    const orphan = await fetch(`${origin}/__evimed/k/assets/vendor-CCJJTK99.js`, { headers });
    assert.equal(orphan.status, 503);
    const kept = await fetch(`${origin}/__evimed/k/assets/index-Df-65__b.js`, { headers });
    assert.equal(kept.status, 200, "what is already in memory needs no runtime");
    assert.equal(seen.length, 6, "no refused request reached the kernel");
  } finally {
    manager.runtimes.delete(key);
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("a plugin bundle comes from whichever of the account's runtimes composed it", async (t) => {
  // 2026-09-21: an evaluation cell's runtime, used every few seconds, was the
  // account's most recently used one, and it had not composed the bundle the
  // conversation's frame asked for: a 404, and every conversation of the
  // account stopped at 「对话界面 60 秒内没有载入完成」.
  const f = await uiSurfaceFixture(t);
  const combo = "/plugins/??@deepseek-ai/dsh-client-ui-chat/client.js,@evimed/dsh-socket/client.js&rev=0123456789ab";
  const other = "/plugins/??@deepseek-ai/dsh-client-ui-chat/client.js,@evimed/dsh-socket/client.js&rev=ba9876543210";
  /** @param {string} name @param {string} serves */
  const kernel = async (name, serves) => {
    const seen = [];
    const server = createServer((req, res) => {
      seen.push(req.url);
      if (req.url !== serves) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(`window.from = "${name}";`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { seen, server, url: `http://127.0.0.1:${server.address().port}` };
  };
  const conversation = await kernel("conversation", combo);
  const evaluation = await kernel("evaluation", other);
  const manager = f.app.runtimeManager;
  const user = await f.app.store.devUser();
  const conversationKey = `${user.id}:default`;
  const evaluationKey = `${user.id}:methodeval-0123456789abcdef01234567`;
  try {
    manager.runtimes.set(conversationKey, { url: conversation.url, cookie: "native=internal", project: { id: "default", userId: user.id }, close: async () => {} });
    manager.runtimes.set(evaluationKey, { url: evaluation.url, cookie: "native=internal", project: { id: "methodeval-0123456789abcdef01234567", userId: user.id }, close: async () => {} });
    manager.runtimeActivity.set(conversationKey, { lastUseAt: 1_000 });
    manager.runtimeActivity.set(evaluationKey, { lastUseAt: 9_000 });
    const origin = new URL(f.uiBase).origin;
    const headers = { cookie: f.loginCookie, "accept-encoding": "identity" };

    const mine = await fetch(`${origin}/__evimed/k${combo}`, { headers });
    assert.equal(mine.status, 200);
    assert.equal(await mine.text(), 'window.from = "conversation";');
    assert.deepEqual(evaluation.seen, [], "a conversation's runtime is asked before background work's, however recently that was used");

    // The bundle only background work composed is still found, after the
    // conversation's runtime said it has no such file.
    const theirs = await fetch(`${origin}/__evimed/k${other}`, { headers });
    assert.equal(theirs.status, 200);
    assert.equal(await theirs.text(), 'window.from = "evaluation";');
    assert.deepEqual(conversation.seen, [combo, other]);

    const nobody = "/plugins/??@evimed/dsh-socket/client.js&rev=ffffffffffff";
    const missing = await fetch(`${origin}/__evimed/k${nobody}`, { headers });
    assert.equal(missing.status, 404, "a file no runtime composed is a 404, not a hang");
    const again = await fetch(`${origin}/__evimed/k${nobody}`, { headers });
    assert.equal(again.status, 404);
    assert.equal(conversation.seen.filter((url) => url === nobody).length, 2, "a 404 is never kept");
  } finally {
    manager.runtimes.delete(conversationKey);
    manager.runtimes.delete(evaluationKey);
    manager.runtimeActivity.delete(conversationKey);
    manager.runtimeActivity.delete(evaluationKey);
    for (const { server } of [conversation, evaluation]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test("only a file whose URL names its content counts as immutable", async () => {
  const { isImmutableRuntimeUiAsset } = await import("../src/runtimeManager.mjs");
  for (const suffix of ["/assets/index-Df-65__b.js", "/assets/vendor-BNsW4eBh.css", "/assets/inter-latin-400-3a4b5c6d.woff2", "/assets/langs/markdown-Cvjx9yec.js", "/assets/fonts/KaTeX_Main-Regular-B22Nviop.woff2", "/plugins/??@evimed/dsh-socket/client.js&rev=0123456789ab"]) {
    assert.equal(isImmutableRuntimeUiAsset(suffix), true, suffix);
  }
  for (const suffix of ["/", "/index.html", "/assets/index.js", "/assets/a.js", "/assets/langs/markdown.js", "/assets/other/markdown-Cvjx9yec.js", "/plugins/??app&rev=abc", "/plugins/??@deepseek-ai/client,@evimed/socket&rev=a%2Fb&x=1", "/api/session/list", "/__evimed_bootstrap.js"]) {
    assert.equal(isImmutableRuntimeUiAsset(suffix), false, suffix);
  }
});

test("the runtime bootstrap writes the tools this runtime does not offer, for the kernel's capability catalogue", async () => {
  // The guidance row reads this file (EVIMED_DISABLED_TOOLS_FILE) to leave out a
  // capability whose module tools are off; the launch argv cannot carry the list
  // itself because the controller that builds it lacks the settings behind it.
  const tmp = await mkdtemp(path.join(os.tmpdir(), "os-dsh-disabled-tools-"));
  try {
    const projectRoot = path.join(tmp, "project");
    await mkdir(path.join(projectRoot, "workspace"), { recursive: true });
    const dshHomeDir = path.join(projectRoot, "runtime", "dsh-home");
    await syncRuntimeDshProfile(
      {
        deepseekProviderEnabled: true,
        deepseekModel: "deepseek-v4-pro",
        modelGatewayInternalUrl: "http://127.0.0.1:8787/internal/model/v1",
        modelGatewaySigningSecret: "model-gateway-signing-secret-with-at-least-32-bytes",
        evimedWorkloadSigningSecret: "evimed-workload-signing-secret-with-32-bytes",
        evimedWorkloadTokenTtlSeconds: 300,
        runtimeSandboxEnforcement: "full",
        production: false,
        geoEnabled: false,
      },
      { id: "paper1", userId: "alice", rootDir: projectRoot, workspaceDir: path.join(projectRoot, "workspace") },
      { sandboxMode: "docker", dshHomeDir, proxyWorkspaceDir: "/workspace" },
    );
    const written = (await readFile(path.join(dshHomeDir, "disabled-tools"), "utf8")).trim().split(",");
    for (const tool of ["geo_read", "geo_write", "social_posts_search"]) assert.ok(written.includes(tool), `${tool} is off without the module: ${written}`);
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function stopFixture(t, config = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "bounded-stop-"));
  const owned = { ...project, rootDir: root, baseDir: root, workspaceDir: path.join(root, "workspace"), runtimeDir: path.join(root, "runtime"), metaDir: path.join(root, ".openscience") };
  await Promise.all([owned.workspaceDir, owned.runtimeDir, owned.metaDir].map(directory => mkdir(directory)));
  const manager = new RuntimeManager({ runtimeMode: "kernel", runtimeSandboxMode: "docker", ...config });
  manager.enforceProjectQuota = async () => {};
  manager.makeRoomFor = async () => {};
  const runtime = { ...fakeRuntime(owned.id, owned.workspaceDir), project: owned, modelGatewayTokenJti: "old-generation", modelGatewayScope: { runId: "episode-one" } };
  manager.runtimes.set(manager.key(owned), runtime);
  t.after(async () => { await manager.closeAll(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { manager, owned, runtime };
}

test("bounded cleanup checks its captured generation again after the transcript hook", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  let closed = 0;
  runtime.close = async () => { closed += 1; };
  const newer = { ...runtime, modelGatewayTokenJti: "new-generation", close: async () => {} };
  assert.equal(await manager.endBoundedRuntime(owned, "episode-one", "wrong-generation"), false);
  manager.notifyRuntimeStopping = async () => { manager.runtimes.set(manager.key(owned), newer); };
  assert.equal(await manager.endBoundedRuntime(owned, "episode-one", "old-generation"), false);
  assert.equal(manager.runtimes.get(manager.key(owned)), newer);
  assert.equal(closed, 0);
});

test("a replacement cannot start while the previous runtime's close is still in flight", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  let closing, release, starts = 0;
  const entered = new Promise(resolve => { closing = resolve; });
  runtime.close = async () => { closing(); await new Promise(resolve => { release = resolve; }); };
  manager.startKernel = async () => { starts += 1; return { ...fakeRuntime(owned.id, owned.workspaceDir), project: owned, modelGatewayTokenJti: "new-generation" }; };
  const stopped = manager.endBoundedRuntime(owned, "episode-one", "old-generation");
  await entered;
  const starting = manager.start(owned);
  try {
    await sleep(10);
    assert.equal(starts, 0);
    assert.throws(() => manager.assertInteractiveRuntimeAvailable(owned), { code: "runtime_busy" });
    await assert.rejects(manager.reserveBoundedRuntimeSession(owned, { runId: "another-episode", dailyLimit: 1, weeklyLimit: 1, runLimit: 1 }), { code: "runtime_busy" });
  } finally { release(); }
  await stopped; await starting;
  assert.equal(starts, 1);
  assert.equal(manager.runtimeGeneration(owned), "new-generation");
});

test("concurrent explicit and idle stops close one captured runtime only once", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  let closed = 0;
  manager.notifyRuntimeStopping = async () => { await sleep(10); };
  runtime.close = async () => { closed += 1; };
  await Promise.all([manager.stop(owned), manager.stopIdleRuntime(owned)]);
  assert.equal(closed, 1);
});

test("a failed provider close refuses the start with a pace to ask again at, and the start that follows heals it without an operator", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  let fails = true, closes = 0, starts = 0;
  runtime.close = async () => { closes += 1; if (fails) throw new Error("Unconfirmed close"); };
  manager.startKernel = async () => { starts += 1; return fakeRuntime(owned.id, owned.workspaceDir); };
  await assert.rejects(manager.endBoundedRuntime(owned, "episode-one", "old-generation"), /Unconfirmed close/);
  // Asked at once, the close is not run again: it has only just failed, and a shell asking every few
  // seconds must not each run a container removal. It is told when to ask.
  await assert.rejects(manager.start(owned), error => error.code === "runtime_cleanup_required" && error.status === 503 && error.retryAfterSeconds === 5);
  assert.equal(starts, 0);
  assert.equal(closes, 1);
  // The container was removed meanwhile; the next start settles the close itself and proceeds.
  fails = false;
  manager.failedRuntimeStops.get(manager.key(owned)).lastAttemptAt -= 10_000;
  await manager.start(owned);
  assert.equal(starts, 1);
  assert.equal(closes, 2);
  assert.equal(manager.failedRuntimeStops.has(manager.key(owned)), false);
  assert.deepEqual(manager.cleanupRetryStats, { recovered: 1, failed: 0, confirmedGone: 0 });
});

test("a close that still fails on the start's retry keeps the refusal, counts the attempt and keeps when it first failed", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  runtime.close = async () => { throw Object.assign(new Error("Runtime controller could not clean up\nthe runtime container."), { code: "runtime_cleanup_failed" }); };
  manager.startKernel = async () => fakeRuntime(owned.id, owned.workspaceDir);
  await assert.rejects(manager.stop(owned), { code: "runtime_cleanup_failed" });
  const key = manager.key(owned);
  const first = manager.failedRuntimeStops.get(key);
  assert.equal(first.attempts, 1);
  assert.equal(first.cause, "runtime_cleanup_failed");
  first.lastAttemptAt -= 10_000;
  first.failedAt -= 60_000;
  await assert.rejects(manager.start(owned), { code: "runtime_cleanup_required" });
  const second = manager.failedRuntimeStops.get(key);
  assert.equal(second.attempts, 2);
  assert.equal(second.failedAt, first.failedAt, "the age of the hold is from the first failure");
  assert.ok(second.nextAt > first.nextAt - 1, "the pause grows");
  assert.deepEqual(manager.cleanupRetryStats, { recovered: 0, failed: 1, confirmedGone: 0 });
  const events = (await readFile(path.join(owned.metaDir, "runtime.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.event.startsWith("cleanup_")).map(event => [event.event, event.attempt, event.cause]),
    [["cleanup_failed", 1, "runtime_cleanup_failed"], ["cleanup_retry", 2, "runtime_cleanup_failed"]]);
});

test("the pause before a retry doubles from the configured first step up to its ceiling", async t => {
  const { manager } = await stopFixture(t, { runtimeCleanupRetryMs: 15_000, runtimeCleanupRetryMaxMs: 300_000 });
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map(attempts => manager.cleanupRetryDelayMs(attempts)),
    [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  const defaults = (await stopFixture(t)).manager;
  assert.equal(defaults.cleanupRetryDelayMs(1), 15_000);
  assert.equal(defaults.cleanupRetryDelayMs(99), 300_000);
});

test("the timer's pass retries a due close with no one asking, and the slot, the status and the gauge come back", async t => {
  // No idle timeout is configured: the sweep returns early, and this pass must not.
  const { manager, owned, runtime } = await stopFixture(t, { runtimeIdleTimeoutMs: 0 });
  const key = manager.key(owned);
  let failures = 2, closes = 0;
  runtime.close = async () => { closes += 1; if (failures-- > 0) throw new Error("Unconfirmed close"); };
  await assert.rejects(manager.stop(owned), /Unconfirmed close/);
  assert.equal(manager.runtimeCount(), 1, "the unconfirmed runtime still holds a slot");
  assert.equal((await manager.status(owned)).cleanupPending, true);
  assert.deepEqual(
    { pending: manager.cleanupSnapshot().pending, retries: manager.cleanupSnapshot().retries },
    { pending: 1, retries: { recovered: 0, failed: 0, confirmedGone: 0 } },
  );

  assert.equal(await manager.sweepIdleRuntimes(), 0);
  assert.equal(await manager.reconcileFailedStops(), 0, "not due yet");
  assert.equal(closes, 1);

  manager.failedRuntimeStops.get(key).nextAt = 0;
  assert.equal(await manager.reconcileFailedStops(), 0, "due, and the close fails again");
  assert.equal(closes, 2);
  const again = manager.failedRuntimeStops.get(key);
  assert.equal(again.attempts, 2);
  assert.ok(again.nextAt > Date.now(), "and the next retry is later");

  again.nextAt = 0;
  assert.equal(await manager.reconcileFailedStops(), 1);
  assert.equal(closes, 3);
  assert.equal(manager.failedRuntimeStops.has(key), false);
  assert.equal(manager.runtimeCount(), 0, "the slot is free");
  assert.equal((await manager.status(owned)).cleanupPending, false);
  assert.deepEqual(manager.cleanupSnapshot(), { pending: 0, oldestAgeSeconds: 0, retries: { recovered: 1, failed: 1, confirmedGone: 0 } });
  // What a completed stop leaves is left: the project is recorded stopped, not still running.
  const state = JSON.parse(await readFile(path.join(owned.metaDir, "runtime-state.json"), "utf8"));
  assert.equal(state.running, false);
  assert.equal(state.event, "stopped");
});

test("a runtime the provider can say is gone is cleared at once, without closing it again", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  const key = manager.key(owned);
  let closes = 0;
  runtime.close = async () => { closes += 1; throw new Error("Unconfirmed close"); };
  await assert.rejects(manager.stop(owned), /Unconfirmed close/);
  manager.provider.confirmGone = async (project) => project.id === owned.id;
  manager.failedRuntimeStops.get(key).nextAt = 0;
  assert.equal(await manager.reconcileFailedStops(), 1);
  assert.equal(closes, 1, "nothing left to close");
  assert.equal(manager.failedRuntimeStops.has(key), false);
  assert.deepEqual(manager.cleanupRetryStats, { recovered: 0, failed: 0, confirmedGone: 1 });
  const events = (await readFile(path.join(owned.metaDir, "runtime.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.find(event => event.event === "cleanup_recovered")?.reason, "confirmed_gone");
});

test("a provider that cannot be asked, or says it does not know, leaves the close to be retried", async t => {
  for (const confirm of [async () => { throw new Error("controller down"); }, async () => false, undefined]) {
    const { manager, owned, runtime } = await stopFixture(t);
    let closes = 0;
    runtime.close = async () => { closes += 1; throw new Error("Unconfirmed close"); };
    await assert.rejects(manager.stop(owned), /Unconfirmed close/);
    manager.provider.confirmGone = confirm;
    manager.failedRuntimeStops.get(manager.key(owned)).nextAt = 0;
    assert.equal(await manager.reconcileFailedStops(), 0);
    assert.equal(closes, 2, "the close was run again");
    assert.equal(manager.failedRuntimeStops.has(manager.key(owned)), true);
  }
});

test("the thirty requests of one conversation opening share one retry of the close", async t => {
  const { manager, owned, runtime } = await stopFixture(t, { runtimeCleanupRetryMs: 20 });
  let closes = 0, release;
  runtime.close = async () => {
    closes += 1;
    if (closes === 1) throw new Error("Unconfirmed close");
    await new Promise(resolve => { release = resolve; });
  };
  manager.startKernel = async () => fakeRuntime(owned.id, owned.workspaceDir);
  await assert.rejects(manager.stop(owned), /Unconfirmed close/);
  await sleep(40);
  const starts = Array.from({ length: 30 }, () => manager.start(owned).then(() => "started", error => error.code));
  await sleep(20);
  release();
  assert.deepEqual([...new Set(await Promise.all(starts))], ["started"]);
  assert.equal(closes, 2, "one retry for thirty starts");
});

test("a close that fails twice and then succeeds frees the project for the shell that keeps asking, with no operator, and the gauge returns to zero", async t => {
  const { manager, owned, runtime } = await stopFixture(t, { runtimeCleanupRetryMs: 20, runtimeCleanupRetryMaxMs: 80 });
  let closes = 0, starts = 0;
  runtime.close = async () => { closes += 1; if (closes <= 2) throw new Error("Unconfirmed close"); };
  manager.startKernel = async () => { starts += 1; return fakeRuntime(owned.id, owned.workspaceDir); };
  await assert.rejects(manager.stop(owned), /Unconfirmed close/);
  assert.equal(manager.cleanupSnapshot().pending, 1);
  const refusals = [];
  for (let ask = 0; ask < 40 && !starts; ask += 1) {
    await manager.start(owned).catch(error => refusals.push([error.code, error.retryAfterSeconds]));
    if (!starts) await sleep(25);
  }
  assert.equal(starts, 1, "the start the shell kept asking for went through");
  assert.equal(closes, 3);
  assert.ok(refusals.length >= 1 && refusals.every(([code, after]) => code === "runtime_cleanup_required" && after === 5), JSON.stringify(refusals));
  assert.deepEqual(manager.cleanupSnapshot(), { pending: 0, oldestAgeSeconds: 0, retries: { recovered: 1, failed: 1, confirmedGone: 0 } });
  assert.equal((await manager.status(owned)).cleanupPending, false);
});

test("a controller that reports the container missing confirms a Docker runtime gone; any other answer does not", async t => {
  const { manager, owned } = await stopFixture(t);
  assert.equal(await manager.provider.confirmGone(owned), false, "no controller to ask");
  for (const [answer, gone] of [[{ state: "missing" }, true], [{ state: "exited" }, false], [{ state: "running", running: true }, false], [new Error("down"), false]]) {
    manager.runtimeController = { runtimeStatus: async () => { if (answer instanceof Error) throw answer; return answer; } };
    assert.equal(await manager.provider.confirmGone(owned), gone, JSON.stringify(answer));
  }
});

test("a project whose close is unconfirmed still answers its interactive calls with the refusal and the pace to ask again at", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  runtime.close = async () => { throw new Error("Unconfirmed close"); };
  await assert.rejects(manager.stop(owned), /Unconfirmed close/);
  assert.throws(() => manager.assertInteractiveRuntimeAvailable(owned), error => error.code === "runtime_cleanup_required" && error.retryAfterSeconds === 5);
});

test("a stale token refresh failure never removes a replacement runtime", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  const monitor = { timer: null };
  runtime.workloadTokenFile = "test-token-file";
  manager.evimedWorkloadRefreshTimers.set(manager.key(owned), monitor);
  let rejectWrite, enteredWrite;
  const entered = new Promise(resolve => { enteredWrite = resolve; });
  manager.provider.writeWorkloadToken = async () => { enteredWrite(); await new Promise((_resolve, reject) => { rejectWrite = reject; }); };
  const refreshing = manager.refreshEviMedRuntimeToken(owned, monitor);
  await entered;
  const stopping = manager.endBoundedRuntime(owned, "episode-one", "old-generation");
  await sleep(1);
  assert.ok(manager.runtimeStops.has(manager.key(owned)), "replacement waits for the pending credential write");
  rejectWrite(new Error("Old renewal failed"));
  await stopping;
  const newer = { ...fakeRuntime(owned.id, owned.workspaceDir), modelGatewayTokenJti: "new-generation" };
  manager.runtimes.set(manager.key(owned), newer);
  await refreshing;
  assert.equal(manager.runtimes.get(manager.key(owned)), newer);
});

test("idle no-op and a wrong-generation stop never swallow an explicit stop", async t => {
  for (const first of ["idle", "wrong-generation"]) {
    const { manager, owned, runtime } = await stopFixture(t);
    let closed = 0;
    runtime.close = async () => { closed += 1; };
    manager.runtimeActivity.set(manager.key(owned), { activeProxies: 1 });
    await Promise.all([first === "idle" ? manager.stopIdleRuntime(owned) : manager.stop(owned, { expectedGeneration: "wrong" }), manager.stop(owned)]);
    assert.equal(closed, 1, first);
  }
});

test("an in-flight start finishing during admission cleanup is still stopped", async t => {
  const { manager, owned } = await stopFixture(t);
  manager.runtimes.clear();
  let resolveStart, resolveCleanup, enteredCleanup;
  const cleanupEntered = new Promise(resolve => { enteredCleanup = resolve; });
  const pending = new Promise(resolve => { resolveStart = resolve; });
  manager.starts.set(manager.key(owned), pending);
  manager.pluginService = { clearPromptAdmissions: async () => { enteredCleanup(); await new Promise(resolve => { resolveCleanup = resolve; }); } };
  const stopped = manager.stop(owned);
  await cleanupEntered;
  let closed = 0;
  const runtime = { ...fakeRuntime(owned.id, owned.workspaceDir), close: async () => { closed += 1; } };
  manager.runtimes.set(manager.key(owned), runtime);
  resolveStart(runtime); manager.starts.delete(manager.key(owned));
  await sleep(1);
  manager.pluginService = null;
  resolveCleanup(); await stopped;
  for (let count = 0; count < 30 && closed === 0; count += 1) await sleep(1);
  assert.equal(closed, 1);
  assert.equal(manager.runtimes.size, 0);
});


test("failed cleanup callbacks do not recursively wait for their own bounded stop", async t => {
  const { manager, owned, runtime } = await stopFixture(t);
  let calls = 0;
  manager.onRuntimeStop = async () => { calls += 1; assert.equal(await manager.endBoundedRuntime(owned, "episode-one"), false); };
  runtime.close = async () => { throw new Error("Unconfirmed provider close"); };
  await assert.rejects(manager.endBoundedRuntime(owned, "episode-one", "old-generation"), /Unconfirmed/);
  assert.equal(calls, 1);
  assert.equal(await manager.endBoundedRuntime(owned, "episode-one", null), false, "unknown explicit generations cannot reclaim");
  runtime.close = async () => {};
  await manager.endBoundedRuntime(owned, "episode-one", "old-generation");
  assert.equal(calls, 1, "terminal callback stays single-shot during cleanup retry");
});

test("concurrent prompts in one workspace write separate session context and identity-bound indexes", async (t) => {
  const { rootDir, project, manager } = await dshDispatchFixture();
  t.after(async () => { await manager.closeAll(); await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await manager.start(project);
  await Promise.all([
    manager.dispatchPrompt(project,'session_scope_a',{text:'task A',system:'CONTEXT_A',memoryContext:'MEMORY_A',runId:'run_scope_a'}),
    manager.dispatchPrompt(project,'session_scope_b',{text:'task B',system:'CONTEXT_B',memoryContext:'MEMORY_B',runId:'run_scope_b'}),
  ]);
  for (const suffix of ['a','b']) {
    const scoped=path.join(project.workspaceDir,'.evimed-brief','sessions',`session_scope_${suffix}`);
    const index=JSON.parse(await readFile(path.join(scoped,'index.json'),'utf8'));
    assert.equal(index.sessionId,`session_scope_${suffix}`);
    assert.equal(index.runId,`run_scope_${suffix}`);
    assert.equal(await readFile(path.join(scoped,'context.md'),'utf8'),`CONTEXT_${suffix.toUpperCase()}`);
    assert.equal(await readFile(path.join(scoped,'memory.md'),'utf8'),`MEMORY_${suffix.toUpperCase()}`);
  }
  await assert.rejects(readFile(path.join(project.workspaceDir,'.evimed-brief','index.json'),'utf8'),{code:'ENOENT'});
});

test("maintenance fences every cold start entry while warm reads remain available", async () => {
  let admitted = false, admissions = 0, starts = 0;
  const manager = new RuntimeManager({ runtimeMode: "kernel" }, {
    runtimeCreationMutation: async operation => {
      admissions += 1;
      if (!admitted) throw Object.assign(new Error("Draining"), { status: 503, code: "maintenance_active" });
      return operation();
    },
  });
  manager.startKernel = async () => { starts += 1; return fakeRuntime(project.id); };
  for (const begin of [() => manager.start(project), () => manager.startAdmitted(project)]) {
    await assert.rejects(begin(), { code: "maintenance_active" });
    assert.equal(manager.starts.size, 0);
  }
  assert.equal(starts, 0);
  admitted = true;
  const warm = await manager.start(project);
  admitted = false;
  assert.equal(await manager.start(project), warm);
  assert.equal(admissions, 3, "warm reads require no creation admission");
  assert.equal(starts, 1);
});

test("maintenance refusal preserves a warm runtime when the workspace changes", async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" }, {
    runtimeCreationMutation: async () => { throw Object.assign(new Error("Draining"), { code: "maintenance_active" }); },
  });
  const warm = fakeRuntime(project.id);
  manager.runtimes.set(manager.key(project), warm);
  let stopped = 0;
  manager.stop = async () => { stopped += 1; manager.runtimes.delete(manager.key(project)); };
  await assert.rejects(manager.startAdmitted({ ...project, workspaceDir: project.workspaceDir + "/changed" }), { code: "maintenance_active" });
  assert.equal(stopped, 0);
  assert.equal(manager.runtimes.get(manager.key(project)), warm);
  assert.equal((await manager.status(project)).running, true, "the still-running workspace remains available after refusal");
});

test("cold callers enroll before the first policy read and merge startup options", async () => {
  let releasePolicy;
  const policyGate = new Promise(resolve => { releasePolicy = resolve; });
  let policies = 0, admissions = 0, boots = 0;
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  manager.contextPolicyFor = async p => {
    policies += 1;
    await policyGate;
    return { kind: "owned", ownerId: p.userId, controlProjectId: p.id };
  };
  manager.pluginService = { withAdmission: async (_p, operation) => { admissions += 1; return operation(); } };
  manager.makeRoomFor = async (_p, options) => assert.deepEqual(options, { opening: true, speculative: false, dispatch: true });
  const runtime = { ...fakeRuntime(project.id), workspaceDir: project.workspaceDir };
  manager.startKernel = async () => { boots += 1; return runtime; };
  const first = manager.start(project, { speculative: true });
  const joined = manager.start(project, { opening: true, dispatch: true });
  assert.equal(manager.coldStartAttempts.size, 1, "cold enrollment precedes the first asynchronous policy result");
  releasePolicy();
  assert.deepEqual(await Promise.all([first, joined]), [runtime, runtime]);
  assert.equal(boots, 1); assert.equal(admissions, 1);
  assert.ok(policies >= 4, "each caller has its own authority checks");
  assert.equal(manager.starts.size, 0);
});

test("cold waiters retain current authorization and refuse an incompatible workspace, scope or held transaction", async () => {
  let finish, entered, revoked = false, held = false;
  const gate = new Promise(resolve => { finish = resolve; });
  const began = new Promise(resolve => { entered = resolve; });
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  manager.contextTransactionHeld = () => held;
  manager.contextPolicyFor = async p => {
    if (p.waiter && revoked) throw Object.assign(new Error("revoked"), { code: "memory_scope_denied" });
    return { kind: "owned", ownerId: p.userId, controlProjectId: p.id };
  };
  const runtime = { ...fakeRuntime(project.id), workspaceDir: project.workspaceDir };
  manager.startKernel = async () => { entered(); await gate; return runtime; };
  const leader = manager.start(project);
  await began;
  const waiter = manager.start({ ...project, waiter: true });
  // Observe the waiter immediately, even if a later assertion fails.
  const rejected = assert.rejects(waiter, { code: "memory_scope_denied" });
  try {
    await assert.rejects(manager.start({ ...project, workspaceDir: project.workspaceDir + "-other" }), { code: "runtime_busy" });
    await assert.rejects(manager.start(project, { boundedScope: { runId: "another" } }), { code: "runtime_busy" });
    await assert.rejects(manager.startAdmitted(project, { replaceRuntime: async () => assert.fail("unrelated replacement must not run") }), { code: "runtime_busy" });
    held = true;
    await assert.rejects(manager.start(project), { code: "runtime_busy" });
    held = false;
    revoked = true;
  } finally { held = false; finish(); }
  assert.equal(await leader, runtime);
  await rejected;
  assert.equal(manager.starts.size, 0); assert.equal(manager.coldStartAttempts.size, 0);
});

for (const changed of ["policy", "runtime"]) test(`cold waiters refuse a ${changed} change during final authorization`, async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  let reads = 0;
  manager.contextPolicyFor = async p => {
    reads += 1;
    if (manager.runtimes.has(manager.key(p))) {
      if (changed === "runtime") manager.runtimes.set(manager.key(p), { workspaceDir: p.workspaceDir });
      else return { kind: "owned", ownerId: "changed-owner", controlProjectId: p.id };
    }
    return { kind: "owned", ownerId: p.userId, controlProjectId: p.id };
  };
  manager.startKernel = async () => ({ ...fakeRuntime(project.id), workspaceDir: project.workspaceDir });
  await assert.rejects(manager.start(project), { code: "runtime_context_unverified" });
  assert.ok(reads > 2);
  assert.equal(manager.starts.size, 0); assert.equal(manager.coldStartAttempts.size, 0);
});

for (const shutdown of ["stop", "closeAll"]) test(`${shutdown} observes a cold attempt still waiting for its first policy`, async t => {
  let releasePolicy, closed = false, shutdownSettled = false;
  const gate = new Promise(resolve => { releasePolicy = resolve; });
  const { manager, owned: project } = await stopFixture(t);
  manager.runtimes.clear();
  manager.contextPolicyFor = async p => { await gate; return { kind: "owned", ownerId: p.userId, controlProjectId: p.id }; };
  manager.startKernel = async () => ({ ...fakeRuntime(project.id, project.workspaceDir), workspaceDir: project.workspaceDir, close: async () => { closed = true; } });
  const started = manager.start(project);
  const outcome = Promise.allSettled([started]);
  const shutting = (shutdown === "stop" ? manager.stop(project) : manager.closeAll()).then(() => { shutdownSettled = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(shutdownSettled, false, "shutdown waits for an enrolled start before closing its runtime");
  } finally { releasePolicy(); await outcome; await shutting; }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, true);
  assert.equal(manager.runtimes.size, 0); assert.equal(manager.starts.size, 0); assert.equal(manager.coldStartAttempts.size, 0);
});

test("stop waits for its cold runtime's provider close before reporting completion", async t => {
  const { manager, owned: project } = await stopFixture(t);
  manager.runtimes.clear();
  let releasePolicy, releaseClose, closing, settled = false, boots = 0;
  const policyGate = new Promise(resolve => { releasePolicy = resolve; });
  const closeGate = new Promise(resolve => { releaseClose = resolve; });
  const closeEntered = new Promise(resolve => { closing = resolve; });
  manager.contextPolicyFor = async p => { await policyGate; return { kind: "owned", ownerId: p.userId, controlProjectId: p.id }; };
  manager.startKernel = async () => { boots += 1; return { ...fakeRuntime(project.id, project.workspaceDir), close: async () => { closing(); await closeGate; } }; };
  const starting = Promise.allSettled([manager.start(project)]);
  const stopped = manager.stop(project).then(value => { settled = true; return value; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false); assert.equal(boots, 0);
    releasePolicy(); await closeEntered;
    assert.equal(settled, false, "an initiated provider close is still unfinished");
  } finally { releasePolicy(); releaseClose(); await starting; await stopped; }
  assert.equal(boots, 1); assert.equal(manager.runtimes.size, 0);
  assert.equal(manager.starts.size, 0); assert.equal(manager.coldStartAttempts.size, 0);
});

for (const changed of ["runtime", "generation", "guard"]) test(`a pending cold stop preserves a changed ${changed}`, async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  let releasePolicy, closed = 0, allowed = true;
  const gate = new Promise(resolve => { releasePolicy = resolve; });
  manager.contextPolicyFor = async p => { await gate; return { kind: "owned", ownerId: p.userId, controlProjectId: p.id }; };
  const old = { ...fakeRuntime(project.id), modelGatewayTokenJti: "cold-generation", close: async () => { closed += 1; } };
  const newer = { ...old, modelGatewayTokenJti: "new-generation", close: async () => assert.fail("must not close a newer runtime") };
  manager.startKernel = async () => old;
  manager.onRuntimeStart = () => {
    if (changed === "runtime") manager.runtimes.set(manager.key(project), newer);
    if (changed === "generation") old.modelGatewayTokenJti = "new-generation";
    if (changed === "guard") allowed = false;
  };
  const starting = Promise.allSettled([manager.start(project)]);
  const stopped = manager.stop(project, { guard: () => allowed });
  releasePolicy(); await starting; assert.equal(await stopped, false);
  assert.equal(closed, 0); assert.equal(manager.runtimes.get(manager.key(project)), changed === "runtime" ? newer : old);
  manager.runtimes.clear();
});

test("an image change at controller admission still boots ordinary work when the second lookup finds the stale release", async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  const key = manager.key(project);
  let lookups = 0, boots = 0;
  manager.patientMatchingGenerationResolver = async () => { lookups++; return null; };
  manager.startKernel = async () => {
    boots++;
    if (boots === 1) throw Object.assign(new Error("Runtime image changed"), { code: "patient_matching_release_invalid" });
    assert.equal(manager.patientMatchingGenerationOverrides.get(key), null);
    return fakeRuntime(project.id);
  };
  const ordinary = await manager.start(project);
  assert.equal(boots, 2);
  assert.equal(lookups, 1);
  assert.ok(ordinary);
  assert.equal(manager.patientMatchingGenerationOverrides.has(key), false);
  manager.runtimes.clear();
});

test("an internal cold replacement stop never waits for its own startup", { timeout: 2000 }, async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  manager.contextTransactionHeld = () => true;
  manager.startKernel = async () => fakeRuntime(project.id);
  const runtime = await manager.startAdmitted(project, { replaceRuntime: async () => {
    assert.equal(await manager.stop(project), false, "no prior runtime needs closing");
  } });
  assert.equal(manager.runtimes.get(manager.key(project)), runtime);
  manager.runtimes.clear();
});

test("a cold stop observes rejected startup cleanup", async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  let releasePolicy, settled = false;
  const gate = new Promise(resolve => { releasePolicy = resolve; });
  manager.contextPolicyFor = async p => { await gate; return { kind: "owned", ownerId: p.userId, controlProjectId: p.id }; };
  manager.startKernel = async () => { throw new Error("synthetic startup refusal"); };
  const starting = assert.rejects(manager.start(project), /synthetic startup refusal/);
  const stopped = manager.stop(project, { terminalStatus: "failed", failureCode: "test-stop", by: "user" }).then(value => { settled = true; return value; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
  } finally { releasePolicy(); await starting; await stopped; }
  assert.equal(await stopped, false);
  assert.equal(manager.starts.size, 0); assert.equal(manager.coldStartAttempts.size, 0);
});

// A start can fail after `create` registered its runtime: the plugin
// admission commits afterwards, and a deferred foreign key fails that COMMIT
// with 23503 (runtimeRejectedAdmission.integration.test.mjs has the real
// database). These doubles reject the same way after the operation returns.
const rejectedCommit = () => Object.assign(new Error("insert or update violates a deferred foreign key"), { code: "23503" });
const rejectingAdmission = () => ({
  withAdmission: async (_project, operation) => { await operation(); throw rejectedCommit(); },
  clearPromptAdmissions: async () => {},
});
async function runtimeLedger(project) {
  const text = await readFile(path.join(project.metaDir, "runtime.jsonl"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map(line => JSON.parse(line));
}

test("a start whose admission fails after registering its runtime closes it before any joined caller hears", async t => {
  const { manager, owned } = await stopFixture(t);
  manager.runtimes.clear();
  manager.pluginService = rejectingAdmission();
  let closed = 0, boots = 0;
  const notices = [];
  manager.onRuntimeStop = async (_project, status) => { notices.push(status); };
  manager.startKernel = async () => { boots += 1; return { ...fakeRuntime(owned.id, owned.workspaceDir), project: owned, close: async () => { closed += 1; } }; };
  const outcomes = await Promise.allSettled([manager.start(owned), manager.start(owned)]);
  for (const outcome of outcomes) {
    assert.equal(outcome.status, "rejected");
    assert.equal(outcome.reason.code, "23503", "every caller hears the start's own cause");
  }
  assert.equal(boots, 1); assert.equal(closed, 1, "closed before the start settled, with nobody asking for a stop");
  assert.deepEqual(notices, ["failed"]);
  assert.equal(manager.runtimes.size, 0); assert.equal(manager.starts.size, 0); assert.equal(manager.coldStartAttempts.size, 0);
  assert.equal(manager.failedRuntimeStops.size, 0); assert.equal(manager.runtimeStops.size, 0);
  const rows = (await runtimeLedger(owned)).filter(row => row.event === "failed" || row.event.startsWith("cleanup_"));
  assert.deepEqual(rows.map(row => [row.event, row.error, row.stage]), [["failed", "23503", "admission"]]);
});

test("a stop waiting for a replacement start that fails after registering waits for that runtime's close", async t => {
  let failAfterCreation = true;
  const { manager, owned, runtime: warm } = await stopFixture(t, {});
  const mutation = manager.runtimeCreationMutation;
  // The non-cold path: no attempt is enrolled, so the stop joins `starts`.
  manager.runtimeCreationMutation = async operation => {
    const value = await mutation(operation);
    if (failAfterCreation) throw rejectedCommit();
    return value;
  };
  let warmClosed = 0, enterBoot, releaseBoot, enterClose, releaseClose, settled = false;
  warm.close = async () => { warmClosed += 1; };
  const bootEntered = new Promise(resolve => { enterBoot = resolve; }), bootGate = new Promise(resolve => { releaseBoot = resolve; });
  const closeEntered = new Promise(resolve => { enterClose = resolve; }), closeGate = new Promise(resolve => { releaseClose = resolve; });
  const replacement = { ...fakeRuntime(owned.id, owned.workspaceDir), project: owned, modelGatewayTokenJti: "replacement-generation",
    close: async () => { enterClose(); await closeGate; } };
  manager.startKernel = async () => { enterBoot(); await bootGate; return replacement; };
  const replacing = assert.rejects(manager.startAdmitted(owned, { replaceRuntime: async () => { await manager.stop(owned); } }), { code: "23503" });
  await bootEntered;
  assert.equal(warmClosed, 1);
  const stopping = manager.stop(owned).then(value => { settled = true; return value; });
  try {
    releaseBoot();
    assert.equal(await Promise.race([closeEntered.then(() => "closing"), stopping.then(() => "stop-settled")]), "closing");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, "a close in flight is not a completed stop");
  } finally { releaseBoot(); releaseClose(); }
  await replacing;
  assert.equal(await stopping, false);
  assert.equal(manager.runtimes.size, 0); assert.equal(manager.starts.size, 0);
  failAfterCreation = false;
});

test("a rejected start whose close fails keeps one retry entry, and the stop waiting for it is not complete", async t => {
  const { manager, owned } = await stopFixture(t);
  manager.runtimes.clear();
  manager.pluginService = rejectingAdmission();
  let closeFails = true, closes = 0, releasePolicy;
  const gate = new Promise(resolve => { releasePolicy = resolve; });
  const policy = manager.contextPolicyFor.bind(manager);
  manager.contextPolicyFor = async p => { await gate; return policy(p); };
  const failed = { ...fakeRuntime(owned.id, owned.workspaceDir), project: owned, modelGatewayTokenJti: "failed-generation",
    close: async () => { closes += 1; if (closeFails) throw Object.assign(new Error("controller unavailable"), { code: "runtime_controller_unavailable" }); } };
  manager.startKernel = async () => failed;
  const starting = assert.rejects(manager.start(owned), { code: "23503" }, "the start fails with its own cause, not the close's");
  const stopping = assert.rejects(manager.stop(owned, { by: "user" }), { code: "runtime_cleanup_required" });
  releasePolicy();
  await starting; await stopping;
  assert.equal(closes, 1);
  const entry = manager.failedRuntimeStops.get(manager.key(owned));
  assert.equal(entry?.runtime, failed, "the unconfirmed close is the failed attempt's");
  assert.equal(entry.cause, "runtime_controller_unavailable"); assert.equal(entry.attempts, 1);
  assert.deepEqual((await runtimeLedger(owned)).filter(row => row.event === "failed" || row.event.startsWith("cleanup_")).map(row => row.event),
    ["failed", "cleanup_failed"], "the start's failure and the close's, each once");
  closeFails = false;
  assert.equal(await manager.resolveFailedStop(owned), "recovered");
  assert.equal(closes, 2); assert.equal(manager.failedRuntimeStops.size, 0);
  assert.ok((await runtimeLedger(owned)).some(row => row.event === "cleanup_recovered"));
});

test("a cold stop retains terminal status, failure code and actor attribution", async t => {
  const { manager, owned } = await stopFixture(t);
  manager.runtimes.clear();
  let releasePolicy;
  const gate = new Promise(resolve => { releasePolicy = resolve; });
  const notices = [];
  manager.contextPolicyFor = async p => { await gate; return { kind: "owned", ownerId: p.userId, controlProjectId: p.id }; };
  manager.startKernel = async () => ({ ...fakeRuntime(owned.id, owned.workspaceDir), modelGatewayTokenJti: "accepted-generation" });
  manager.onRuntimeStop = async (_project, status, _code, options) => { notices.push({ status, by: options.by }); };
  const starting = Promise.allSettled([manager.start(owned)]);
  const stopped = manager.stop(owned, { terminalStatus: "failed", failureCode: "synthetic-stop-code", by: "user" });
  releasePolicy(); await starting;
  assert.equal(await stopped, true);
  assert.deepEqual(notices, [{ status: "failed", by: "user" }]);
  const state = JSON.parse(await readFile(path.join(owned.metaDir, "runtime-state.json"), "utf8"));
  assert.equal(state.event, "failed"); assert.equal(state.error, "synthetic-stop-code");
});

test("a pending cold stop cannot hold a parent transaction while joining outside startup", async t => {
  const { manager, owned } = await stopFixture(t);
  manager.runtimes.clear();
  let releasePolicy, held = false, detachments = 0;
  const gate = new Promise(resolve => { releasePolicy = resolve; });
  manager.contextTransactionHeld = () => held;
  manager.pluginService = { clearPromptAdmissions: async () => {}, withAdmission: async (_project, operation) => operation(), database: { withoutTransactionClient: () => { detachments += 1; assert.fail("a parent transaction must not detach"); } } };
  manager.contextPolicyFor = async p => { await gate; return { kind: "owned", ownerId: p.userId, controlProjectId: p.id }; };
  manager.startKernel = async () => fakeRuntime(owned.id, owned.workspaceDir);
  const starting = manager.start(owned);
  try {
    held = true;
    await assert.rejects(manager.stop(owned), { code: "runtime_busy" });
    assert.equal(manager.runtimeStops.size, 0); assert.equal(detachments, 0);
  } finally { held = false; manager.pluginService = null; releasePolicy(); }
  await starting; await manager.stop(owned);
});

test("a pending cold start is registered before admission and concurrent callers share its release", async () => {
  let admit, entered;
  const gate = new Promise(resolve => { admit = resolve; });
  const began = new Promise(resolve => { entered = resolve; });
  let admissions = 0, releases = 0, starts = 0;
  const manager = new RuntimeManager({ runtimeMode: "kernel" }, {
    runtimeCreationMutation: async operation => {
      admissions += 1;
      assert.equal(manager.starts.size, 1, "drain observers see the start before admission waits");
      entered(); await gate;
      try { return await operation(); } finally { releases += 1; }
    },
  });
  manager.startKernel = async () => { starts += 1; return fakeRuntime(project.id); };
  const first = manager.startAdmitted(project);
  await began;
  const joined = manager.startAdmitted(project);
  admit();
  assert.equal(await first, await joined);
  assert.equal(admissions, 1); assert.equal(releases, 1); assert.equal(starts, 1);
  assert.equal(manager.starts.size, 0);
});

test("failed creation releases admission and an explicit replacement cannot recreate during maintenance", async () => {
  let blocked = false, releases = 0, starts = 0;
  const manager = new RuntimeManager({ runtimeMode: "kernel" }, {
    runtimeCreationMutation: async operation => {
      if (blocked) throw Object.assign(new Error("Draining"), { code: "maintenance_active" });
      try { return await operation(); } finally { releases += 1; }
    },
  });
  manager.startKernel = async () => { starts += 1; throw new Error("synthetic launch failure"); };
  await assert.rejects(manager.start(project), /synthetic launch failure/);
  assert.equal(releases, 1); assert.equal(manager.starts.size, 0);
  manager.runtimes.set(manager.key(project), fakeRuntime(project.id));
  manager.stop = async () => { manager.runtimes.delete(manager.key(project)); };
  blocked = true;
  await assert.rejects(manager.restart(project), { code: "maintenance_active" });
  assert.equal(starts, 1, "replacement never reaches the provider");
});

test("automatic plugin, personal and extension replacements cannot tear down warm runtimes during maintenance", async () => {
  for (const replace of ['replacePluginRuntime', 'replacePersonalSkillRuntime', 'replaceGeneration']) {
    const manager = new RuntimeManager({ runtimeMode: 'kernel' }, {
      runtimeCreationMutation: async () => { throw Object.assign(new Error('Draining'), { code: 'maintenance_active' }); },
    });
    const warm = fakeRuntime(project.id);
    manager.runtimes.set(manager.key(project), warm);
    manager.prepareGeneration = async () => {};
    manager.pluginRuntimeBusy = async () => false;
    let stops = 0;
    manager.stop = async () => { stops += 1; manager.runtimes.delete(manager.key(project)); };
    manager.startKernel = async () => assert.fail('replacement provider must not start');
    await assert.rejects(manager[replace](project, {}), { code: 'maintenance_active' });
    assert.equal(stops, 0, replace);
    assert.equal(manager.runtimes.get(manager.key(project)), warm);
  }
});

test("a cold automatic replacement starts without scheduling its own newly registered start for shutdown", async () => {
  const manager = new RuntimeManager({ runtimeMode: 'kernel' });
  manager.startKernel = async () => fakeRuntime(project.id);
  let stops = 0;
  manager.stop = async () => { stops += 1; };
  const runtime = await manager.replacePersonalSkillRuntime(project, {});
  assert.equal(stops, 0);
  assert.equal(manager.runtimes.get(manager.key(project)), runtime);
});


test('native invocation reads the current turn without walking thousands of older messages',async()=>{
 const manager=new RuntimeManager({});manager.runtimes.set(`${project.userId}:${project.id}`,{});let pages=0;
 manager.callKernel=async(_runtime,_project,method,_args)=>{
  if(method==='session/list')return{items:[{sessionId:'long_session',projections:{asOfSeq:10000}}]};
  assert.equal(method,'session/page');pages++;
  if(pages>1)throw new Error('Older conversation history is irrelevant to this proof');
  return{hasMore:true,records:[{event:{seq:9998,type:'turn/start',data:{turn:2000}}},{event:{seq:9999,type:'tool/call',data:{callId:'current_call',tool:'vcr_read',arguments:{what:'study'}}}}]};
 };
 const transcript=await manager.sessionTranscript(project,'long_session',{wake:false,currentTurn:true});
 assert.equal(pages,1);assert.equal(transcript.truncated,false);assert.equal(transcript.turns.length,1);assert.equal(transcript.turns[0].startSeq,9998);
});

test('completion inbox probes preserve the original idle timer and do not hold a reclamation connection',async()=>{
 const manager=Object.create(RuntimeManager.prototype);const timer=setTimeout(()=>{},600000);timer.unref();
 manager.config={runtimeIdleTimeoutMs:600000};manager.key=()=> 'u:p';manager.runtimes=new Map([['u:p',{}]]);
 manager.runtimeActivity=new Map([['u:p',{activeProxies:0,lastUseAt:1,idleTimer:timer}]]);manager.enforceProxyCapacity=()=>{};
 manager.withRuntimeDeadline=fn=>fn();manager.callKernel=async()=>{assert.equal(manager.runtimeActivity.get('u:p').activeProxies,0);assert.equal(manager.activeProxyCount(),1);return{items:[]};};
 try{for(let i=0;i<3;i++)await manager.sessionInbox({id:'p',userId:'u'},'root');
  const activity=manager.runtimeActivity.get('u:p');assert.equal(activity.lastUseAt,1);assert.equal(activity.idleTimer,timer);assert.equal(manager.activeProxyCount(),0);
 }finally{clearTimeout(timer);}
});

test('conditional continuation admission runs after runtime preparation and refuses before the prompt wire',async()=>{
 const manager=new RuntimeManager({});const runtime=fakeRuntime(project.id);manager.runtimes.set(manager.key(project),runtime);let laterHumanCompleted=false,checks=0;const wire=[];
 manager.assertInteractiveRuntimeAvailable=()=>{};manager.assertPersonalSkillPromptGeneration=async()=>{};manager.refreshCapsuleMethods=async()=>{laterHumanCompleted=true;};manager.enforceProjectQuota=async()=>{};
 manager.callKernel=async(_runtime,_project,method)=>{wire.push(method);return{};};
 await assert.rejects(manager.dispatchPrompt(project,'root',{text:'Original computation completion',beforePrompt:async()=>{checks++;assert.equal(laterHumanCompleted,true);throw Object.assign(new Error('A newer human turn already completed'),{code:'vcr_completion_disclosed'});}}),error=>error.code==='vcr_completion_disclosed' && error.definitivelyRejected===true);
 assert.equal(checks,1);assert.ok(wire.includes('session/create'));assert.ok(!wire.includes('session/prompt'));
});

test("a warm start answers with the runtime registered when its plugin admission is granted, not the one it read before waiting", async () => {
  const manager = new RuntimeManager({ runtimeMode: "kernel" });
  manager.contextPolicyFor = async (p) => ({ kind: "owned", ownerId: p.userId, controlProjectId: p.id });
  const key = manager.key(project);
  const replaced = { ...fakeRuntime(project.id), workspaceDir: project.workspaceDir };
  const successor = { ...fakeRuntime(project.id), workspaceDir: project.workspaceDir };
  manager.runtimes.set(key, replaced);
  // The admission waits behind a plugin apply, which replaces the runtime before it lets the start in.
  manager.pluginService = { withAdmission: async (_p, operation) => { manager.runtimes.set(key, successor); return operation(); } };
  assert.equal(await manager.start(project), successor, "a request sent with the replaced runtime's cookie is refused by its successor");
  manager.runtimes.delete(key);
  manager.runtimes.set(key, replaced);
  manager.pluginService = { withAdmission: async (_p, operation) => { manager.runtimes.delete(key); return operation(); } };
  await assert.rejects(manager.start(project), (error) => /** @type {any} */ (error).code === "runtime_busy", "a runtime stopped meanwhile is a retry, never the stopped record");
});

test('the three memory guidance switches stay independent in both launch paths', () => {
  const config = { production: false, modelGatewayInternalUrl: 'http://gateway:8787/internal/model/v1', runtimeSandboxEnforcement: 'partial', runtimeSandboxMode: 'docker', runtimeContainerImage: 'evimed-runtime-dsh:test', runtimeNetworkMode: 'bridge' };
  const plan = { sandboxMode: 'docker', dshHomeDir: '/runtime/dsh-home', capsuleMethodCount: 0 };
  const switches = [
    ['memoryForgetToolHintEnabled', 'EVIMED_MEMORY_FORGET_TOOL_HINT_ENABLED'],
    ['memoryPersonMergeEnabled', 'EVIMED_MEMORY_PERSON_MERGE_ENABLED'],
    ['memoryForgetTargetsEnabled', 'EVIMED_MEMORY_FORGET_TARGETS_ENABLED'],
    ['memoryStandingInstructionsEnabled', 'EVIMED_MEMORY_STANDING_INSTRUCTIONS_ENABLED'],
  ];
  for (let mask = 0; mask < 8; mask++) {
    const values = Object.fromEntries(switches.map(([property], index) => [property, Boolean(mask & (1 << index))]));
    const input = dshProfileInput({ ...config, ...values }, project, plan, 'deepseek-flash', '/runtime/workload-token');
    const env = runtimeEnvironment(input);
    const launch = buildRuntimeLaunchPlan({ ...config, ...values }, project, 49152);
    for (const [property, key] of switches) {
      assert.equal(env[key], values[property] ? '1' : '0');
      assert.ok(launch.args.includes(`${key}=${env[key]}`));
    }
  }
});

test('onRuntimeStopping receives stopIdleRuntime event so pre-stop schedule observation can skip self-rest', async (t) => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'os-dsh-stop-event-'));
  const project = {
    id: 'paper-stop-event', userId: 'alice', rootDir,
    metaDir: path.join(rootDir, '.openscience'),
    workspaceDir: path.join(rootDir, 'workspace'),
    runtimeDir: path.join(rootDir, 'runtime'),
  };
  await mkdir(project.workspaceDir, { recursive: true, mode: 0o700 });
  /** @type {Array<{ by: any, event: any }>} */
  const seen = [];
  const manager = new RuntimeManager({ runtimeMode: 'mock', allowMockRuntime: true, production: false }, {
    onRuntimeStopping: async (_project, details) => { seen.push({ by: details?.by ?? null, event: details?.event ?? null }); },
  });
  t.after(async () => { await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await manager.start(project);
  await manager.stopIdleRuntime(project, { event: 'yielded' });
  await manager.start(project);
  await manager.stopIdleRuntime(project, { event: 'schedule_rest' });
  assert.deepEqual(seen, [
    { by: null, event: 'yielded' },
    { by: null, event: 'schedule_rest' },
  ]);
});
