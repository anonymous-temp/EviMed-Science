import assert from "node:assert/strict";
import fsp, { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { safeModelActivity, safeModelUpstreamFailure } from "../src/server.mjs";
import { createWebApiApp } from "./helpers/runLedgerFixture.mjs";
import { HttpError, hashPassword } from "../src/security.mjs";
import { dshProductionReleaseConfig, productionReleaseConfig, releaseManifestFixture } from "./releaseFixture.mjs";

const productionReadinessReady = {
  backupMode: "external",
  backupExternalAck: true,
  restoreDrillAck: true,
  operatorMetricsToken: "metrics-token-for-production-readiness-tests",
  trustProxy: true,
  requireDurableUsageLedger: false,
  requireInbox: false,
  requireDocumentParser: false,
  ...productionReleaseConfig,
};

test("model upstream ledger fields reject untrusted text and invalid status", () => {
  assert.deepEqual(safeModelUpstreamFailure({ upstreamStatus: 503, providerRequestId: "01234567-89ab-cdef-0123-456789abcdef" }),
    { status: 503, requestId: "01234567-89ab-cdef-0123-456789abcdef" });
  assert.deepEqual(safeModelUpstreamFailure({ upstreamStatus: 429, providerRequestId: "patient secret" }), { status: 429 });
  assert.equal(safeModelUpstreamFailure({ upstreamStatus: 200, providerRequestId: "patient secret" }), null);
});

test("model activity ledger retains only verified safe identity and numerical progress", () => {
  const progress = { heartbeats: 3, text: 0, reasoning: 2, tools: 0, firstMs: 15, lastMs: 25, finishReason: null, patient: "secret" };
  assert.deepEqual(safeModelActivity({ verifiedProjectId: "project-1", verifiedRunId: "run-1", progress }),
    { projectId: "project-1", runId: "run-1", progress: { heartbeats: 3, text: 0, reasoning: 2, tools: 0, firstMs: 15, lastMs: 25, finishReason: null } });
  assert.equal(safeModelActivity({ verifiedProjectId: "patient secret", verifiedRunId: "bad id", progress: { ...progress, firstMs: 50 } }), null);
});

test("opt-in server close drains model accounting and receipts before closing the store", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'os-model-drain-'));
  let finishBody;
  let settleStarted = false, releaseSettlement, storeClosed = false, settledBeforeClose = false;
  const settlement = new Promise(resolve => { releaseSettlement = resolve; });
  const receipts = [];
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: 'mock', devAuth: true,
    deepseekApiKey: 'test-key', deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-flash',
    usageLedger: { reserveModel: async () => ({ id: 'reservation' }), settleModel: async () => { settleStarted = true; await settlement; settledBeforeClose = !storeClosed; },
      reconcileExpiredReservations: async () => ({}) },
    modelGatewayOnCall: value => receipts.push(value),
    modelGatewayFetch: async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1}}\n\ndata: [DONE]\n\n'));
      finishBody = () => controller.close();
    } }), { headers: { 'content-type': 'text/event-stream' } }),
  });
  const closeStore = app.store.close.bind(app.store);
  app.store.close = async () => { storeClosed = true; return closeStore(); };
  app.runtimeManager.assertActiveModelGatewayToken = () => ({ userId: 'u1', projectId: 'p1' });
  const address = await app.listen(0, '127.0.0.1');
  let closed = false;
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/internal/model/v1/chat/completions`, { method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }], stream: true }) });
    await response.text();
    const closing = app.close({ modelCallDrainTimeoutMs: 3000 });
    finishBody();
    for (let i = 0; !settleStarted && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(settleStarted, true);
    assert.equal(receipts.length, 0);
    releaseSettlement();
    const result = await closing; closed = true;
    assert.deepEqual(result.modelCallDrain, { drained: true, pending: 0 });
    assert.equal(receipts.length, 1);
    assert.equal(settledBeforeClose, true);
    assert.equal(storeClosed, true);
  } finally {
    releaseSettlement();
    if (!closed) await app.close().catch(() => {});
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function fakeDockerBin(root) {
  const bin = path.join(root, "fake-docker.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2);

if (args[0] === "info") {
  process.stdout.write("26.0.0\\n");
  process.exit(0);
}
if (args[0] === "image" && args[1] === "inspect") {
  // Answers per placeholder, the way docker does, instead of echoing a fixed
  // field count. A stub with a hardcoded three-field reply silently misaligns
  // the moment the reader asks for a fourth, and every assertion downstream
  // then measures the misalignment rather than the thing under test.
  //
  // The runtime image publishes the kernel-neutral version label and the uv
  // label, and nothing kernel-specific: there is one kernel, and the readiness
  // gate reads io.open-science.runtime.version. A stub still carrying the
  // retired vendor label answers empty for the label the gate asks for, which
  // fails runtime_image_metadata_missing and never reaches provenance.
  // (No backticks in this comment: it lives inside a template literal.)
  const labels = ${JSON.stringify({
    "io.open-science.runtime.version": releaseManifestFixture.runtime.dshVersion,
    "io.open-science.uv.version": releaseManifestFixture.runtime.uvVersion,
  })};
  const format = args[args.indexOf("--format") + 1] ?? "";
  process.stdout.write(format.split("|").map((token) => {
    if (token === "{{.Id}}") return ${JSON.stringify(releaseManifestFixture.runtime.imageId)};
    const label = token.match(/"([^"]+)"/)?.[1];
    return label && Object.hasOwn(labels, label) ? labels[label] : "";
  }).join("|") + "\\n");
  process.exit(0);
}
if (args[0] === "rm") process.exit(0);

process.stderr.write("unexpected fake docker invocation: " + args.join(" "));
process.exit(2);
`,
    "utf8",
  );
  await chmod(bin, 0o700);
  return bin;
}

async function fakeRuntimeCleanupFailDockerBin(root) {
  const bin = path.join(root, "fake-runtime-cleanup-docker.mjs");
  await writeFile(
    bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "rm" && args[1] === "-f") {
  process.stderr.write("permission denied while connecting to the container socket\\n");
  process.exit(125);
}
process.stderr.write("runtime should not start after cleanup failure: " + args.join(" "));
process.exit(2);
`,
    "utf8",
  );
  await chmod(bin, 0o700);
  return bin;
}

async function withApp(fn, overrides = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-api-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true, ...overrides });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base, dataDir });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function withPausedTaskApp(fn, overrides = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-tasks-"));
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "mock",
    devAuth: true,
    maxConcurrentTasks: 0,
    ...overrides,
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function withQuotaApp(fn) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-quota-"));
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "mock",
    devAuth: true,
    maxProjectBytes: 8,
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function withAuthApp(fn, overrides = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-auth-"));
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "mock",
    // No kernel override: there is one kernel, and /api/me reports it from the
    // server constant rather than from configuration. Naming it here would be
    // a setting nothing reads, so the assertion would prove nothing.
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPassword: "correct horse battery staple",
    ...overrides,
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function withStaticApp(fn) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-api-"));
  const staticDir = await mkdtemp(path.join(tmpdir(), "os-web-static-"));
  await mkdir(path.join(staticDir, "assets"), { recursive: true });
  await writeFile(path.join(staticDir, "index.html"), "<div id=\"root\"></div>", "utf8");
  await writeFile(path.join(staticDir, "assets/app.js"), "console.log('ok')", "utf8");
  const app = createWebApiApp({
    dataDir,
    staticDir,
    port: 0,
    runtimeMode: "mock",
    // No kernel override, for the same reason as `withAuthApp`: readiness
    // reports the kernel from the server constant, not from configuration.
    devAuth: true,
    operatorMetricsToken: "",
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base, dataDir, staticDir });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
}

async function startAppWithDataDir(dataDir, overrides = {}) {
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true, ...overrides });
  const address = await app.listen(0, "127.0.0.1");
  return { app, base: `http://127.0.0.1:${address.port}` };
}

async function command(base, name, args = {}) {
  return commandWithHeaders(base, name, args);
}

async function commandWithHeaders(base, name, args = {}, headers = {}) {
  const res = await fetch(`${base}/api/commands/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(args),
  });
  const json = await res.json();
  return { res, json };
}

async function login(base, username = "alice", password = "correct horse battery staple") {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      password,
    }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  const json = await res.json();
  const csrfToken = json.data?.csrfToken ?? "";
  return {
    res,
    cookie,
    csrfToken,
    auth: { Cookie: cookie, "X-Open-Science-CSRF": csrfToken },
    setCookie: res.headers.get("set-cookie") ?? "",
    json,
  };
}

async function waitForTask(base, id, headers = {}) {
  const terminal = new Set(["succeeded", "failed", "canceled", "timed_out"]);
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${base}/api/tasks/${id}`, { headers });
    assert.equal(res.status, 200);
    const task = (await res.json()).data;
    if (terminal.has(task.status)) return task;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`task ${id} did not finish`);
}

async function waitForRuntimeLogs(base, select) {
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${base}/api/logs/runtime?limit=20`);
    assert.equal(res.status, 200);
    const rows = (await res.json()).data;
    const selected = select(rows);
    if (selected) return selected;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("runtime log entry did not appear");
}

async function waitForRuntimeStatus(base, select) {
  // At least three seconds: the idle-timeout test waits out an 800 ms timeout after its slot is released.
  for (let i = 0; i < 150; i++) {
    const out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    const selected = select(out.json.data);
    if (selected) return selected;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("runtime status did not match");
}


// The browser-to-kernel pass-through is gone, and with it fifteen tests that
// hardened it: credential stripping, redirect sanitization, response-body caps,
// per-project and global connection limits, method allow-lists, mutation
// payload validation, and the refusal to wake a stopped runtime for a stale
// control mutation. None of those risks survived the route — a browser can no
// longer reach a kernel at all — and the surfaces that replaced it are covered
// where they live: the wire-method allow-list in dshRuntimeAdapter.test.mjs,
// the session and transcript routes below, and the event stream in
// runEventStream.test.mjs. The one test kept from that family is the one about
// project-id decoding, which is about our routing and not about the kernel.

test("specialty agent catalog requires authentication and exposes only public metadata", async () => {
  await withAuthApp(async ({ base }) => {
    const anonymous = await fetch(`${base}/api/agents`);
    assert.equal(anonymous.status, 401);

    const loggedIn = await login(base);
    assert.equal(loggedIn.res.status, 200);
    const response = await fetch(`${base}/api/agents`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.data.map((agent) => agent.id), [
      "adr-analysis",
      "bibliometric-analysis",
      "clinical-evidence-synthesis",
      "comprehensive-drug-evaluation",
      "dataset-research-scoping",
      "drug-selection",
      "evidence-appraisal",
      "gene-expression-analysis",
      "geo-content",
      "geo-insight",
      "geo-proposal",
      "geo-strategy",
      "manuscript-support",
      "mendelian-randomization",
      "meta-analysis",
      "off-label-analysis",
      "peer-review",
      "research-grant-development",
      "research-topic-selection",
      "statistical-analysis",
      "vcr-analysis",
      "vcr-evidence",
      "vcr-matching",
      "vcr-package",
      "vcr-protocol",
    ]);
    assert.equal(body.data[0].title, "Drug Safety Analysis");
    assert.deepEqual(body.data[0].estimatedMinutes, [20, 40]);
    assert.equal(body.data[0].runtimeAgent, "evimed-adr-analysis");
    for (const agent of body.data) {
      assert.equal(Object.hasOwn(agent, "steps"), false);
      assert.equal(Object.hasOwn(agent, "name"), false);
      assert.equal(Object.hasOwn(agent, "icon"), false);
      assert.equal(Object.hasOwn(agent, "packageDir"), false);
      assert.equal(Object.hasOwn(agent, "manifestPath"), false);
      assert.equal(Object.hasOwn(agent, "skillPath"), false);
      assert.equal(Object.hasOwn(agent, "skillText"), false);
      assert.equal(Object.hasOwn(agent, "systemPrompt"), false);
    }
  });
});

test("background source sessions remain readable but public binding and dispatch cannot restart them", async () => {
  // The version the image ships, read rather than pinned: a capability edit
  // bumps it, and a literal here would fail for that alone.
  const agentVersion = JSON.parse(await readFile(new URL("../../../deploy/runtime-dsh/capabilities/source-understanding.json", import.meta.url), "utf8")).version;
  await withAuthApp(async ({ app, base }) => {
    const auth = await login(base);
    const headers = { ...auth.auth, "Content-Type": "application/json" };
    const denied = await fetch(`${base}/api/research-sessions/source-private`, { method: "PUT", headers,
      body: JSON.stringify({ mode: "specialist", agentId: "source-understanding", agentVersion }) });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, "agent_background_only");
    const user = await app.store.userById("alice");
    const project = await app.store.requireProject(user, "default");
    await app.researchSessions.put(project, "source-private", { mode: "specialist", agentId: "source-understanding", agentVersion });
    const listed = await fetch(`${base}/api/research-sessions`, { headers });
    assert.equal((await listed.json()).data.some(session => session.sessionId === "source-private"), true);
    const prompted = await fetch(`${base}/api/agent-runs/dispatch`, { method: "POST", headers,
      body: JSON.stringify({ sessionId: "source-private", dispatchId: "source-manual", text: "Run again without a frozen ingestion job" }) });
    assert.equal(prompted.status, 403);
    assert.equal((await prompted.json()).code, "agent_background_only");
    assert.equal((await app.agentRuns.list(project)).length, 0);
  });
});

function tarEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const name = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const sizeText = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = Number.parseInt(sizeText || "0", 8);
    entries.set(name, buffer.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function tarEntryNames(buffer) {
  return [...tarEntries(buffer).keys()];
}

test("command API enforces allowlist", async () => {
  await withApp(async ({ base }) => {
    const { res, json } = await command(base, "shell_exec", { command: "rm -rf /" });

    assert.equal(res.status, 404);
    assert.equal(json.code, "unknown_command");
  });
});

test("desktop-only workspace reveal command is an explicit hosted no-op", async () => {
  await withApp(async ({ base }) => {
    const { res, json } = await command(base, "open_workspace_base");

    assert.equal(res.status, 200);
    assert.equal(json.data, null);
  });
});

test("desktop run commands cannot forge hosted AgentRun provenance", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "record_run", { command: "python analysis.py", status: "ok" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "run_recording_server_managed");

    out = await command(base, "list_runs");
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data, []);

    out = await command(base, "query_runs_cmd", { query: {} });
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data, { rows: [], total: 0, facets: { status: [], surface: [] } });

    out = await command(base, "read_run_log", { hash: "deadbeef" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, null);
  });
});

test("route parameters reject malformed percent encoding with JSON errors", async () => {
  await withApp(async ({ base }) => {
    let res = await fetch(`${base}/api/commands/%E0%A4%A`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_encoding");

    res = await fetch(`${base}/api/files/preview/%E0%A4%A`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_encoding");

    res = await fetch(`${base}/api/files/download/%E0%A4%A`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_encoding");

    res = await fetch(`${base}/api/tasks/%E0%A4%A`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_encoding");

    res = await fetch(`${base}/api/runtime/sessions/%E0%A4%A/transcript`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_encoding");
  });
});

test("API route handlers reject ambiguous extra task path segments", async () => {
  await withApp(async ({ base }) => {
    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "task-route.txt", content: "queued" },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;

    const res = await fetch(`${base}/api/tasks/${task.id}/cancel/extra`, { method: "POST" });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, "not_found");
  });
});

test("route components reject encoded path separators, and the retired pass-through says so", async () => {
  await withApp(async ({ base }) => {
    const res = await fetch(`${base}/api/runtime/sessions/default%2Fescape/transcript`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_id");

    // And the retired pass-through says what replaced it rather than 404ing
    // into silence — a browser pointed at it is a browser that was speaking a
    // kernel's protocol.
    const retired = await fetch(`${base}/api/opencode/default/session`, { method: "POST", body: "{}" });
    assert.equal(retired.status, 410);
    assert.equal((await retired.json()).code, "runtime_passthrough_retired");

    const status = await command(base, "runtime_status");
    assert.equal(status.res.status, 200);
    assert.equal(status.json.data.running, false);
  });
});

test("API responses include hosted security headers", async () => {
  await withApp(async ({ base }) => {
    const res = await fetch(`${base}/api/health`);

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("strict-transport-security"), null);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /connect-src 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\* ws: wss:/);
  });
});

test("the origin the shell frames is also an origin it may ask about", async () => {
  // The shell asks whether the kernel application's origin is reachable before
  // it frames it, because an iframe cannot report a network failure and a
  // frame pointed at a blocked port spins forever. That question is a `fetch`,
  // which `connect-src` governs — and with only `frame-src` widened, our own
  // policy refused the probe, the probe reported the origin unreachable, and
  // the frame was never rendered even when the origin was fine. Seen in a real
  // browser on 2026-09-04, invisible to every test before this one, because a
  // test browser enforces no CSP.
  await withAuthApp(
    async ({ base }) => {
      const csp = (await fetch(`${base}/api/health`)).headers.get("content-security-policy") ?? "";
      assert.match(csp, /frame-src 'self' https:\/\/science\.example\.com:8443/);
      assert.match(csp, /connect-src 'self' https:\/\/science\.example\.com:8443/);
    },
    {
      production: true,
      publicUrl: "https://science.example.com",
      allowMockRuntime: true,
      runtimeUiProxyEnabled: true,
      runtimeUiPublicOrigin: "https://science.example.com:8443",
    },
  );
});

test("production security headers do not allow browser-local runtime connections", async () => {
  await withAuthApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/health`);

      assert.equal(res.status, 200);
      const csp = res.headers.get("content-security-policy") ?? "";
      assert.match(csp, /connect-src 'self'(;|$)/);
      assert.equal(csp.includes("127.0.0.1"), false);
      assert.equal(csp.includes("localhost"), false);
      assert.equal(csp.includes("ws:"), false);
      assert.equal(csp.includes("wss:"), false);
      // Framing this origin's own file previews and nothing else.
      assert.match(csp, /frame-src 'self'(;|$)/);
      assert.match(csp, /frame-ancestors 'none'/, "the shell itself is still never framed");
      assert.equal(res.headers.get("strict-transport-security"), "max-age=31536000");
    },
    {
      production: true,
      publicUrl: "https://science.example.com",
      allowMockRuntime: true,
    },
  );
});

test("operator metrics endpoint is disabled unless a token is configured", async () => {
  await withApp(async ({ base }) => {
    const res = await fetch(`${base}/api/ops/metrics`);
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, "not_found");
  });
});

test("operator metrics endpoint requires a bearer token and exposes only low-cardinality signals", async () => {
  await withApp(
    async ({ app, base }) => {
      let res = await fetch(`${base}/api/ops/metrics`);
      assert.equal(res.status, 401);
      assert.equal((await res.json()).code, "operator_metrics_unauthorized");

      res = await fetch(`${base}/api/ops/metrics`, {
        headers: { Authorization: "Bearer wrong-token" },
      });
      assert.equal(res.status, 401);

      res = await fetch(`${base}/api/ops/metrics`, {
        headers: { Authorization: "Bearer metrics-secret" },
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
      const body = await res.text();
      assert.match(body, /^# HELP open_science_up /m);
      assert.match(body, /^open_science_up 1$/m);
      assert.match(body, /^open_science_ready 1$/m);
      assert.match(body, /^open_science_scheduler_retirement_total\{outcome="documents_deleted"\} 0$/m);
      assert.match(body, /^open_science_readiness_check\{check="dataDir",code="ok"\} 1$/m);
      assert.match(body, /^open_science_process_memory_bytes\{kind="rss"\} \d+$/m);
      assert.match(body, /^open_science_http_active_requests 1$/m);
      assert.match(
        body,
        /^open_science_http_requests_total\{method="GET",route="\/api\/ops\/metrics",status_code="401",status_class="4xx"\} 2$/m,
      );
      assert.match(
        body,
        /^open_science_http_errors_total\{route="\/api\/ops\/metrics",code="operator_metrics_unauthorized"\} 2$/m,
      );
      assert.match(
        body,
        /^open_science_http_request_duration_seconds_bucket\{method="GET",route="\/api\/ops\/metrics",le="\+Inf"\} 2$/m,
      );
      assert.match(body, /^open_science_task_status_total\{status="queued"\} \d+$/m);
      assert.match(body, /^open_science_task_queue_limit\{scope="global"\} 100$/m);
      assert.match(body, /^open_science_task_queue_limit\{scope="project"\} 25$/m);
      assert.match(body, /^open_science_runtime_running \d+$/m);
      assert.match(body, /^open_science_runtime_quota_monitored 0$/m);
      assert.match(body, /^open_science_runtime_quota_monitor_interval_seconds 30$/m);
      assert.match(body, /^open_science_runtime_limit\{scope="global"\} 8$/m);
      assert.match(body, /^open_science_runtime_limit\{scope="user"\} 4$/m);
      // The image-upload probes the kernel's adapter makes and the gateway refuses by design.
      assert.match(body, /^open_science_model_gateway_files_refused_total \d+$/m);
      // Background work's share (8 - 4) and what it holds and gave back (2026-10-04).
      assert.match(body, /^open_science_runtime_background 0$/m);
      assert.match(body, /^open_science_runtime_background_limit 4$/m);
      assert.match(body, /^open_science_runtime_background_yielded_total 0$/m);
      assert.match(body, /^open_science_runtime_background_yield_failures_total 0$/m);
      // How often people waited for a free research environment, and for how long (2026-10-05).
      assert.match(body, /^open_science_runtime_start_waits_total\{audience="researcher",outcome="started"\} 0$/m);
      assert.match(body, /^open_science_runtime_start_waits_total\{audience="researcher",outcome="gave_up"\} 0$/m);
      assert.match(body, /^open_science_runtime_start_wait_seconds_total\{audience="researcher"\} 0$/m);
      assert.match(body, /^open_science_runtime_start_wait_seconds_max\{audience="researcher"\} 0$/m);
      assert.match(body, /^open_science_runtime_start_waiting\{audience="background"\} 0$/m);
      // A container removal that was not confirmed holds its project until it is (2026-10-07).
      assert.match(body, /^open_science_runtime_cleanup_pending 0$/m);
      assert.match(body, /^open_science_runtime_cleanup_oldest_age_seconds 0$/m);
      assert.match(body, /^open_science_runtime_cleanup_retries_total\{result="recovered"\} 0$/m);
      assert.match(body, /^open_science_runtime_cleanup_retries_total\{result="confirmed_gone"\} 0$/m);
      assert.match(body, /^open_science_runtime_cleanup_retries_total\{result="failed"\} 0$/m);
      assert.match(body, /^open_science_runtime_proxy_active \d+$/m);
      assert.match(body, /^open_science_runtime_proxy_limit\{scope="global"\} 64$/m);
      assert.match(body, /^open_science_runtime_proxy_limit\{scope="project"\} 8$/m);
      assert.equal(body.includes(app.config.dataDir), false);
      assert.equal(body.includes("workspace"), false);
    },
    { operatorMetricsToken: "metrics-secret" },
  );
});

test("operator metrics token can be loaded from a no-follow secret file", async () => {
  const secretDir = await mkdtemp(path.join(tmpdir(), "os-web-metrics-secret-"));
  const secretFile = path.join(secretDir, "metrics-token.txt");
  await writeFile(secretFile, "metrics-secret-from-file-with-32-bytes-minimum\n", { mode: 0o600 });
  try {
    await withApp(
      async ({ base }) => {
        const ready = await fetch(`${base}/api/ready`);
        assert.equal(ready.status, 200);
        const readiness = (await ready.json()).data.checks.observability;
        assert.equal(readiness.ok, true);
        assert.equal(readiness.mode, "protected");
        assert.equal(readiness.source, "file");

        const metrics = await fetch(`${base}/api/ops/metrics`, {
          headers: { Authorization: "Bearer metrics-secret-from-file-with-32-bytes-minimum" },
        });
        assert.equal(metrics.status, 200);
        assert.match(await metrics.text(), /^open_science_up 1$/m);
      },
      { operatorMetricsTokenFile: secretFile },
    );
  } finally {
    await rm(secretDir, { recursive: true, force: true });
  }
});

test("health and operator metrics expose release identity without image ids", async () => {
  await withApp(
    async ({ base }) => {
      const health = await fetch(`${base}/api/health`);
      const healthData = (await health.json()).data;
      assert.equal(healthData.releaseId, releaseManifestFixture.app.releaseId);
      assert.equal(healthData.runtimeControlPlane, "direct");

      const metrics = await fetch(`${base}/api/ops/metrics`, {
        headers: { Authorization: "Bearer metrics-secret" },
      });
      const body = await metrics.text();
      assert.match(body, /release_id="2026\.07\.10-test\.1"/);
      assert.match(body, /source_revision="aaaaaaaaaaaa"/);
      assert.match(body, /runtime_control_plane="direct"/);
      assert.equal(body.includes(releaseManifestFixture.runtime.imageId), false);
      assert.equal(body.includes(releaseManifestFixture.web.imageId), false);
    },
    { operatorMetricsToken: "metrics-secret", releaseManifest: releaseManifestFixture },
  );
});

test("observability readiness rejects a symbolic-link metrics token file", async () => {
  const secretDir = await mkdtemp(path.join(tmpdir(), "os-web-metrics-secret-"));
  const target = path.join(secretDir, "target.txt");
  const link = path.join(secretDir, "metrics-token.txt");
  await writeFile(target, "metrics-secret-from-file-with-32-bytes-minimum\n", { mode: 0o600 });
  await symlink(target, link);
  try {
    await withApp(
      async ({ base }) => {
        const ready = await fetch(`${base}/api/ready`);
        const check = (await ready.json()).data.checks.observability;
        assert.equal(check.ok, false);
        assert.equal(check.code, "operator_metrics_token_file_symlink");
      },
      { operatorMetricsTokenFile: link },
    );
  } finally {
    await rm(secretDir, { recursive: true, force: true });
  }
});

test("API errors carry request ids and write sanitized server error logs", async () => {
  await withApp(async ({ app, base }) => {
    const res = await fetch(`${base}/api/files/preview/private/report.md?auth_token=secret`, {
      headers: { "X-Request-Id": "req-test-1" },
    });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("x-open-science-request-id"), "req-test-1");
    const body = await res.json();
    assert.equal(body.code, "file_not_found");
    assert.equal(body.requestId, "req-test-1");

    const raw = await readFile(path.join(app.config.dataDir, ".openscience", "errors.jsonl"), "utf8");
    assert.equal(raw.includes("private/report.md"), false);
    assert.equal(raw.includes("auth_token"), false);
    const row = JSON.parse(raw.trim());
    assert.equal(row.requestId, "req-test-1");
    assert.equal(row.method, "GET");
    assert.equal(row.route, "/api/files/preview/:path");
    assert.equal(row.status, 404);
    assert.equal(row.code, "file_not_found");

    const hidden = await fetch(`${base}/api/files/preview/hidden.md`, {
      headers: { "X-Request-Id": "req-other-project", "X-Open-Science-Project": "paper2" },
    });
    assert.equal(hidden.status, 404);

    const visible = await fetch(`${base}/api/logs/errors?limit=10`);
    assert.equal(visible.status, 200);
    const rows = (await visible.json()).data;
    assert.ok(rows.some((item) => item.requestId === "req-test-1"));
    assert.equal(rows.some((item) => item.requestId === "req-other-project"), false);
  });
});

test("server error logs reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const outside = path.join(app.config.dataDir, "outside-errors.jsonl");
    const errorFile = path.join(app.config.dataDir, ".openscience", "errors.jsonl");
    await mkdir(path.dirname(errorFile), { recursive: true });
    await writeFile(outside, "", "utf8");
    await symlink(outside, errorFile);

    const res = await fetch(`${base}/api/unknown`, { headers: { "X-Request-Id": "req-test-symlink" } });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).requestId, "req-test-symlink");
    assert.equal(await readFile(outside, "utf8"), "");

    const logs = await fetch(`${base}/api/logs/errors`);
    assert.equal(logs.status, 403);
    assert.equal((await logs.json()).code, "path_forbidden");
  });
});

test("server error log API includes rotated rows without crossing projects", async () => {
  await withApp(async ({ app, base }) => {
    const errorDir = path.join(app.config.dataDir, ".openscience");
    await mkdir(errorDir, { recursive: true });
    await writeFile(
      path.join(errorDir, "errors.jsonl.1"),
      [
        JSON.stringify({
          createdAt: new Date().toISOString(),
          requestId: "req-rotated-default",
          method: "GET",
          route: "/api/test",
          status: 404,
          code: "file_not_found",
          projectId: "default",
        }),
        JSON.stringify({
          createdAt: new Date().toISOString(),
          requestId: "req-rotated-other",
          method: "GET",
          route: "/api/test",
          status: 404,
          code: "file_not_found",
          projectId: "paper2",
        }),
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(errorDir, "errors.jsonl"),
      `${JSON.stringify({
        createdAt: new Date().toISOString(),
        requestId: "req-current-default",
        method: "GET",
        route: "/api/test",
        status: 404,
        code: "file_not_found",
        projectId: "default",
      })}\n`,
      "utf8",
    );

    const visible = await fetch(`${base}/api/logs/errors?limit=10`);
    assert.equal(visible.status, 200);
    const rows = (await visible.json()).data;
    assert.ok(rows.some((item) => item.requestId === "req-current-default"));
    assert.ok(rows.some((item) => item.requestId === "req-rotated-default"));
    assert.equal(rows.some((item) => item.requestId === "req-rotated-other"), false);
  });
});

test("security audit log API returns only the authenticated user's auth rows", async () => {
  await withAuthApp(async ({ app, base }) => {
    await app.store.loadUsers();
    await app.store.createUser("bob", "correct horse battery stable", "Bob");

    let res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "wrong-password" }),
    });
    assert.equal(res.status, 401);

    res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "correct horse battery stable" }),
    });
    assert.equal(res.status, 200);

    const alice = await login(base);
    const logs = await fetch(`${base}/api/logs/security?limit=20`, { headers: alice.auth });
    assert.equal(logs.status, 200);
    const rows = (await logs.json()).data;
    assert.ok(rows.some((row) => row.action === "auth.login" && row.status === "failed" && row.username === "alice"));
    assert.ok(rows.some((row) => row.action === "auth.login" && row.status === "completed" && row.username === "alice"));
    assert.equal(rows.some((row) => row.username === "bob" || row.userId === "bob"), false);
  });
});

test("security audit log API rejects symbolic links", async () => {
  await withAuthApp(async ({ app, base }) => {
    const outside = path.join(app.config.dataDir, "outside-security.jsonl");
    const securityFile = path.join(app.config.dataDir, ".openscience", "security.jsonl");
    await mkdir(path.dirname(securityFile), { recursive: true });
    await writeFile(outside, `${JSON.stringify({ action: "auth.login", username: "alice" })}\n`, "utf8");
    await symlink(outside, securityFile);

    const alice = await login(base);
    const logs = await fetch(`${base}/api/logs/security`, { headers: alice.auth });
    assert.equal(logs.status, 403);
    assert.equal((await logs.json()).code, "path_forbidden");
  });
});

test("readiness reports writable data storage and static asset availability", async () => {
  await withStaticApp(async ({ base }) => {
    const res = await fetch(`${base}/api/ready`);
    assert.equal(res.status, 200);
    const body = (await res.json()).data;
    assert.equal(body.ok, true);
    assert.equal(body.checks.jev.ok, true);
    assert.equal(body.checks.jev.required, false);
    assert.equal(body.checks.dataDir.ok, true);
    assert.equal(body.checks.dataDir.symlink, false);
    assert.equal(body.checks.examples.ok, true);
    assert.equal(body.checks.examples.bundles, 1);
    assert.equal(body.checks.staticDir.ok, true);
    assert.equal(body.checks.auth.mode, "development");
    assert.equal(body.checks.security.ok, true);
    assert.equal(body.checks.security.production, false);
    assert.equal(body.checks.observability.ok, true);
    assert.equal(body.checks.observability.required, false);
    assert.equal(body.checks.observability.mode, "disabled");
    assert.equal(body.checks.release.ok, true);
    assert.equal(body.checks.release.required, false);
    assert.equal(body.checks.release.tracked, false);
    assert.equal(body.checks.runtime.mode, "mock");
    // Which kernel this deployment is on, on every branch. While the shipped
    // default is the rollback kernel, a deployment that meant to move to DSH and
    // did not is otherwise indistinguishable from one that moved.
    assert.equal(body.checks.runtime.kernel, "dsh");
    assert.ok(body.checks.runtime.kernelVersion, "readiness must name the kernel version it would launch");
    assert.equal(body.checks.saasProfile.ok, true);
    assert.equal(body.checks.saasProfile.profile, "controlled-pilot");
    assert.equal(body.checks.saasProfile.technicalSaas, false);
  });
});

// Two checks, not three. `memory` says whether the store answers, `memoryIndex`
// says which component ranks a recall and whether it can be reached; the third
// key these replaced reported the same index from the other recall path, and two
// rows that can only ever agree are one row and one distraction.
test("readiness separates the memory store from the index that ranks it", async () => {
  await withApp(async ({ base }) => {
    const body = (await (await fetch(`${base}/api/ready`)).json()).data;
    // A deployment on the file-backed state store has no research memory at
    // all, which is a configuration rather than a fault.
    assert.equal(body.checks.memory.ok, true);
    assert.equal(body.checks.memory.required, false);
    assert.equal(body.checks.memory.configured, false);
    assert.equal(body.checks.memoryIndex.ok, true);
    assert.equal(body.checks.memoryIndex.required, false);
    assert.equal(body.checks.memoryIndex.provider, "builtin");
    // A reranker with no key is off, and "off" must be distinguishable from
    // "misconfigured": an unreadable key file leaves every recall in vector
    // order with nothing anywhere saying the reranker was never asked. On the
    // term matcher it is neither — nothing would ask it even with a key — and
    // the row says that instead of either.
    assert.deepEqual(body.checks.memoryIndex.rerank, { configured: false, code: "memory_rerank_not_reached" });
    assert.equal(Object.hasOwn(body.checks, "memoryRecall"), false,
      "the index is reported once; a second key for the other recall path could only repeat it");
  });
});

// The third state the rerank row exists to keep out. A recall reranks inside the
// index arm and nowhere else, and on `builtin` the capsule index is not built at
// all, so a key configured here buys nothing — and a readiness row reading
// "configured" would be an operator's evidence that it did.
test("a reranker key on a term-matcher deployment is reported as not reached, never as on", async () => {
  await withApp(async ({ base }) => {
    const body = (await (await fetch(`${base}/api/ready`)).json()).data;
    assert.equal(body.checks.memoryIndex.provider, "builtin");
    assert.deepEqual(body.checks.memoryIndex.rerank, { configured: false, code: "memory_rerank_not_reached" });
  }, { dashscopeApiKey: "not-a-real-dashscope-key" });
});

test("an operator who asked for a strict index is told when it cannot be reached", async () => {
  // Report-only by default and required only here, because a recall whose index
  // is down still answers on the term matcher: failing readiness by default
  // would take a working product offline over a degraded one.
  await withApp(async ({ base }) => {
    const body = (await (await fetch(`${base}/api/ready`)).json()).data;
    assert.equal(body.checks.memoryIndex.ok, false);
    assert.equal(body.checks.memoryIndex.required, true);
    assert.equal(body.checks.memoryIndex.code, "memory_index_url_missing");
  }, { memoryIndexProvider: "openviking", memoryIndexStrict: true, openVikingUrl: "" });
});

test("readiness fails when the hosted example bundle is unavailable", async () => {
  await withApp(async ({ base }) => {
    const res = await fetch(`${base}/api/ready`);
    assert.equal(res.status, 503);
    const body = (await res.json()).data;
    assert.equal(body.checks.examples.ok, false);
    assert.equal(body.checks.examples.code, "example_bundle_unavailable");
  }, { examplesDir: path.join(process.cwd(), "examples", "not-bundled") });
});

test("readiness rejects unsafe data directory roots", async () => {
  const parent = await mkdtemp(path.join(tmpdir(), "os-web-data-root-"));
  try {
    const realDataDir = path.join(parent, "real-data");
    const linkedDataDir = path.join(parent, "linked-data");
    const fileDataDir = path.join(parent, "data-file");
    await mkdir(realDataDir);
    await symlink(realDataDir, linkedDataDir);
    await writeFile(fileDataDir, "not a directory", "utf8");

    const cases = [
      { dataDir: linkedDataDir, code: "data_dir_symlink" },
      { dataDir: fileDataDir, code: "data_dir_not_directory" },
    ];
    for (const item of cases) {
      const app = createWebApiApp({
        dataDir: item.dataDir,
        port: 0,
        runtimeMode: "mock",
        devAuth: true,
      });
      const address = await app.listen(0, "127.0.0.1");
      const base = `http://127.0.0.1:${address.port}`;
      try {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503);
        const body = (await res.json()).data;
        assert.equal(body.ok, false);
        assert.equal(body.checks.dataDir.ok, false);
        assert.equal(body.checks.dataDir.code, item.code);
      } finally {
        await app.close();
      }
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("API access rejects a symlinked data directory root even if readiness is ignored", async () => {
  const parent = await mkdtemp(path.join(tmpdir(), "os-web-data-root-api-"));
  try {
    const realDataDir = path.join(parent, "real-data");
    const linkedDataDir = path.join(parent, "linked-data");
    await mkdir(realDataDir);
    await symlink(realDataDir, linkedDataDir);

    const app = createWebApiApp({
      dataDir: linkedDataDir,
      port: 0,
      runtimeMode: "mock",
      devAuth: true,
    });
    const address = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const out = await command(base, "list_dir", {});
      assert.equal(out.res.status, 403);
      assert.equal(out.json.code, "path_forbidden");
    } finally {
      await app.close();
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("readiness rejects development auth in production mode", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.auth.ok, false);
      assert.equal(body.checks.auth.code, "dev_auth_enabled");
    },
    { production: true, devAuth: true, publicUrl: "https://science.example.com" },
  );
});

test("production mode refuses development-auth API access even if readiness is ignored", async () => {
  await withApp(
    async ({ base }) => {
      const me = await fetch(`${base}/api/me`);
      assert.equal(me.status, 503);
      assert.equal((await me.json()).code, "dev_auth_enabled");
      assert.equal(me.headers.get("set-cookie"), null);

      const out = await command(base, "list_dir", {});
      assert.equal(out.res.status, 503);
      assert.equal(out.json.code, "dev_auth_enabled");
      assert.equal(out.res.headers.get("set-cookie"), null);
    },
    { production: true, devAuth: true },
  );
});

test("readiness rejects login mode with no configured users", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.auth.ok, false);
      assert.equal(body.checks.auth.code, "no_login_users");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "",
      bootstrapPassword: "",
      publicUrl: "https://science.example.com",
    },
  );
});

// Counting logins answers a different question than "can the administrator this
// deployment is configured for log in". Production ran two days with three
// unrelated accounts and a bootstrap user that had been deleted: seeding refuses
// to resurrect a deleted id, so it never came back, every login as that user was
// invalid_credentials, and readiness reported auth ok the whole time.
test("readiness reports the configured bootstrap account, not just that some account exists", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-bootstrap-user-"));
  const start = async (overrides) => {
    const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, ...overrides });
    const address = await app.listen(0, "127.0.0.1");
    return { app, base: `http://127.0.0.1:${address.port}` };
  };
  try {
    const seeded = await start({ bootstrapUser: "evimed", bootstrapPassword: "a-sufficiently-long-password" });
    try {
      const body = (await (await fetch(`${seeded.base}/api/ready`)).json()).data;
      assert.equal(body.checks.auth.ok, true);
      assert.equal(body.checks.auth.bootstrapUser, "present");
    } finally {
      await seeded.app.close();
    }

    // Same data directory, a different configured administrator, and no password
    // with which to create one. The seeded account is still there, so the login
    // count stays non-zero and the old check would have reported ok while the
    // configured administrator did not exist.
    const renamed = await start({ bootstrapUser: "site-admin", bootstrapPassword: "" });
    try {
      const body = (await (await fetch(`${renamed.base}/api/ready`)).json()).data;
      assert.equal(body.checks.auth.ok, false);
      assert.equal(body.checks.auth.code, "bootstrap_user_missing");
      assert.equal(body.checks.auth.bootstrapUser, "absent");
    } finally {
      await renamed.app.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// Seeding into an empty set only: one unrelated account was enough for the
// configured administrator never to be created. The Postgres store was fixed for
// this; the file store kept the old gate.
test("the configured bootstrap account is created when it is absent, not only when nothing exists", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-bootstrap-seed-"));
  const start = async (overrides) => {
    const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, ...overrides });
    const address = await app.listen(0, "127.0.0.1");
    return { app, base: `http://127.0.0.1:${address.port}` };
  };
  try {
    const first = await start({ bootstrapUser: "first-admin", bootstrapPassword: "a-sufficiently-long-password" });
    await first.app.close();

    const second = await start({ bootstrapUser: "second-admin", bootstrapPassword: "another-long-password-x" });
    try {
      const body = (await (await fetch(`${second.base}/api/ready`)).json()).data;
      assert.equal(body.checks.auth.bootstrapUser, "present");
      // And it is a real account, not just a row: it can log in.
      const login = await fetch(`${second.base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "second-admin", password: "another-long-password-x" }),
      });
      assert.equal(login.status, 200);
    } finally {
      await second.app.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("existing bootstrap passwords remain usable after the character policy changes", async () => {
  await withAuthApp(async ({ app, base }) => {
    const legacyPassword = "😀😁😂😃";
    await app.store.loadUsers();
    const user = app.store.users.get("alice");
    assert.ok(user);
    user.passwordHash = hashPassword(legacyPassword);
    await app.store.saveUsers();
    app.store.config.production = true;
    app.store.config.bootstrapPasswordSource = "file";
    app.store.config.bootstrapPassword = legacyPassword;
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: legacyPassword }),
    });
    assert.equal(login.status, 200);
    const ready = (await (await fetch(`${base}/api/ready`)).json()).data;
    assert.equal(ready.checks.auth.ok, true, "a password policy change must not require a reset");
  });
});

test("local authentication bootstraps from a no-follow password file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-web-bootstrap-secret-"));
  const dataDir = path.join(root, "data");
  const secretFile = path.join(root, "bootstrap-password.txt");
  const password = "file-backed-correct-horse-battery-staple";
  await writeFile(secretFile, `${password}\n`, { mode: 0o600 });
  const app = createWebApiApp({
    dataDir,
    port: 0,
    runtimeMode: "mock",
    authMode: "local",
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPasswordFile: secretFile,
  });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const ready = await fetch(`${base}/api/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).data.checks.auth.bootstrapPasswordSource, "file");

    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password }),
    });
    assert.equal(login.status, 200);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("local authentication readiness rejects a symbolic-link password file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-web-bootstrap-secret-link-"));
  const target = path.join(root, "target.txt");
  const link = path.join(root, "bootstrap-password.txt");
  await writeFile(target, "file-backed-correct-horse-battery-staple\n", { mode: 0o600 });
  await symlink(target, link);
  const app = createWebApiApp({
    dataDir: path.join(root, "data"),
    port: 0,
    runtimeMode: "mock",
    authMode: "local",
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPasswordFile: link,
  });
  const address = await app.listen(0, "127.0.0.1");
  try {
    const ready = await fetch(`http://127.0.0.1:${address.port}/api/ready`);
    assert.equal(ready.status, 503);
    assert.equal((await ready.json()).data.checks.auth.code, "bootstrap_password_file_symlink");
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("production readiness rejects an environment-sourced bootstrap password", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-web-bootstrap-env-"));
  const previousPassword = process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD;
  const previousFile = process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE;
  process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD = "environment-correct-horse-battery-staple";
  delete process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE;
  let app;
  try {
    app = createWebApiApp({
      dataDir: path.join(root, "data"),
      port: 0,
      runtimeMode: "mock",
      allowMockRuntime: true,
      production: true,
      authMode: "local",
      devAuth: false,
      bootstrapUser: "alice",
      publicUrl: "https://science.example.com",
      ...productionReadinessReady,
    });
  } finally {
    if (previousPassword == null) delete process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD;
    else process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD = previousPassword;
    if (previousFile == null) delete process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE;
    else process.env.OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE = previousFile;
  }
  const address = await app.listen(0, "127.0.0.1");
  try {
    const ready = await fetch(`http://127.0.0.1:${address.port}/api/ready`);
    assert.equal(ready.status, 503);
    assert.equal((await ready.json()).data.checks.auth.code, "bootstrap_password_environment_forbidden");
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("readiness rejects invalid production session TTLs", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.auth.ok, false);
      assert.equal(body.checks.auth.code, "session_ttl_invalid");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      sessionTtlMs: 0,
    },
  );
});

test("readiness rejects disabled production security headers", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.security.ok, false);
      assert.equal(body.checks.security.code, "security_headers_disabled");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      securityHeaders: false,
    },
  );
});

test("readiness requires the trusted reverse proxy boundary in production", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.security.ok, false);
      assert.equal(body.checks.security.code, "trusted_proxy_required");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
      trustProxy: false,
    },
  );
});

test("readiness rejects unsafe production CORS origins", async () => {
  const cases = [
    { corsOrigins: ["*"], code: "cors_origin_forbidden" },
    { corsOrigins: ["not a url"], code: "cors_origin_invalid" },
    { corsOrigins: ["https://app.example.com/path"], code: "cors_origin_not_exact" },
    { corsOrigins: ["http://app.example.com"], code: "cors_origin_https_required" },
    { corsOrigins: ["https://localhost:5173"], code: "cors_origin_local_forbidden" },
  ];
  for (const item of cases) {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503);
        const body = (await res.json()).data;
        assert.equal(body.ok, false);
        assert.equal(body.checks.security.ok, false);
        assert.equal(body.checks.security.code, item.code);
      },
      {
        production: true,
        devAuth: false,
        bootstrapUser: "alice",
        bootstrapPassword: "correct horse battery staple",
        publicUrl: "https://science.example.com",
        operatorMetricsToken: "metrics-token-for-production-readiness-tests",
        runtimeMode: "mock",
        allowMockRuntime: true,
        corsOrigins: item.corsOrigins,
      },
    );
  }
});

test("readiness rejects dangerous production shell and approval controls", async () => {
  const cases = [
    { overrides: { allowHostShell: true }, code: "host_shell_enabled" },
    { overrides: { allowDirectShell: true }, code: "direct_shell_enabled" },
    { overrides: { allowPersistentApprovals: true }, code: "persistent_approvals_enabled" },
    { overrides: { allowFullApproval: true }, code: "full_approval_enabled" },
    { overrides: { approvalMode: "full" }, code: "full_approval_enabled" },
  ];
  for (const item of cases) {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503);
        const body = (await res.json()).data;
        assert.equal(body.ok, false);
        assert.equal(body.checks.security.ok, false);
        assert.equal(body.checks.security.code, item.code);
      },
      {
        production: true,
        devAuth: false,
        bootstrapUser: "alice",
        bootstrapPassword: "correct horse battery staple",
        publicUrl: "https://science.example.com",
        runtimeMode: "mock",
        allowMockRuntime: true,
        ...item.overrides,
      },
    );
  }
});

test("readiness requires protected operator metrics in production", async () => {
  const cases = [
    { token: "", code: "operator_metrics_token_missing" },
    { token: "short-token", code: "operator_metrics_token_too_short" },
    { token: " replace-with-a-long-random-scrape-token", code: "operator_metrics_token_invalid" },
    { token: "replace-with-a-long-random-scrape-token", code: "operator_metrics_token_placeholder" },
  ];
  for (const item of cases) {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503);
        const body = (await res.json()).data;
        assert.equal(body.ok, false);
        assert.equal(body.checks.observability.ok, false);
        assert.equal(body.checks.observability.code, item.code);
        if (item.token) assert.equal(JSON.stringify(body.checks.observability).includes(item.token), false);
      },
      {
        production: true,
        devAuth: false,
        bootstrapUser: "alice",
        bootstrapPassword: "correct horse battery staple",
        publicUrl: "https://science.example.com",
        runtimeMode: "mock",
        allowMockRuntime: true,
        ...productionReadinessReady,
        operatorMetricsToken: item.token,
      },
    );
  }
});

test("readiness requires a validated release manifest in production", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const check = (await res.json()).data.checks.release;
      assert.equal(check.ok, false);
      assert.equal(check.code, "release_manifest_missing");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
      releaseManifest: null,
    },
  );
});

test("production readiness accepts a release manifest that matches the deployed kernel", async () => {
  // Two readiness comparisons read the manifest's runtime row, and each had to
  // learn the kernel switch separately. `readinessRelease` had not: it compared
  // a kernel version field the manifest no longer carries, so the expected side
  // was `undefined` while the actual side held a real version — `release_
  // manifest_mismatch` on every deployment, unconditionally, and invisible in
  // dev because the whole block is behind `config.production`.
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      const body = (await res.json()).data;
      assert.equal(body.checks.release.ok, true, `release check: ${JSON.stringify(body.checks.release)}`);
      assert.equal(body.checks.release.code, undefined);
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      backupMode: "external",
      backupExternalAck: true,
      restoreDrillAck: true,
      operatorMetricsToken: "metrics-token-for-production-readiness-tests",
      trustProxy: true,
      ...dshProductionReleaseConfig,
    },
  );
});

test("a manifest from before the kernel change is refused at parse, by name", async () => {
  // Both directions of this used to be tested, because the rollback lever could
  // move the kernel under a manifest that described the other one. The lever is
  // gone and there is one kernel, so only one disagreement is still reachable —
  // and it is the one that matters on an upgrade: a release deployed against a
  // manifest generated before the kernel changed.
  //
  // That manifest carries `opencodeVersion` and no `dshVersion`. The rollback
  // work added a readiness check for exactly this, which turned out to be
  // unreachable: `releaseManifest.mjs` requires the runtime row's kernel keys
  // by name, so the manifest is refused at parse and never reaches the
  // field-by-field comparison. The property survives — the failure names the
  // manifest's shape rather than blaming a version number — and it is checked
  // where it actually happens.
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const check = (await res.json()).data.checks.release;
      assert.equal(check.ok, false);
      assert.equal(check.code, "release_manifest_runtime_fields_invalid");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      backupMode: "external",
      backupExternalAck: true,
      restoreDrillAck: true,
      operatorMetricsToken: "metrics-token-for-production-readiness-tests",
      trustProxy: true,
      ...dshProductionReleaseConfig,
      releaseManifest: {
        ...dshProductionReleaseConfig.releaseManifest,
        runtime: (() => {
          const { dshVersion: _dshVersion, ...withoutDsh } = dshProductionReleaseConfig.releaseManifest.runtime;
          return { ...withoutDsh, opencodeVersion: "1.17.13" };
        })(),
      },
    },
  );
});

test("a DSH release whose kernel version drifts is still caught", async () => {
  // The negative control. Making the check kernel-aware must not make it
  // toothless: a manifest naming one DSH build while the deployment runs
  // another is exactly what this comparison is for, and reporting `dshVersion`
  // by name is what tells an operator which half to fix.
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const check = (await res.json()).data.checks.release;
      assert.equal(check.ok, false);
      assert.equal(check.code, "release_manifest_mismatch");
      assert.equal(check.field, "dshVersion");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      backupMode: "external",
      backupExternalAck: true,
      restoreDrillAck: true,
      operatorMetricsToken: "metrics-token-for-production-readiness-tests",
      trustProxy: true,
      ...dshProductionReleaseConfig,
      dshVersion: "0.1.1-rc.9",
    },
  );
});

test("readiness rejects deployment settings that disagree with the release manifest", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const check = (await res.json()).data.checks.release;
      assert.equal(check.ok, false);
      assert.equal(check.code, "release_manifest_mismatch");
      assert.equal(check.field, "runtimeContainerImage");
      assert.equal(JSON.stringify(check).includes(releaseManifestFixture.runtime.imageId), false);
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
      runtimeContainerImage: "evimed-runtime-dsh:mismatch",
    },
  );
});

test("readiness rejects invalid production resource limits", async () => {
  const baseConfig = {
    production: true,
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPassword: "correct horse battery staple",
    publicUrl: "https://science.example.com",
    runtimeMode: "mock",
    allowMockRuntime: true,
  };
  const cases = [
    { overrides: { maxFileBytes: 0 }, code: "resource_limit_invalid", field: "maxFileBytes" },
    {
      overrides: { maxRunningRuntimes: 0 },
      code: "resource_limit_invalid",
      field: "maxRunningRuntimes",
    },
    {
      overrides: { runtimeQuotaCheckIntervalMs: 0 },
      code: "resource_limit_invalid",
      field: "runtimeQuotaCheckIntervalMs",
    },
    {
      overrides: { maxFileBytes: 2 * 1024, maxProjectBytes: 1024 },
      code: "resource_limit_inconsistent",
      field: "maxFileBytes",
      maximum: "maxProjectBytes",
    },
    {
      overrides: { maxQueuedTasks: 2, maxQueuedTasksPerProject: 3 },
      code: "resource_limit_inconsistent",
      field: "maxQueuedTasksPerProject",
      maximum: "maxQueuedTasks",
    },
    {
      overrides: { maxRunningRuntimes: 1, maxRunningRuntimesPerUser: 2 },
      code: "resource_limit_inconsistent",
      field: "maxRunningRuntimesPerUser",
      maximum: "maxRunningRuntimes",
    },
    {
      overrides: {
        runtimeMode: "kernel",
        runtimeSandboxMode: "docker",
        runtimeNetworkMode: "none",
        runtimeRequireImageLocal: false,
        runtimeCpuLimit: "0",
      },
      code: "resource_limit_invalid",
      field: "runtimeCpuLimit",
    },
    {
      overrides: {
        runtimeMode: "kernel",
        runtimeSandboxMode: "docker",
        runtimeNetworkMode: "none",
        runtimeRequireImageLocal: false,
        runtimeMemoryLimit: "0g",
      },
      code: "resource_limit_invalid",
      field: "runtimeMemoryLimit",
    },
  ];

  for (const item of cases) {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503);
        const body = (await res.json()).data;
        assert.equal(body.ok, false);
        assert.equal(body.checks.resources.ok, false);
        assert.equal(body.checks.resources.code, item.code);
        assert.equal(body.checks.resources.field, item.field);
        if (item.maximum) assert.equal(body.checks.resources.maximum, item.maximum);
      },
      {
        ...baseConfig,
        ...item.overrides,
      },
    );
  }
});

test("production readiness requires the server-held Materials Project key", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const check = (await res.json()).data.checks.scienceConnectors;
      assert.equal(check.ok, false);
      assert.equal(check.code, "materials_project_api_key_missing");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
      materialsProjectApiKey: "",
    },
  );
});

test("controlled production can declare Materials Project unavailable without faking a key", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 200);
      const check = (await res.json()).data.checks.scienceConnectors;
      assert.equal(check.ok, true);
      assert.deepEqual(check, {
        ok: true,
        enabled: 6,
        gateway: "server-managed",
        materialsProjectEnabled: false,
        materialsProjectRequired: false,
        materialsProjectKeySource: "none",
      });
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
      materialsProjectApiKey: "",
      materialsProjectApiKeySource: "none",
      materialsProjectApiKeyError: null,
      requireMaterialsProject: false,
    },
  );
});

test("readiness requires explicit production backup configuration", async () => {
  const baseConfig = {
    production: true,
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPassword: "correct horse battery staple",
    publicUrl: "https://science.example.com",
    runtimeMode: "mock",
    allowMockRuntime: true,
  };

  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.backup.ok, false);
      assert.equal(body.checks.backup.code, "backup_not_configured");
    },
    baseConfig,
  );

  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.backup.ok, false);
      assert.equal(body.checks.backup.code, "backup_external_unconfirmed");
    },
    {
      ...baseConfig,
      backupMode: "external",
      restoreDrillAck: true,
    },
  );

  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.backup.ok, false);
      assert.equal(body.checks.backup.code, "restore_drill_unconfirmed");
    },
    {
      ...baseConfig,
      backupMode: "external",
      backupExternalAck: true,
    },
  );
});

test("readiness validates local production backup settings without exposing paths", async () => {
  const backupParent = await realpath(tmpdir());
  const backupDir = await mkdtemp(path.join(backupParent, "os-web-backups-"));
  await rm(backupDir, { recursive: true, force: true });
  await mkdir(backupDir, { recursive: true });
  const now = new Date().toISOString();
  await writeFile(
    path.join(backupDir, ".open-science-backup-state.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      status: "healthy",
      lastAttemptAt: now,
      lastSuccessAt: now,
      lastDrillAt: now,
      lastArchive: "open-science-data-20260710T000000Z.tar.gz.enc",
      successfulBackups: 1,
      consecutiveFailures: 0,
    })}\n`,
    { mode: 0o600 },
  );
  try {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 200);
        const body = (await res.json()).data;
        assert.equal(body.ok, true);
        assert.equal(body.checks.backup.ok, true);
        assert.equal(body.checks.backup.mode, "local");
        assert.equal(body.checks.backup.retentionDays, 30);
        assert.equal(body.checks.backup.encrypted, true);
        assert.equal(body.checks.backup.schedulerHealthy, true);
        assert.equal(JSON.stringify(body.checks.backup).includes(backupDir), false);
      },
      {
        production: true,
        devAuth: false,
        bootstrapUser: "alice",
        bootstrapPassword: "correct horse battery staple",
        publicUrl: "https://science.example.com",
        runtimeMode: "mock",
        allowMockRuntime: true,
        backupMode: "local",
        operatorMetricsToken: "metrics-token-for-production-readiness-tests",
        backupDir,
        backupRetentionDays: 30,
        backupPassphraseConfigured: true,
        restoreDrillAck: true,
        trustProxy: true,
        requireDurableUsageLedger: false,
        requireInbox: false,
        requireDocumentParser: false,
        ...productionReleaseConfig,
      },
    );
  } finally {
    await rm(backupDir, { recursive: true, force: true });
  }
});

test("a required document parser is ready when it answers healthy, with or without a key", async () => {
  // The parser team's service answers without a key (measured 2026-09-22).
  // Readiness used to refuse a required parser with document_parser_token_missing,
  // so production switched the check off and the parser's health went unwatched.
  const { createServer } = await import("node:http");
  const health = [];
  const parser = createServer((request, response) => {
    health.push({ url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: 200, message: "success", uuid: "u", timestamp: 1, elapsed_ms: 1, data: { status: "healthy", environment: "test" } }));
  });
  await new Promise((resolve) => parser.listen(0, "127.0.0.1", resolve));
  try {
    const documentParserUrl = `http://127.0.0.1:${parser.address().port}`;
    await withApp(async ({ base }) => {
      const check = (await (await fetch(`${base}/api/ready`)).json()).data.checks.documentParser;
      assert.equal(check.ok, true, JSON.stringify(check));
      assert.equal(check.required, true);
      assert.equal(check.status, "healthy");
      assert.equal(check.credential, "none");
      assert.equal("authenticated" in check, false, "no field that reads as \"cannot parse\"");
    }, { requireDocumentParser: true, documentParserUrl, documentParserToken: "" });
    const healthRequests = health.filter((request) => request.url === "/health");
    assert.ok(healthRequests.length >= 1 && healthRequests.every((request) => request.authorization === undefined), "the key is never sent to /health");
  } finally {
    await new Promise((resolve) => parser.close(resolve));
  }
});

test("a parser that is down, refuses the key or has moved its routes is a warning on a green readiness check, with a named cause and a counter", async () => {
  // The service answers /health 200 whatever the key is (2026-10-27), and its outage costs document text only: PDF, Word,
  // slides and workbooks are read from the original bytes. So none of these may fail the platform's readiness.
  const { createServer } = await import("node:http");
  let mode = "good";
  const requests = [];
  const parser = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(request.url === "/health" ? 200 : mode === "key" ? 401 : mode === "route" ? 404 : 400, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: 200, message: "m", uuid: "u", timestamp: 1, elapsed_ms: 1, data: request.url === "/health" ? { status: "healthy" } : { error_code: "x" } }));
  });
  await new Promise((resolve) => parser.listen(0, "127.0.0.1", resolve));
  try {
    const documentParserUrl = `http://127.0.0.1:${parser.address().port}`;
    for (const [next, warning, auth, route] of [["good", undefined, "ok", "ok"], ["key", "source_parser_auth_failed", "rejected", "ok"], ["route", "source_parser_route_missing", "unknown", "missing"]]) {
      mode = next;
      await withApp(async ({ base }) => {
        const check = (await (await fetch(`${base}/api/ready`)).json()).data.checks.documentParser;
        assert.equal(check.ok, true, `${next}: ${JSON.stringify(check)}`);
        assert.equal(check.warning, warning);
        assert.equal(check.state, warning ? "degraded" : "ready");
        assert.deepEqual([check.auth, check.route, check.engine, check.localReader], [auth, route, "engine-a", true]);
        assert.equal(JSON.stringify(check).includes("sk-readiness-secret"), false, "the key is never in a readiness body");
      }, { requireDocumentParser: true, documentParserUrl, documentParserToken: "sk-readiness-secret" });
    }
    assert.ok(requests.includes("POST /api/v1/parse/engine-a/file"), "the probe goes to the configured engine's route");
    // Not configured at all, but required: still green, and says why.
    await withApp(async ({ base }) => {
      const check = (await (await fetch(`${base}/api/ready`)).json()).data.checks.documentParser;
      assert.deepEqual([check.ok, check.state, check.warning], [true, "degraded", "document_parser_unconfigured"]);
    }, { requireDocumentParser: true, documentParserUrl: "", documentParserToken: "" });
  } finally {
    await new Promise((resolve) => parser.close(resolve));
  }
});

test("readiness rejects unsafe local production backup directories", async () => {
  const baseConfig = {
    production: true,
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPassword: "correct horse battery staple",
    publicUrl: "https://science.example.com",
    runtimeMode: "mock",
    allowMockRuntime: true,
    backupMode: "local",
    backupRetentionDays: 30,
    backupPassphraseConfigured: true,
    restoreDrillAck: true,
  };

  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.checks.backup.ok, false);
      assert.equal(body.checks.backup.code, "backup_dir_not_absolute");
    },
    {
      ...baseConfig,
      backupDir: "relative-backups",
    },
  );

  await withApp(
    async ({ app, base }) => {
      app.config.backupDir = path.join(app.config.dataDir, "backups");
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.checks.backup.ok, false);
      assert.equal(body.checks.backup.code, "backup_dir_inside_data_dir");
    },
    {
      ...baseConfig,
      backupDir: "/tmp/open-science-unused-backups",
    },
  );

  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.checks.backup.ok, false);
      assert.equal(body.checks.backup.code, "backup_encryption_missing");
    },
    {
      ...baseConfig,
      backupDir: path.join(tmpdir(), `os-web-backups-${Date.now()}`),
      backupPassphraseConfigured: false,
    },
  );
});

test("readiness fails closed on missing, failed, stale, or symlinked backup scheduler state", async () => {
  const backupDir = await realpath(await mkdtemp(path.join(tmpdir(), "os-web-backup-state-")));
  const stateFile = path.join(backupDir, ".open-science-backup-state.json");
  const targetFile = path.join(backupDir, "state-target.json");
  const baseConfig = {
    production: true,
    devAuth: false,
    bootstrapUser: "alice",
    bootstrapPassword: "correct horse battery staple",
    publicUrl: "https://science.example.com",
    runtimeMode: "mock",
    allowMockRuntime: true,
    backupMode: "local",
    backupDir,
    backupRetentionDays: 30,
    backupPassphraseConfigured: true,
    restoreDrillAck: true,
    backupIntervalSeconds: 60,
    backupHealthGraceSeconds: 60,
  };
  const healthyShape = {
    schemaVersion: 1,
    status: "healthy",
    lastAttemptAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(),
    lastDrillAt: new Date().toISOString(),
    lastArchive: "open-science-data-20260710T000000Z.tar.gz.enc",
    successfulBackups: 1,
    consecutiveFailures: 0,
  };
  const cases = [
    { code: "backup_state_missing", prepare: async () => {} },
    {
      code: "backup_scheduler_unhealthy",
      prepare: async () => writeFile(stateFile, `${JSON.stringify({ ...healthyShape, status: "failed" })}\n`),
    },
    {
      code: "backup_scheduler_stale",
      prepare: async () => writeFile(
        stateFile,
        `${JSON.stringify({ ...healthyShape, lastSuccessAt: "2020-01-01T00:00:00.000Z" })}\n`,
      ),
    },
    {
      code: "backup_state_symlink",
      prepare: async () => {
        await writeFile(targetFile, `${JSON.stringify(healthyShape)}\n`);
        await symlink(targetFile, stateFile);
      },
    },
  ];
  try {
    for (const item of cases) {
      await rm(stateFile, { force: true });
      await rm(targetFile, { force: true });
      await item.prepare();
      await withApp(
        async ({ base }) => {
          const response = await fetch(`${base}/api/ready`);
          assert.equal(response.status, 503);
          const body = (await response.json()).data;
          assert.equal(body.checks.backup.ok, false);
          assert.equal(body.checks.backup.code, item.code);
        },
        baseConfig,
      );
    }
  } finally {
    await rm(backupDir, { recursive: true, force: true });
  }
});

test("readiness rejects production mode without a public URL", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.publicUrl.ok, false);
      assert.equal(body.checks.publicUrl.code, "public_url_missing");
      assert.equal(body.checks.auth.ok, true);
      assert.equal(body.checks.runtime.ok, true);
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      runtimeMode: "mock",
      allowMockRuntime: true,
    },
  );
});

test("readiness rejects production mode with a non-HTTPS public URL", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.publicUrl.ok, false);
      assert.equal(body.checks.publicUrl.code, "public_url_https_required");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "http://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
    },
  );
});

test("readiness rejects production public URLs that are not origins", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.publicUrl.ok, false);
      assert.equal(body.checks.publicUrl.code, "public_url_origin_required");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com/app?from=docs",
      runtimeMode: "mock",
      allowMockRuntime: true,
    },
  );
});

test("readiness rejects mock runtime in production unless explicitly allowed", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.auth.ok, true);
      assert.equal(body.checks.runtime.ok, false);
      assert.equal(body.checks.runtime.code, "runtime_mock_forbidden");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
    },
  );
});

test("readiness allows production mock runtime only with explicit opt-in", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 200);
      const body = (await res.json()).data;
      assert.equal(body.ok, true);
      assert.equal(body.checks.publicUrl.origin, "https://science.example.com");
      assert.equal(body.checks.publicUrl.secure, true);
      assert.equal(body.checks.security.ok, true);
      assert.equal(body.checks.security.production, true);
      assert.equal(body.checks.resources.ok, true);
      assert.equal(body.checks.resources.production, true);
      assert.equal(body.checks.resources.maxConcurrentTasks, 2);
      assert.equal(body.checks.observability.ok, true);
      assert.equal(body.checks.observability.required, true);
      assert.equal(body.checks.observability.mode, "protected");
      assert.equal(body.checks.release.ok, true);
      assert.equal(body.checks.release.tracked, true);
      assert.equal(body.checks.release.releaseId, releaseManifestFixture.app.releaseId);
      assert.equal(body.checks.release.revision, releaseManifestFixture.source.revision.slice(0, 12));
      assert.equal(body.checks.runtime.mode, "mock");
      assert.equal(body.checks.runtime.explicit, true);
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
    },
  );
});

test("readiness accepts exact HTTPS production CORS origins", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 200);
      const body = (await res.json()).data;
      assert.equal(body.ok, true);
      assert.equal(body.checks.security.ok, true);
      assert.equal(body.checks.security.corsOriginCount, 1);
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      corsOrigins: ["https://app.example.com"],
      runtimeMode: "mock",
      allowMockRuntime: true,
      ...productionReadinessReady,
    },
  );
});

test("production readiness rejects direct Docker control without the isolated controller", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.checks.runtime.ok, false);
      assert.equal(body.checks.runtime.code, "runtime_controller_required");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      runtimeControllerMode: "direct",
      allowDirectDockerControl: false,
      runtimeRequireImageLocal: false,
      ...productionReadinessReady,
    },
  );
});

// Image provenance used to be proved through the notebook's kernel check, the
// one readiness check that read the runtime image while the runtime itself was
// mocked. That check went with the notebook (2026-09-19); the runtime's own
// check reads the same image through the same function, so both directions of
// the property are held there.
test("readiness accepts a production Docker runtime whose local image matches the release manifest", async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), "os-web-fake-docker-"));
  try {
    const dockerBin = await fakeDockerBin(tmp);
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        const check = (await res.json()).data.checks.runtime;
        assert.equal(check.ok, true, JSON.stringify(check));
        assert.equal(check.sandboxMode, "docker");
        assert.equal(check.networkMode, "none");
        assert.equal(check.imageLocal, true);
        assert.equal(check.imageVerified, true);
      },
      {
        production: true,
        devAuth: false,
        bootstrapUser: "alice",
        bootstrapPassword: "correct horse battery staple",
        publicUrl: "https://science.example.com",
        runtimeMode: "kernel",
        runtimeSandboxMode: "docker",
        allowDirectDockerControl: true,
        runtimeContainerBin: dockerBin,
        runtimeRequireImageLocal: true,
        ...productionReadinessReady,
      },
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("readiness rejects Docker image metadata that disagrees with the release manifest", async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), "os-web-fake-docker-"));
  const dockerBin = path.join(tmp, "docker-fake");
  await writeFile(
    dockerBin,
    [
      "#!/bin/sh",
      'if [ "$1" = "info" ]; then exit 0; fi',
      // Id | runtime.version | uv.version — the three placeholders the gate
      // asks for, in order. Only the id disagrees with the manifest, so the
      // reported field is unambiguous; a stub that answered a field count the
      // gate no longer asks for would blank the last column instead and fail
      // `runtime_image_metadata_missing` without ever reaching provenance.
      `if [ "$1" = "image" ]; then echo 'sha256:${"f".repeat(64)}|${releaseManifestFixture.runtime.dshVersion}|${releaseManifestFixture.runtime.uvVersion}'; exit 0; fi`,
      "exit 1",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  try {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503);
        const check = (await res.json()).data.checks.runtime;
        assert.equal(check.ok, false);
        assert.equal(check.code, "runtime_image_provenance_mismatch");
        assert.equal(check.field, "imageId");
        assert.equal(JSON.stringify(check).includes("f".repeat(64)), false);
      },
      {
        production: true,
        devAuth: false,
        bootstrapUser: "alice",
        bootstrapPassword: "correct horse battery staple",
        publicUrl: "https://science.example.com",
        runtimeMode: "kernel",
        runtimeSandboxMode: "docker",
        allowDirectDockerControl: true,
        runtimeContainerBin: dockerBin,
        runtimeRequireImageLocal: true,
        ...productionReadinessReady,
      },
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("readiness rejects an unsandboxed kernel runtime, opt-in or not", async () => {
  // The property is the sandbox invariant, and it is stricter than the opt-in
  // that used to gate it. The kernel's EviMed composition lives in the runtime
  // image, so a host-mode deployment would serve a runtime that boots, answers
  // its own health probe and can satisfy nothing. Readiness refuses it whatever
  // `allowUnsandboxedRuntime` says, so both values are exercised: a build that
  // let the opt-in through again would fail here rather than ship.
  for (const allowUnsandboxedRuntime of [false, true]) {
    await withApp(
      async ({ base }) => {
        const res = await fetch(`${base}/api/ready`);
        assert.equal(res.status, 503, `allowUnsandboxedRuntime=${allowUnsandboxedRuntime}`);
        const body = (await res.json()).data;
        assert.equal(body.ok, false);
        assert.equal(body.checks.runtime.ok, false);
        assert.equal(body.checks.runtime.code, "runtime_sandbox_invalid");
      },
      {
        runtimeMode: "kernel",
        dshBin: "/bin/echo",
        runtimeSandboxMode: "host",
        allowUnsandboxedRuntime,
      },
    );
  }
});

test("readiness rejects invalid Docker data volumes and incompatible transports", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      assert.equal((await res.json()).data.checks.runtime.code, "runtime_data_volume_invalid");
    },
    {
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      runtimeContainerBin: "/bin/true",
      runtimeDataVolume: "invalid/volume",
      runtimeTransport: "unix",
      runtimeRequireImageLocal: false,
    },
  );

  // The same property one layer earlier. A data volume is only servable over
  // the unix transport, and readiness used to report that as
  // `runtime_transport_volume_mismatch`. `loadConfig` now accepts no transport
  // but `unix`, so the deployment is refused before a server exists to ask —
  // the readiness branch is unreachable, not gone. Asserted at the layer that
  // owns it so a build that quietly re-accepted TCP still fails here.
  const transportDataDir = await mkdtemp(path.join(tmpdir(), "os-web-transport-"));
  try {
    assert.throws(
      () =>
        createWebApiApp({
          dataDir: transportDataDir,
          port: 0,
          devAuth: true,
          runtimeMode: "kernel",
          runtimeSandboxMode: "docker",
          runtimeContainerBin: "/bin/true",
          runtimeDataVolume: "open-science-data",
          runtimeTransport: "tcp",
          runtimeRequireImageLocal: false,
        }),
      /OPEN_SCIENCE_RUNTIME_TRANSPORT must be "unix"/,
    );
  } finally {
    await rm(transportDataDir, { recursive: true, force: true });
  }
});

test("readiness rejects production docker runtime network egress unless explicitly allowed", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.runtime.ok, false);
      assert.equal(body.checks.runtime.code, "runtime_network_egress_forbidden");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      allowDirectDockerControl: true,
      runtimeNetworkMode: "bridge",
      runtimeRequireImageLocal: false,
    },
  );
});

test("readiness rejects production docker runtime network egress without policy acknowledgement", async () => {
  await withApp(
    async ({ base }) => {
      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.runtime.ok, false);
      assert.equal(body.checks.runtime.code, "runtime_network_egress_policy_unconfirmed");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      allowDirectDockerControl: true,
      runtimeNetworkMode: "bridge",
      allowRuntimeNetworkEgress: true,
      runtimeRequireImageLocal: false,
      ...productionReadinessReady,
    },
  );
});

test("readiness allows production docker runtime network egress with opt-in and policy acknowledgement", async () => {
  await withApp(
    async ({ app, base }) => {
      const docker = path.join(app.config.dataDir, "docker-fake");
      await writeFile(
        docker,
        ["#!/bin/sh", "if [ \"$1\" = \"info\" ]; then echo 26.0.0; exit 0; fi", "exit 1", ""].join("\n"),
        { mode: 0o755 },
      );
      app.config.runtimeContainerBin = docker;

      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 200);
      const body = (await res.json()).data;
      assert.equal(body.ok, true);
      assert.equal(body.checks.runtime.networkMode, "bridge");
      assert.equal(body.checks.runtime.networkEgress, "explicitly_allowed");
      assert.equal(body.checks.runtime.networkPolicy, "acknowledged");
      assert.equal(body.checks.runtime.transport, "unix");
      assert.equal(body.checks.runtime.dataMount, "volume");
    },
    {
      production: true,
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
      publicUrl: "https://science.example.com",
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      allowDirectDockerControl: true,
      runtimeNetworkMode: "bridge",
      allowRuntimeNetworkEgress: true,
      runtimeNetworkEgressPolicyAck: true,
      runtimeDataVolume: "open-science-data",
      runtimeTransport: "unix",
      runtimeRequireImageLocal: false,
      ...productionReadinessReady,
    },
  );
});

test("readiness rejects a docker kernel runtime when the required image is unavailable", async () => {
  await withApp(
    async ({ app, base }) => {
      const docker = path.join(app.config.dataDir, "docker-fake");
      await writeFile(
        docker,
        [
          "#!/bin/sh",
          "if [ \"$1\" = \"info\" ]; then echo 24.0.0; exit 0; fi",
          "if [ \"$1\" = \"image\" ] && [ \"$2\" = \"inspect\" ]; then exit 1; fi",
          "exit 1",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      app.config.runtimeContainerBin = docker;

      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 503);
      const body = (await res.json()).data;
      assert.equal(body.ok, false);
      assert.equal(body.checks.runtime.ok, false);
      assert.equal(body.checks.runtime.code, "runtime_image_unavailable");
    },
    {
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      runtimeContainerImage: "missing-runtime-dsh:latest",
      runtimeRequireImageLocal: true,
    },
  );
});

test("readiness can skip docker image locality checks for lazy-pull deployments", async () => {
  await withApp(
    async ({ app, base }) => {
      const docker = path.join(app.config.dataDir, "docker-fake");
      await writeFile(
        docker,
        [
          "#!/bin/sh",
          "if [ \"$1\" = \"info\" ]; then echo 24.0.0; exit 0; fi",
          "if [ \"$1\" = \"image\" ] && [ \"$2\" = \"inspect\" ]; then exit 1; fi",
          "exit 1",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      app.config.runtimeContainerBin = docker;

      const res = await fetch(`${base}/api/ready`);
      assert.equal(res.status, 200);
      const body = (await res.json()).data;
      assert.equal(body.ok, true);
      assert.equal(body.checks.runtime.ok, true);
      assert.equal(body.checks.runtime.imageCheck, "skipped");
    },
    {
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      runtimeContainerImage: "remote-runtime-dsh:latest",
      runtimeRequireImageLocal: false,
    },
  );
});

test("API requests are rate limited per client address", async () => {
  await withApp(
    async ({ base }) => {
      assert.equal(
        (await fetch(`${base}/api/commands`, { headers: { "X-Forwarded-For": "203.0.113.1" } })).status,
        200,
      );
      assert.equal(
        (await fetch(`${base}/api/commands`, { headers: { "X-Forwarded-For": "203.0.113.2" } })).status,
        200,
      );

      const limited = await fetch(`${base}/api/commands`, {
        headers: { "X-Forwarded-For": "203.0.113.3" },
      });
      assert.equal(limited.status, 429);
      assert.equal((await limited.json()).code, "rate_limited");
      assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    },
    { rateLimitMaxRequests: 2, rateLimitWindowMs: 60_000 },
  );
});

test("disabling business limits exempts verified sessions and commands but retains anonymous admission and CSRF", async () => {
  await withAuthApp(async ({ base }) => {
    const account = await login(base);
    assert.equal(account.res.status, 200);
    for (let i = 0; i < 4; i++) {
      assert.equal((await fetch(`${base}/api/me`, { headers: account.auth })).status, 200);
      assert.equal((await commandWithHeaders(base, "list_dir", {}, account.auth)).res.status, 200);
    }
    assert.equal((await commandWithHeaders(base, "list_dir", {}, { Cookie: account.cookie })).res.status, 403);

    assert.equal((await fetch(`${base}/api/me`)).status, 401);
    const forged = account.cookie.replace(/=.*/, "=sess_invalid");
    assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: forged } })).status, 401);
    const limited = await fetch(`${base}/api/commands`, { headers: { Cookie: forged } });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, "rate_limited");
    assert.equal((await fetch(`${base}/api/me`, { headers: account.auth })).status, 200);
    for (const item of ["/api/ops/metrics", "/api/data-analysis/v1", "/api/agent-memory/v1/status"]) {
      assert.equal((await fetch(`${base}${item}`, { headers: account.auth })).status, 429, item);
    }
    assert.equal((await fetch(`${base}/api/auth/logout`, { method: "POST", headers: account.auth })).status, 200);
    assert.equal((await fetch(`${base}/api/me`, { headers: account.auth })).status, 429);
  }, { businessRateLimitsEnabled: false, rateLimitMaxRequests: 3, commandRateLimitMaxRequests: 1 });
});

test("only the public frontier item GET aliases skip anonymous business read limits", async () => {
  await withAuthApp(async ({ base }) => {
    const paths = ["/api/frontier/items", "/api/frontier/items/one", "/api-dsh/api/frontier/items/", "/api-dsh/api/frontier/items/two"];
    assert.equal((await fetch(`${base}/api/me`)).status, 401);
    // An unconfigured feed still refuses by its own capability policy, even after the IP budget is gone.
    for (const item of paths) {
      const read = await fetch(`${base}${item}`);
      assert.equal(read.status, 404, item);
      assert.equal((await read.json()).code, "frontier_not_enabled", item);
    }
    for (const [method, item] of [["GET", "/api/frontier/prefs"], ["GET", "/api/frontier/items/one/extra"], ["POST", "/api/frontier/items/one"], ["HEAD", "/api/frontier/items"]]) {
      assert.equal((await fetch(`${base}${item}`, { method })).status, 429, `${method} ${item}`);
    }
  }, { businessRateLimitsEnabled: false, rateLimitMaxRequests: 1, frontierEnabled: false });
});

test("disabling business limits keeps the shared login and SMS budget even with a valid session", async () => {
  await withAuthApp(async ({ base }) => {
    const account = await login(base);
    assert.equal(account.res.status, 200);
    const limited = await fetch(`${base}/api/auth/evimed/send-code`, {
      method: "POST", headers: account.auth,
    });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, "auth_rate_limited");
  }, { businessRateLimitsEnabled: false, authRateLimitMaxRequests: 1 });
});

test("trusted proxy rate limits validated forwarded clients independently", async () => {
  await withApp(
    async ({ base }) => {
      const request = (forwarded) =>
        fetch(`${base}/api/commands`, { headers: { "X-Forwarded-For": forwarded } });

      assert.equal((await request("203.0.113.10")).status, 200);
      assert.equal((await request("203.0.113.11")).status, 200);
      assert.equal((await request("203.0.113.10")).status, 429);

      assert.equal((await request("attacker-controlled-a")).status, 200);
      const invalid = await request("attacker-controlled-b");
      assert.equal(invalid.status, 429);
      assert.equal((await invalid.json()).code, "rate_limited");
    },
    { trustProxy: true, rateLimitMaxRequests: 1, rateLimitWindowMs: 60_000 },
  );
});

test("a caller cannot pick its own rate-limit bucket through an appended forwarded chain", async () => {
  // nginx's $proxy_add_x_forwarded_for keeps whatever the browser sent and
  // appends the address it saw; only that last hop is the proxy's word.
  await withApp(
    async ({ base }) => {
      const request = (forwarded) =>
        fetch(`${base}/api/commands`, { headers: { "X-Forwarded-For": forwarded } });

      assert.equal((await request("198.51.100.1, 203.0.113.20")).status, 200);
      const spoofed = await request("198.51.100.2, 203.0.113.20");
      assert.equal(spoofed.status, 429);
      assert.equal((await spoofed.json()).code, "rate_limited");
      assert.equal((await request("198.51.100.1, 203.0.113.21")).status, 200);
    },
    { trustProxy: true, rateLimitMaxRequests: 1, rateLimitWindowMs: 60_000 },
  );
});

test("a two-proxy chain uses its trusted boundary and refuses a short chain", async () => {
  await withApp(
    async ({ base }) => {
      const request = (forwarded) => fetch(`${base}/api/commands`, { headers: { "X-Forwarded-For": forwarded } });
      assert.equal((await request("198.51.100.1, 203.0.113.20, 192.0.2.1")).status, 200);
      assert.equal((await request("198.51.100.2, 203.0.113.20, 192.0.2.1")).status, 429);
      assert.equal((await request("203.0.113.21, 192.0.2.1")).status, 200);
      assert.equal((await request("198.51.100.3")).status, 200);
      assert.equal((await request("198.51.100.4")).status, 429);
    },
    { trustProxy: true, trustedProxyHops: 2, rateLimitMaxRequests: 1, rateLimitWindowMs: 60_000 },
  );
});

test("server-side approval policy is immutable through the hosted command API", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "get_approval_mode");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "approve");

    out = await command(base, "set_approval_mode", { mode: "full" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "approval_mode_managed");

    out = await command(base, "set_approval_mode", { mode: "approve" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "approval_mode_managed");

    out = await command(base, "get_approval_mode");
    assert.equal(out.json.data, "approve");
  });
});

test("hosted users cannot lower an operator-configured approval policy", async () => {
  await withApp(
    async ({ base }) => {
      let out = await command(base, "get_approval_mode");
      assert.equal(out.json.data, "full");

      out = await command(base, "set_approval_mode", { mode: "approve" });
      assert.equal(out.res.status, 403);
      assert.equal(out.json.code, "approval_mode_managed");

      out = await command(base, "get_approval_mode");
      assert.equal(out.json.data, "full");
    },
    { approvalMode: "full", allowFullApproval: true },
  );
});

test("hosted provider and MCP mutation commands fail explicitly", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "configure_opencode", {
      provider: "example",
      apiKey: "browser-key-must-not-be-accepted",
      model: "example/model",
    });
    assert.equal(out.res.status, 501);
    assert.equal(out.json.code, "unsupported_in_web");

    out = await command(base, "remove_config_entry", { kind: "mcp", key: "example" });
    assert.equal(out.res.status, 501);
    assert.equal(out.json.code, "unsupported_in_web");
  });
});

test("hosted tool detection does not expose server-local tools", async () => {
  await withApp(async ({ base }) => {
    const out = await command(base, "detect_tools");
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data, []);
    assert.equal(JSON.stringify(out.json).includes(process.version), false);
  });
});

test("login attempts use a stricter auth rate limit", async () => {
  await withAuthApp(
    async ({ app, base }) => {
      const first = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "wrong-password" }),
      });
      assert.equal(first.status, 401);

      const limited = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "alice", password: "wrong-password" }),
      });
      assert.equal(limited.status, 429);
      assert.equal((await limited.json()).code, "auth_rate_limited");

      const securityLog = await readFile(path.join(app.config.dataDir, ".openscience", "security.jsonl"), "utf8");
      assert.ok(
        securityLog
          .split("\n")
          .filter(Boolean)
          .some((line) => {
            const row = JSON.parse(line);
            return row.action === "auth.login" && row.status === "failed" && row.code === "invalid_credentials";
          }),
      );
    },
    { authRateLimitMaxRequests: 1, authRateLimitWindowMs: 60_000 },
  );
});

test("starting a real kernel runtime unsandboxed is refused, opt-in or not", async () => {
  // Readiness is advisory for an operator; this is the enforcing edge. A run
  // asked for through the command API must not get a host-launched kernel even
  // when readiness was never consulted, and the opt-in that used to buy one no
  // longer buys anything — both values are exercised for that reason.
  for (const allowUnsandboxedRuntime of [false, true]) {
    await withApp(
      async ({ base }) => {
        const out = await command(base, "start_runtime");
        assert.equal(out.res.status, 400, `allowUnsandboxedRuntime=${allowUnsandboxedRuntime}`);
        assert.equal(out.json.code, "invalid_runtime_sandbox");
      },
      {
        runtimeMode: "kernel",
        dshBin: "/bin/echo",
        runtimeSandboxMode: "host",
        allowUnsandboxedRuntime,
      },
    );
  }
});

test("production command API rejects mock runtime startup unless explicitly allowed", async () => {
  await withAuthApp(
    async ({ base }) => {
      const loggedIn = await login(base);
      const out = await commandWithHeaders(base, "start_runtime", {}, loggedIn.auth);
      assert.equal(out.res.status, 503);
      assert.equal(out.json.code, "runtime_mock_forbidden");
    },
    {
      production: true,
      runtimeMode: "mock",
      allowMockRuntime: false,
    },
  );
});

test("production command API rejects runtime egress without policy acknowledgement", async () => {
  await withAuthApp(
    async ({ base }) => {
      const loggedIn = await login(base);
      const out = await commandWithHeaders(base, "start_runtime", {}, loggedIn.auth);
      assert.equal(out.res.status, 403);
      assert.equal(out.json.code, "runtime_network_egress_policy_unconfirmed");
    },
    {
      production: true,
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      allowDirectDockerControl: true,
      runtimeNetworkMode: "bridge",
      allowRuntimeNetworkEgress: true,
      runtimeNetworkEgressPolicyAck: false,
    },
  );
});

test("production command API rejects direct Docker control even when readiness is bypassed", async () => {
  await withAuthApp(
    async ({ base }) => {
      const loggedIn = await login(base);
      const out = await commandWithHeaders(base, "start_runtime", {}, loggedIn.auth);
      assert.equal(out.res.status, 503);
      assert.equal(out.json.code, "runtime_controller_required");
    },
    {
      production: true,
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      runtimeControllerMode: "direct",
      allowDirectDockerControl: false,
      runtimeRequireImageLocal: false,
    },
  );
});

test("command API requests are rate limited per user project and command", async () => {
  await withApp(
    async ({ base }) => {
      let out = await command(base, "list_dir");
      assert.equal(out.res.status, 200);

      out = await command(base, "list_dir");
      assert.equal(out.res.status, 429);
      assert.equal(out.json.code, "command_rate_limited");
    },
    { commandRateLimitMaxRequests: 1, commandRateLimitWindowMs: 60_000 },
  );
});

test("unknown commands share a bounded rate key and do not enter audit logs", async () => {
  await withApp(
    async ({ base }) => {
      const markers = ["PRIVATE_COMMAND_ALPHA", "PRIVATE_COMMAND_BETA", "PRIVATE_COMMAND_GAMMA"];
      for (const marker of markers.slice(0, 2)) {
        const out = await command(base, marker);
        assert.equal(out.res.status, 404);
        assert.equal(out.json.code, "unknown_command");
      }

      const limited = await command(base, markers[2]);
      assert.equal(limited.res.status, 429);
      assert.equal(limited.json.code, "command_rate_limited");

      const logs = await fetch(`${base}/api/logs/audit?limit=20`);
      assert.equal(logs.status, 200);
      const text = await logs.text();
      assert.equal(markers.some((marker) => text.includes(marker)), false);
      const rows = JSON.parse(text).data;
      assert.ok(rows.some((row) => row.action === "command.unknown" && row.error === "unknown_command"));
    },
    { commandRateLimitMaxRequests: 2, commandRateLimitWindowMs: 60_000 },
  );
});

test("public readiness does not disclose the local account count", async () => {
  await withAuthApp(async ({ base }) => {
    const ready = await fetch(`${base}/api/ready`);
    assert.equal(ready.status, 200);
    const auth = (await ready.json()).data.checks.auth;
    assert.equal(auth.ok, true);
    assert.equal(auth.mode, "local");
    assert.equal(Object.hasOwn(auth, "users"), false);
  });
});

test("production auth rejects anonymous requests and accepts login cookies", async () => {
  await withAuthApp(async ({ app, base }) => {
    const anonymous = await fetch(`${base}/api/me`);
    assert.equal(anonymous.status, 401);

    const loggedIn = await login(base);
    assert.equal(loggedIn.res.status, 200);
    assert.ok(loggedIn.cookie.startsWith("os_session="));
    assert.match(loggedIn.csrfToken, /^csrf_/);

    const me = await fetch(`${base}/api/me`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(me.status, 200);
    const body = (await me.json()).data;
    assert.equal(body.user.id, "alice");
    assert.deepEqual(body.tenant, {
      id: "alice",
      model: "individual-account",
      role: "owner",
    });
    assert.equal(body.csrfToken, loggedIn.csrfToken);

    // Where the kernel's own application is served, decided here and not by a
    // build flag: a deployment that serves it serves it from an origin only the
    // server knows. Empty here because this app does not serve it.
    //
    // `sessionView` left on 2026-09-15: one view has existed since the second
    // was retired, and the field was kept for browser bundles older than the
    // server. Nothing has read it on either side since — `rememberRuntimeProfile`
    // deliberately ignores it — so it was a field describing a choice that no
    // longer exists (walk, A5).
    assert.deepEqual(body.runtime, { kernel: "dsh", uiOrigin: "" });
    assert.equal(body.operator, false, "an account the deployment did not name is not offered the ops page");

    const securityLog = await readFile(path.join(app.config.dataDir, ".openscience", "security.jsonl"), "utf8");
    assert.ok(
      securityLog
        .split("\n")
        .filter(Boolean)
        .some((line) => {
          const row = JSON.parse(line);
          return row.action === "auth.login" && row.status === "completed" && row.username === "alice";
        }),
    );
  });
});

test("a browser holding a deleted project's id can still open its account", async () => {
  // A browser remembers its project and sends it on every request, including
  // the one the shell asks before it renders anything. Deleting that project
  // -- from another device, or from this one with the tab still open -- used
  // to make this route 404: the account became unopenable, and logging in
  // again did not help, because the browser sent the same dead id.
  await withAuthApp(async ({ base }) => {
    const loggedIn = await login(base);

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: {
        Cookie: loggedIn.cookie,
        "Content-Type": "application/json",
        "X-Open-Science-CSRF": loggedIn.csrfToken,
      },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);

    const deleted = await fetch(`${base}/api/projects/paper1`, {
      method: "DELETE",
      headers: {
        Cookie: loggedIn.cookie,
        "Content-Type": "application/json",
        "X-Open-Science-CSRF": loggedIn.csrfToken,
      },
      body: JSON.stringify({ confirm: "paper1" }),
    });
    assert.equal(deleted.status, 200);

    const me = await fetch(`${base}/api/me`, {
      headers: { Cookie: loggedIn.cookie, "X-Open-Science-Project": "paper1" },
    });
    assert.equal(me.status, 200);
    // And it says which project it actually selected, so the browser can
    // correct itself rather than keep sending the dead one.
    assert.equal((await me.json()).data.project.id, "default");
  });

  // Every other route still refuses it. The fallback is for the one read the
  // shell cannot recover from, not a licence to silently redirect work into
  // another project.
  await withAuthApp(async ({ base }) => {
    const loggedIn = await login(base);
    const runs = await fetch(`${base}/api/agent-runs`, {
      headers: { Cookie: loggedIn.cookie, "X-Open-Science-Project": "never-existed" },
    });
    assert.equal(runs.status, 404);
    assert.equal((await runs.json()).code, "project_not_found");
  });
});

test("an account that has spent nothing gets zeros, not an error", async () => {
  // The usage log does not exist until the first model call, and a fresh
  // account asking what it has spent must not be told the server broke.
  await withAuthApp(async ({ base }) => {
    const loggedIn = await login(base);
    const response = await fetch(`${base}/api/account/usage`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(response.status, 200);
    const usage = (await response.json()).data;
    assert.equal(usage.calls, 0);
    assert.equal(usage.cost, 0);
    assert.deepEqual(usage.byModel, []);
    assert.ok(Date.parse(usage.since) > 0, "the period it covers is stated even when it is empty");
  });
});

test("this month's usage is the month's, not the last hundred log lines", async () => {
  // The other ledgers are read with a row-capped tail, which is right for
  // "show me recent audit lines" and wrong for a total: a hundred rows is a
  // hundred model calls across every account on the deployment, so a month's
  // spend would come back understated by however much traffic other accounts
  // made — a partial sum presented as a total, which is a number people act on.
  await withAuthApp(async ({ app, base }) => {
    const loggedIn = await login(base);
    const usageFile = path.join(app.config.dataDir, ".openscience", "usage.jsonl");
    await mkdir(path.dirname(usageFile), { recursive: true });
    const line = (userId, cost, index) =>
      JSON.stringify({
        at: new Date(Date.now() - index * 1000).toISOString(),
        resourceType: "model",
        userId,
        projectId: "default",
        model: "deepseek-v4-pro",
        cacheHit: 0,
        cacheMiss: 1000,
        output: 500,
        cost,
        currency: "CNY",
        priced: true,
      });
    // 150 of this account's calls, and 150 of somebody else's interleaved, so
    // a hundred-row tail would see neither all of one nor all of the other.
    const lines = [];
    for (let index = 0; index < 150; index += 1) {
      lines.push(line("alice", 1, index * 2));
      lines.push(line("bob", 7, index * 2 + 1));
    }
    await writeFile(usageFile, `${lines.join("\n")}\n`, "utf8");

    const usage = await (await fetch(`${base}/api/account/usage`, { headers: { Cookie: loggedIn.cookie } })).json();
    assert.equal(usage.data.calls, 150);
    assert.equal(usage.data.cost, 150);
  });
});

test("an account cannot hold more projects than its limit", async () => {
  // A per-project storage quota and a per-user runtime limit bound nothing on
  // their own: an account at either limit can make another project and have
  // another of each.
  await withAuthApp(async ({ base }) => {
    const loggedIn = await login(base);
    const create = (id) =>
      fetch(`${base}/api/projects`, {
        method: "POST",
        headers: {
          Cookie: loggedIn.cookie,
          "Content-Type": "application/json",
          "X-Open-Science-CSRF": loggedIn.csrfToken,
        },
        body: JSON.stringify({ id, name: id }),
      });

    // `default` already exists, so one more reaches the limit of two.
    assert.equal((await create("paper1")).status, 200);
    const refused = await create("paper2");
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).code, "project_limit_reached");

    // Re-creating one that exists is not a new project and is not refused —
    // otherwise an account at its limit could never touch its own projects.
    assert.equal((await create("paper1")).status, 200);
  }, { maxProjectsPerUser: 2 });
});

test("a run is refused before it starts when the account is over its cap", async () => {
  // At dispatch and nowhere else. A cap enforced mid-run abandons a run that
  // has already spent most of what it was going to spend and delivers nothing
  // for it — the one outcome worse than going slightly over.
  await withAuthApp(async ({ app, base }) => {
    const loggedIn = await login(base);
    const usageFile = path.join(app.config.dataDir, ".openscience", "usage.jsonl");
    await mkdir(path.dirname(usageFile), { recursive: true });
    await writeFile(
      usageFile,
      `${JSON.stringify({
        at: new Date().toISOString(),
        resourceType: "model",
        userId: "alice",
        projectId: "default",
        model: "deepseek-v4-pro",
        cacheHit: 0,
        cacheMiss: 1000,
        output: 500,
        cost: 25,
        currency: "CNY",
        priced: true,
      })}\n`,
      "utf8",
    );

    const refused = await fetch(`${base}/api/agent-runs/dispatch`, {
      method: "POST",
      headers: {
        Cookie: loggedIn.cookie,
        "Content-Type": "application/json",
        "X-Open-Science-CSRF": loggedIn.csrfToken,
      },
      body: JSON.stringify({ sessionId: "ses-1", dispatchId: "turn-1", text: "analyze this" }),
    });
    assert.equal(refused.status, 402);
    const body = await refused.json();
    // The window, not just "no credits": a daily cap frees up on its own, a
    // weekly one is a conversation with whoever set it.
    assert.equal(body.code, "credits_daily_limit_reached");
    assert.match(body.error, /25 of 10 CNY used/);
    // And when it frees up, as a number the client can act on.
    assert.ok(Number(refused.headers.get("retry-after")) > 0);
  }, { userDailySpendLimit: 10 });
});

test("no cap configured refuses no dispatch, whatever the account has spent", async () => {
  await withAuthApp(async ({ app, base }) => {
    const loggedIn = await login(base);
    const usageFile = path.join(app.config.dataDir, ".openscience", "usage.jsonl");
    await mkdir(path.dirname(usageFile), { recursive: true });
    await writeFile(
      usageFile,
      `${JSON.stringify({ at: new Date().toISOString(), resourceType: "model", userId: "alice", projectId: "default", model: "deepseek-v4-pro", cacheHit: 0, cacheMiss: 1, output: 1, cost: 10_000, currency: "CNY", priced: true })}\n`,
      "utf8",
    );

    const response = await fetch(`${base}/api/agent-runs/dispatch`, {
      method: "POST",
      headers: {
        Cookie: loggedIn.cookie,
        "Content-Type": "application/json",
        "X-Open-Science-CSRF": loggedIn.csrfToken,
      },
      body: JSON.stringify({ sessionId: "ses-1", dispatchId: "turn-1", text: "analyze this" }),
    });
    // Whatever else this deployment says about the dispatch, it is not a
    // refusal about money.
    assert.notEqual(response.status, 402);
  });
});

test("self-registration can be explicitly disabled by the deployment", async () => {
  await withAuthApp(async ({ base }) => {
    const methods = await (await fetch(`${base}/api/auth/methods`)).json();
    assert.deepEqual(methods.data, { mode: "local", selfRegistration: false });

    const refused = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "correct horse battery staple" }),
    });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, "self_registration_disabled");
  }, { selfRegistrationEnabled: false });
});

test("registering creates the account, signs it in, and gives it its own space", async () => {
  await withAuthApp(async ({ base }) => {
    // The login page asks before it offers the form: a register link that 403s
    // is worse than no link.
    const methods = await (await fetch(`${base}/api/auth/methods`)).json();
    assert.deepEqual(methods.data, { mode: "local", selfRegistration: true });

    const registered = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "another correct horse", name: "Bob" }),
    });
    assert.equal(registered.status, 201);
    const cookie = String(registered.headers.get("set-cookie") ?? "").split(";")[0];
    assert.ok(cookie.startsWith("os_session="), "registration signs the new account in");

    // Its own tenant, and a project nobody else can see.
    const me = await (await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).json();
    assert.equal(me.data.user.id, "bob");
    assert.equal(me.data.tenant.id, "bob");
    assert.equal(me.data.project.id, "default");

    // The name is taken now, and says so rather than overwriting the account.
    const again = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "yet another horse" }),
    });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, "user_exists");
  });
});

test("an account changes its own password with the current one, and signs in with the new one", async () => {
  await withAuthApp(async ({ base }) => {
    const signIn = async (password) => fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password }),
    });
    const login = await signIn("correct horse battery staple");
    assert.equal(login.status, 200);
    const cookie = String(login.headers.get("set-cookie") ?? "").split(";")[0];
    const csrfToken = (await login.json()).data.csrfToken;
    const change = (body, headers = {}) => fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "X-Open-Science-CSRF": csrfToken, ...headers },
      body: JSON.stringify(body),
    });

    // The wrong current password is the same refusal a wrong login gets.
    const wrong = await change({ currentPassword: "not it", newPassword: "a new correct horse" });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, "invalid_credentials");
    // The new one clears the floor registration sets.
    const weak = await change({ currentPassword: "correct horse battery staple", newPassword: "short" });
    assert.equal(weak.status, 400);
    assert.equal((await weak.json()).code, "weak_password");
    // The shell's token, not just the cookie.
    const forged = await change({ currentPassword: "correct horse battery staple", newPassword: "a new correct horse" }, { "X-Open-Science-CSRF": "nope" });
    assert.equal(forged.status, 403);

    const changed = await change({ currentPassword: "correct horse battery staple", newPassword: "a new correct horse" });
    assert.equal(changed.status, 200);
    assert.equal((await signIn("correct horse battery staple")).status, 401);
    assert.equal((await signIn("a new correct horse")).status, 200);
    // The session that made the change is still signed in.
    assert.equal((await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).status, 200);
  });
});

test("six-character passwords work for registration and changes without resetting existing accounts", async () => {
  await withAuthApp(async ({ base }) => {
    const register = (username, password) => fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    for (const [username, password] of [["too-short", "abc12"], ["five-symbols", "😀😁😂😃😄"]]) {
      const response = await register(username, password);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, "weak_password");
    }
    const registered = await register("six-character", "abc123");
    assert.equal(registered.status, 201);
    const cookie = String(registered.headers.get("set-cookie") ?? "").split(";")[0];
    const csrfToken = (await registered.json()).data.csrfToken;
    const changed = await fetch(`${base}/api/auth/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "X-Open-Science-CSRF": csrfToken },
      body: JSON.stringify({ currentPassword: "abc123", newPassword: "xyz789" }),
    });
    assert.equal(changed.status, 200);
    for (const [username, password] of [["six-character", "xyz789"], ["alice", "correct horse battery staple"]]) {
      const login = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(login.status, 200);
    }
  }, { selfRegistrationEnabled: true });
});

test("registration refuses a weak password and a name the store cannot hold", async () => {
  await withAuthApp(async ({ base }) => {
    const weak = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "carol", password: "short" }),
    });
    assert.equal(weak.status, 400);
    assert.equal((await weak.json()).code, "weak_password");

    // `safeId` is what keeps a username from becoming a path segment.
    const unsafe = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "../root", password: "correct horse battery staple" }),
    });
    assert.equal(unsafe.status, 400);
  }, { selfRegistrationEnabled: true });
});

test("registration is closed under OIDC, where the provider owns the account", async () => {
  await withAuthApp(async ({ base }) => {
    const refused = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "dave", password: "correct horse battery staple" }),
    });
    assert.equal(refused.status, 404);
    assert.equal((await refused.json()).code, "auth_method_disabled");
  }, {
    selfRegistrationEnabled: true,
    authMode: "oidc",
    oidcIssuer: "https://issuer.example",
    oidcClientId: "evimed",
    oidcClientSecret: "secret",
    publicUrl: "https://science.example",
  });
});

test("production auth ignores malformed cookie values without internal errors", async () => {
  await withAuthApp(async ({ base }) => {
    let res = await fetch(`${base}/api/me`, {
      headers: { Cookie: "os_session=%E0%A4%A" },
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, "unauthorized");

    const loggedIn = await login(base);
    res = await fetch(`${base}/api/me`, {
      headers: { Cookie: `${loggedIn.cookie}; broken=%E0%A4%A` },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).data.user.id, "alice");
  });
});

test("production user state file rejects symbolic links", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-users-state-symlink-"));
  const outsideUsersFile = path.join(dataDir, "outside-users.json");
  await writeFile(outsideUsersFile, "{\"users\":[]}\n", "utf8");
  await symlink(outsideUsersFile, path.join(dataDir, "users.json"));

  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const loggedIn = await login(running.base);
    assert.equal(loggedIn.res.status, 403);
    assert.equal(loggedIn.json.code, "path_forbidden");
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("production session state file rejects symbolic links", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-sessions-state-symlink-"));
  const stateDir = path.join(dataDir, ".openscience");
  const outsideSessionsFile = path.join(dataDir, "outside-sessions.json");
  await mkdir(stateDir, { recursive: true });
  await writeFile(outsideSessionsFile, "{\"version\":1,\"sessions\":[]}\n", "utf8");
  await symlink(outsideSessionsFile, path.join(stateDir, "sessions.json"));

  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const loggedIn = await login(running.base);
    assert.equal(loggedIn.res.status, 403);
    assert.equal(loggedIn.json.code, "path_forbidden");
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("production sessions persist across server restarts without storing raw cookies", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-sessions-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const loggedIn = await login(running.base);
    assert.equal(loggedIn.res.status, 200);
    const sessionCookieValue = loggedIn.cookie.split("=").slice(1).join("=");
    const sessionFile = running.app.config.sessionsFile;
    const stored = await readFile(sessionFile, "utf8");
    assert.equal(stored.includes(sessionCookieValue), false);
    assert.match(stored, /"idHash":\s*"[a-f0-9]{64}"/);
    await running.app.close();
    running = null;

    running = await startAppWithDataDir(dataDir, { devAuth: false });
    const me = await fetch(`${running.base}/api/me`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(me.status, 200);
    const body = (await me.json()).data;
    assert.equal(body.user.id, "alice");
    assert.equal(body.csrfToken, loggedIn.csrfToken);

    const created = await fetch(`${running.base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("concurrent production logins persist every session across a restart", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-concurrent-sessions-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const sessions = await Promise.all([login(running.base), login(running.base)]);
    assert.ok(sessions.every(({ res }) => res.status === 200));
    assert.notEqual(sessions[0].cookie, sessions[1].cookie);
    const stored = JSON.parse(await readFile(running.app.config.sessionsFile, "utf8"));
    assert.equal(stored.sessions.length, 2);

    await running.app.close();
    running = await startAppWithDataDir(dataDir, { devAuth: false });
    const restored = await Promise.all(
      sessions.map(({ cookie }) => fetch(`${running.base}/api/me`, { headers: { Cookie: cookie } })),
    );
    assert.ok(restored.every(({ status }) => status === 200));
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("production sessions use configured TTL and expire server-side", async () => {
  await withAuthApp(
    async ({ app, base }) => {
      const loggedIn = await login(base);
      assert.equal(loggedIn.res.status, 200);
      assert.match(loggedIn.setCookie, /;\s*Max-Age=1\b/);

      await new Promise((resolve) => setTimeout(resolve, 50));

      const me = await fetch(`${base}/api/me`, { headers: { Cookie: loggedIn.cookie } });
      assert.equal(me.status, 401);
      assert.equal((await me.json()).code, "unauthorized");

      const sessionFile = await readFile(app.config.sessionsFile, "utf8");
      assert.equal(JSON.parse(sessionFile).sessions.length, 0);
    },
    { sessionTtlMs: 20 },
  );
});

test("production logout revokes persisted sessions across restarts", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-session-logout-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const loggedIn = await login(running.base);
    const logout = await fetch(`${running.base}/api/auth/logout`, {
      method: "POST",
      headers: loggedIn.auth,
    });
    assert.equal(logout.status, 200);

    let me = await fetch(`${running.base}/api/me`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(me.status, 401);
    await running.app.close();
    running = null;

    running = await startAppWithDataDir(dataDir, { devAuth: false });
    me = await fetch(`${running.base}/api/me`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(me.status, 401);
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("production auth requires CSRF tokens for cookie-backed writes", async () => {
  await withAuthApp(async ({ base }) => {
    const loggedIn = await login(base);

    const missing = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: loggedIn.cookie },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(missing.status, 403);
    assert.equal((await missing.json()).code, "csrf_required");

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);
  });
});

test("login cookies are secure when the configured public URL is HTTPS", async () => {
  await withAuthApp(
    async ({ base }) => {
      const loggedIn = await login(base);
      assert.equal(loggedIn.res.status, 200);
      assert.match(loggedIn.setCookie, /;\s*Secure\b/);
    },
    { publicUrl: "https://science.example.com" },
  );
});

test("cors preflight allows the hosted project header", async () => {
  await withApp(async ({ base }) => {
    const res = await fetch(`${base}/api/commands/list_dir`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-open-science-project,x-open-science-csrf",
      },
    });

    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:5173");
    assert.match(res.headers.get("access-control-allow-headers") ?? "", /X-Open-Science-Project/);
    assert.match(res.headers.get("access-control-allow-headers") ?? "", /X-Open-Science-CSRF/);
  });
});

test("production cors does not reflect unconfigured origins for session APIs", async () => {
  await withAuthApp(
    async ({ base }) => {
      const loggedIn = await login(base);
      const me = await fetch(`${base}/api/me`, {
        headers: {
          Cookie: loggedIn.cookie,
          Origin: "https://evil.example",
        },
      });

      assert.equal(me.status, 200);
      assert.equal(me.headers.get("access-control-allow-origin"), null);
      assert.equal(me.headers.get("access-control-allow-credentials"), null);
    },
    { production: true, publicUrl: "https://science.example.com" },
  );
});

test("production cors allows public and explicitly configured origins", async () => {
  await withAuthApp(
    async ({ base }) => {
      let res = await fetch(`${base}/api/commands/list_dir`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://science.example.com",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,x-open-science-project,x-open-science-csrf",
        },
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-allow-origin"), "https://science.example.com");
      assert.equal(res.headers.get("access-control-allow-credentials"), "true");

      res = await fetch(`${base}/api/commands/list_dir`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://app.example.com",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,x-open-science-project,x-open-science-csrf",
        },
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-allow-origin"), "https://app.example.com");
      assert.equal(res.headers.get("access-control-allow-credentials"), "true");
    },
    {
      production: true,
      publicUrl: "https://science.example.com",
      corsOrigins: ["https://app.example.com"],
    },
  );
});

test("projects isolate workspace files for the same user", async () => {
  await withAuthApp(async ({ base }) => {
    const { auth } = await login(base);

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);

    const alpha = { ...auth, "X-Open-Science-Project": "paper1" };
    let out = await commandWithHeaders(base, "write_workspace_file", {
      path: "report.md",
      content: "paper project",
    }, alpha);
    assert.equal(out.res.status, 200);

    out = await commandWithHeaders(base, "list_dir", {}, alpha);
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data.map((entry) => entry.name), ["report.md"]);

    out = await commandWithHeaders(base, "list_dir", {}, auth);
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data.map((entry) => entry.name), []);
  });
});

test("hosted example installation copies the real bundled dataset without overwriting edits", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "install_example", { name: "climate-trends" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "climate-trends");

    out = await command(base, "read_artifact", { path: "climate-trends/README.md" });
    assert.equal(out.res.status, 200);
    assert.match(out.json.data.data, /NASA GISS Surface Temperature Analysis/);
    assert.doesNotMatch(out.json.data.data, /Server-side example placeholder/);

    out = await command(base, "read_artifact", {
      path: "climate-trends/data/gistemp_global_means.csv",
    });
    assert.equal(out.res.status, 200);
    assert.match(out.json.data.data, /^Land-Ocean: Global Means\nYear,Jan,Feb/m);

    out = await command(base, "write_workspace_file", {
      path: "climate-trends/README.md",
      content: "user edited",
    });
    assert.equal(out.res.status, 200);
    out = await command(base, "install_example", { name: "climate-trends" });
    assert.equal(out.res.status, 200);
    out = await command(base, "read_artifact", { path: "climate-trends/README.md" });
    assert.equal(out.json.data.data, "user edited");

    out = await command(base, "install_example", { name: "unknown-example" });
    assert.equal(out.res.status, 404);
    assert.equal(out.json.code, "example_not_found");
  });
});

test("hosted example installation obeys the project storage quota", async () => {
  await withQuotaApp(async ({ base }) => {
    const out = await command(base, "install_example", { name: "climate-trends" });
    assert.equal(out.res.status, 413);
    assert.equal(out.json.code, "project_quota_exceeded");
  });
});

test("non-default projects must be created before use", async () => {
  await withAuthApp(async ({ base }) => {
    const { auth } = await login(base);
    const headers = { ...auth, "X-Open-Science-Project": "ghost" };

    let out = await commandWithHeaders(base, "list_dir", {}, headers);
    assert.equal(out.res.status, 404);
    assert.equal(out.json.code, "project_not_found");

    const proxied = await fetch(`${base}/api/runtime/sessions`, { method: "POST", headers, body: "{}" });
    assert.equal(proxied.status, 404);
    assert.equal((await proxied.json()).code, "project_not_found");

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ id: "ghost", name: "Ghost Project" }),
    });
    assert.equal(created.status, 200);

    out = await commandWithHeaders(base, "list_dir", {}, headers);
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data, []);
  });
});

test("write APIs validate the selected project before reading large bodies", async () => {
  await withAuthApp(
    async ({ base }) => {
      const { auth } = await login(base);
      const ghost = { ...auth, "X-Open-Science-Project": "ghost" };
      const largeData = "x".repeat(9_000);

      let res = await fetch(`${base}/api/commands/upload_file`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...ghost },
        body: JSON.stringify({
          filename: "large-command.bin",
          data: largeData,
        }),
      });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).code, "project_not_found");

      res = await fetch(`${base}/api/files/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...ghost },
        body: JSON.stringify({
          filename: "large-direct.bin",
          data: largeData,
        }),
      });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).code, "project_not_found");

      res = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...ghost },
        body: JSON.stringify({
          command: "upload_file",
          args: {
            filename: "large-task.bin",
            data: largeData,
          },
        }),
      });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).code, "project_not_found");
    },
    { maxJsonBytes: 512, maxFileBytes: 64 },
  );
});

test("project export returns a scoped archive without host paths", async () => {
  await withAuthApp(async ({ app, base }) => {
    const { auth } = await login(base);
    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);

    const projectHeaders = { ...auth, "X-Open-Science-Project": "paper1" };
    const written = await commandWithHeaders(base, "write_workspace_file", {
      path: "report.md",
      content: "paper project",
    }, projectHeaders);
    assert.equal(written.res.status, 200);

    const exported = await fetch(`${base}/api/projects/paper1/export`, { headers: auth });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-type") ?? "", /application\/gzip/);
    assert.match(exported.headers.get("content-disposition") ?? "", /evimed-project-paper1\.tar\.gz/);

    const archive = gunzipSync(Buffer.from(await exported.arrayBuffer()));
    const names = tarEntryNames(archive);
    assert.ok(names.includes("project.json"));
    assert.ok(names.includes("workspace/report.md"));
    assert.equal(names.some((name) => name.includes(app.config.dataDir)), false);
    assert.equal(archive.toString("utf8").includes(app.config.dataDir), false);
  });
});

test("account export returns only the current user's scoped projects", async () => {
  await withAuthApp(async ({ app, base }) => {
    const alice = await login(base);
    await app.store.createUser("bob", "another correct password", "Bob");
    const bob = await login(base, "bob", "another correct password");

    let out = await commandWithHeaders(base, "write_workspace_file", {
      path: "alice.md",
      content: "alice default",
    }, alice.auth);
    assert.equal(out.res.status, 200);

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...alice.auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);
    out = await commandWithHeaders(base, "write_workspace_file", {
      path: "report.md",
      content: "paper project",
    }, { ...alice.auth, "X-Open-Science-Project": "paper1" });
    assert.equal(out.res.status, 200);

    out = await commandWithHeaders(base, "write_workspace_file", {
      path: "bob-only.md",
      content: "bob project",
    }, bob.auth);
    assert.equal(out.res.status, 200);

    const exported = await fetch(`${base}/api/account/export`, { headers: alice.auth });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-type") ?? "", /application\/gzip/);
    assert.match(exported.headers.get("content-disposition") ?? "", /evimed-account-alice\.tar\.gz/);

    const archive = gunzipSync(Buffer.from(await exported.arrayBuffer()));
    const entries = tarEntries(archive);
    const names = [...entries.keys()];
    assert.ok(names.includes("account.json"));
    assert.ok(names.includes("projects/default/project.json"));
    assert.ok(names.includes("projects/default/workspace/alice.md"));
    assert.ok(names.includes("projects/paper1/workspace/report.md"));
    assert.equal(names.some((name) => name.includes("bob")), false);
    assert.equal(archive.toString("utf8").includes("bob-only"), false);
    assert.equal(archive.toString("utf8").includes(app.config.dataDir), false);

    const account = JSON.parse(entries.get("account.json").toString("utf8"));
    assert.equal(account.user.id, "alice");
    assert.deepEqual(
      account.projects.map((project) => project.id).sort(),
      ["default", "paper1"],
    );
    const accountJson = JSON.stringify(account);
    assert.equal(accountJson.includes("passwordHash"), false);
    assert.equal(accountJson.includes("csrf"), false);
    assert.equal(accountJson.includes("sess_"), false);
  });
});

test("LG6 account export after source erasure carries every scrubbed ledger segment", async () => {
  await withAuthApp(async ({ app, base }) => {
    const { auth } = await login(base);
    const user = await app.store.userById("alice");
    const project = await app.store.projectFor(user, "paper1", "Paper 1");
    const store = app.agentRuns;
    store.ledgerRotationEnabled = true;
    store.maxBytes = 4096;
    const run = (await store.reserveRun(project, {
      sessionId: "erased-export", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null,
    }, { question: "Private export question" })).run;
    await store.finishInternal(project, run.id, { status: "succeeded", artifacts: ["report.md"] });
    await writeFile(path.join(project.workspaceDir, "report.md"), "Retained report");
    // Use the real writer to rotate source-bearing notices into continuations.
    for (let index = 0; index < 24; index++) {
      await store.appendQualityNotices(project, run.id, [`Private export notice ${index}: ${"x".repeat(900)}`]);
    }
    const segments = (await fsp.readdir(project.metaDir)).filter(name => /^runs(?:\.\d{6})?\.jsonl$/.test(name)).sort();
    assert.ok(segments.length >= 3, "the erasure and archive must cross multiple real rotations");
    await store.removeConversationSource(project, [run.sessionId]);
    const exported = await fetch(`${base}/api/account/export`, { headers: auth });
    assert.equal(exported.status, 200);
    const archive = gunzipSync(Buffer.from(await exported.arrayBuffer()));
    const entries = tarEntries(archive);
    const events = [];
    const manifest = JSON.parse(entries.get("account.json").toString("utf8")).archive;
    assert.match(manifest.id, /^[a-f0-9]{32}$/);
    for (const segment of segments) {
      const name = `projects/paper1/.openscience/${segment}`;
      const bytes = entries.get(name);
      assert.ok(bytes, `missing erased segment ${segment}`);
      assert.deepEqual(bytes, await readFile(path.join(project.metaDir, segment)), "export preserves scrubbed bytes");
      assert.ok(manifest.files.some(file => file.path === name && file.bytes === bytes.length));
      events.push(...bytes.toString("utf8").split("\n").filter(Boolean).map(JSON.parse));
    }
    assert.doesNotMatch(archive.toString("utf8"), /Private export/);
    assert.equal(events.filter(event => event.deleted === true).length, 1);
    assert.deepEqual(events.find(event => event.event === "finished").artifacts, ["report.md"]);
    assert.equal(entries.get("projects/paper1/workspace/report.md")?.toString("utf8"), "Retained report");
    const audit = path.join(app.config.dataDir, ".openscience", "security.jsonl");
    let receipts;
    for (let attempt = 0; attempt < 50; attempt++) {
      receipts = (await readFile(audit, "utf8")).trim().split("\n").map(JSON.parse);
      if (receipts.some(row => row.action === "account.export")) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const rotations = receipts.filter(row => row.action === "run_ledger.rotate").map(row => JSON.parse(row.detail));
    assert.equal(rotations.length, segments.length - 1);
    assert.deepEqual(rotations.map(row => row.opened.name), segments.filter(name => name !== "runs.jsonl"));
    const auditExport = receipts.find(row => row.action === "account.export");
    assert.equal(auditExport?.status, "completed");
    assert.equal(JSON.parse(auditExport.detail).id, manifest.id);
  });
});

for (const scope of ["project", "account"]) {
  test(`${scope} export preserves customer history and skips native runtime installations and credentials`, async () => {
    await withAuthApp(async ({ app, base }) => {
      const { auth } = await login(base);
      const user = await app.store.userById("alice");
      const project = await app.store.projectFor(user, "paper1", "Paper 1");
      const historyRoot = "runtime/container-runtime/dsh-home/sessions";
      const customerFiles = {
        "workspace/report.md": "customer research report",
        "workspace/artifacts/evidence.json": '{"claim":"customer evidence"}',
        "workspace/knowledge-base/source.md": "customer knowledge source",
        ".openscience/runs.jsonl": '{"id":"customer-run","sessionId":"native-session"}\n',
        ".openscience/runs.000001.jsonl": '{"id":"customer-run","event":"notice","deleted":true}\n',
        ".openscience/runs.000002.jsonl": '{"id":"customer-second-run","sessionId":"second-session"}\n',
        ".openscience/provenance.jsonl": '{"id":"customer-provenance"}\n',
        ".openscience/provenance.jsonl.1": '{"id":"earlier-provenance"}\n',
        ".openscience/research-sessions.json": '{"version":1,"sessions":[]}',
        ".openscience/tasks.jsonl": '{"id":"customer-task"}\n',
        [`${historyRoot}/native-session/session.json`]: '{"id":"native-session"}',
        [`${historyRoot}/native-session/events.jsonl`]: '{"message":"customer first turn"}\n{"message":"customer second turn"}\n',
      };
      const internalFiles = [
        "runtime/container-runtime/dsh-home/.credentials.yaml",
        "runtime/container-runtime/dsh-home/evimed-workload.token",
        "runtime/container-runtime/dsh-home/control-plane-patch.yml",
        "runtime/container-runtime/dsh-home/profiles/evimed-runtime/package.json",
        "runtime/container-runtime/dsh-home/profiles/evimed-runtime/browser-auth-seed",
        "runtime/container-runtime/dsh-home/profiles/evimed-runtime/browser-password",
        "runtime/container-runtime/xdg-config/provider-api-key",
        "runtime/container-runtime/xdg-data/cache.bin",
        "runtime/container-runtime/home/.env",
        "runtime/container-runtime/control/dsh.sock",
        ".openscience/runs.000001.jsonl.tmp",
        ".openscience/runs.00001.jsonl",
        ".openscience/runs.0000001.jsonl",
        ".openscience/runtime-state.json",
        ".openscience/private-api-key",
        "provider-api-key",
      ];
      for (const [relative, content] of Object.entries(customerFiles)) {
        const file = path.join(project.rootDir, relative);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, content);
      }
      for (const relative of internalFiles) {
        const file = path.join(project.rootDir, relative);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "fake-internal-credential-do-not-export".repeat(1000));
      }
      // Native DSH profiles link image-owned package roots, absent on the host.
      await symlink("/opt/evimed/dsh-seed/profiles/evimed-runtime/node_modules",
        path.join(project.runtimeDir, "container-runtime/dsh-home/profiles/evimed-runtime/node_modules"));
      await symlink("/opt/evimed/dsh-seed/node_modules",
        path.join(project.runtimeDir, "container-runtime/dsh-home/node_modules"));
      await writeFile(path.join(user.rootDir, "account-private-key"), "fake-account-credential-do-not-export");

      const route = scope === "project" ? "/api/projects/paper1/export" : "/api/account/export";
      const exported = await fetch(`${base}${route}`, { headers: auth });
      assert.equal(exported.status, 200);
      const archive = gunzipSync(Buffer.from(await exported.arrayBuffer()));
      const entries = tarEntries(archive);
      const prefix = scope === "project" ? "" : "projects/paper1/";
      assert.ok(entries.has(`${prefix}project.json`));
      for (const [relative, content] of Object.entries(customerFiles)) {
        assert.equal(entries.get(`${prefix}${relative}`)?.toString("utf8"), content, relative);
      }
      for (const relative of internalFiles) assert.equal(entries.has(`${prefix}${relative}`), false, relative);
      assert.equal([...entries.keys()].some((name) => name.includes("node_modules") || name.includes("/profiles/")), false);
      assert.equal(archive.includes(Buffer.from("fake-internal-credential-do-not-export")), false);
      assert.equal(archive.includes(Buffer.from("fake-account-credential-do-not-export")), false);
    });
  });

  test(`${scope} export rejects symbolic links in customer content and history ancestors`, async () => {
    await withAuthApp(async ({ app, base }) => {
      const { auth } = await login(base);
      const user = await app.store.userById("alice");
      const project = await app.store.projectFor(user, "paper1", "Paper 1");
      const outside = path.join(app.config.dataDir, "outside-export");
      await mkdir(outside);
      await writeFile(path.join(outside, "secret.txt"), "outside-scope");
      const route = scope === "project" ? "/api/projects/paper1/export" : "/api/account/export";
      for (const relative of [
        "workspace/linked-source",
        ".openscience/provenance.jsonl",
        "runtime/container-runtime",
        "runtime/container-runtime/dsh-home",
        "runtime/container-runtime/dsh-home/sessions",
        "runtime/container-runtime/dsh-home/sessions/native-session/linked-message",
      ]) {
        const link = path.join(project.rootDir, relative);
        await mkdir(path.dirname(link), { recursive: true });
        await symlink(outside, link);
        const exported = await fetch(`${base}${route}`, { headers: auth });
        assert.equal(exported.status, 403, relative);
        assert.equal((await exported.json()).code, "path_forbidden", relative);
        await rm(link);
      }
    });
  });

  test(`${scope} export rejects a customer directory replaced by a symbolic link during collection`, async (t) => {
    await withAuthApp(async ({ app, base }) => {
      const { auth } = await login(base);
      const user = await app.store.userById("alice");
      const project = await app.store.projectFor(user, "paper1", "Paper 1");
      const source = path.join(project.workspaceDir, "race-source");
      const outside = path.join(app.config.dataDir, "outside-race");
      await mkdir(source);
      await mkdir(outside);
      await writeFile(path.join(outside, "secret.txt"), "outside-scope");
      const originalLstat = fsp.lstat;
      let replaced = false;
      t.mock.method(fsp, "lstat", async (target, ...args) => {
        const stat = await originalLstat(target, ...args);
        if (!replaced && String(target).endsWith("/race-source")) {
          replaced = true;
          await rename(source, path.join(app.config.dataDir, "moved-source"));
          await symlink(outside, source);
        }
        return stat;
      });
      const route = scope === "project" ? "/api/projects/paper1/export" : "/api/account/export";
      const exported = await fetch(`${base}${route}`, { headers: auth });
      assert.equal(replaced, true);
      assert.equal(exported.status, 403);
      assert.equal((await exported.json()).code, "path_forbidden");
    });
  });

  test(`${scope} export limits count customer data without counting excluded runtime files`, async () => {
    await withAuthApp(async ({ app, base }) => {
      const { auth } = await login(base);
      const user = await app.store.userById("alice");
      const project = await app.store.projectFor(user, "paper1", "Paper 1");
      await writeFile(path.join(project.workspaceDir, "report.md"), "customer report");
      const dependencies = path.join(project.runtimeDir, "container-runtime/dsh-home/profiles/evimed-runtime/node_modules");
      await mkdir(dependencies, { recursive: true });
      for (let index = 0; index < 25; index += 1) {
        await writeFile(path.join(dependencies, `${index}.js`), "x".repeat(8192));
      }
      const route = scope === "project" ? "/api/projects/paper1/export" : "/api/account/export";
      const exported = await fetch(`${base}${route}`, { headers: auth });
      assert.equal(exported.status, 200);
      const entries = tarEntries(gunzipSync(Buffer.from(await exported.arrayBuffer())));
      const prefix = scope === "project" ? "" : "projects/paper1/";
      assert.equal(entries.get(`${prefix}workspace/report.md`)?.toString("utf8"), "customer report");
      assert.ok(entries.size <= 20);
    }, { maxArchiveEntries: 20, maxArchiveBytes: 4096 });
  });
}

test("account export counts generated account metadata against the entry limit", async () => {
  await withAuthApp(async ({ base }) => {
    const { auth } = await login(base);
    const exported = await fetch(`${base}/api/account/export`, { headers: auth });
    assert.equal(exported.status, 413);
    assert.equal((await exported.json()).code, "archive_too_large");
  }, { maxArchiveEntries: 6 });
});

test("account export omits project directories absent from the owner's project list", async () => {
  await withAuthApp(async ({ app, base }) => {
    const { auth } = await login(base);
    const user = await app.store.userById("alice");
    const selected = await app.store.projectFor(user, "default", "Default Project");
    const unlisted = await app.store.projectFor(user, "unlisted", "Unlisted");
    await writeFile(path.join(selected.workspaceDir, "report.md"), "selected research");
    await writeFile(path.join(unlisted.workspaceDir, "report.md"), "unlisted research");
    app.store.listProjects = async () => [{ id: selected.id, name: selected.name }];
    const exported = await fetch(`${base}/api/account/export`, { headers: auth });
    assert.equal(exported.status, 200);
    const entries = tarEntries(gunzipSync(Buffer.from(await exported.arrayBuffer())));
    assert.equal(entries.get("projects/default/workspace/report.md")?.toString("utf8"), "selected research");
    assert.equal([...entries.keys()].some((name) => name.startsWith("projects/unlisted/")), false);
  });
});

test("project and account exports enforce archive entry limits", async () => {
  await withAuthApp(
    async ({ base }) => {
      const { auth } = await login(base);
      const created = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
      });
      assert.equal(created.status, 200);

      const written = await commandWithHeaders(base, "write_workspace_file", {
        path: "report.md",
        content: "paper project",
      }, { ...auth, "X-Open-Science-Project": "paper1" });
      assert.equal(written.res.status, 200);

      let exported = await fetch(`${base}/api/projects/paper1/export`, { headers: auth });
      assert.equal(exported.status, 413);
      assert.equal((await exported.json()).code, "archive_too_large");

      exported = await fetch(`${base}/api/account/export`, { headers: auth });
      assert.equal(exported.status, 413);
      assert.equal((await exported.json()).code, "archive_too_large");
    },
    { maxArchiveEntries: 2 },
  );
});

test("project and account exports enforce archive byte limits", async () => {
  await withAuthApp(
    async ({ base }) => {
      const { auth } = await login(base);
      const created = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
      });
      assert.equal(created.status, 200);

      let exported = await fetch(`${base}/api/projects/paper1/export`, { headers: auth });
      assert.equal(exported.status, 413);
      assert.equal((await exported.json()).code, "archive_too_large");

      exported = await fetch(`${base}/api/account/export`, { headers: auth });
      assert.equal(exported.status, 413);
      assert.equal((await exported.json()).code, "archive_too_large");
    },
    { maxArchiveBytes: 1 },
  );
});

test("project deletion requires confirmation, protects default, and removes project data", async () => {
  await withAuthApp(async ({ base }) => {
    const { auth } = await login(base);
    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);

    const projectHeaders = { ...auth, "X-Open-Science-Project": "paper1" };
    let out = await commandWithHeaders(base, "write_workspace_file", {
      path: "report.md",
      content: "paper project",
    }, projectHeaders);
    assert.equal(out.res.status, 200);

    let deleted = await fetch(`${base}/api/projects/default`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ confirm: "default" }),
    });
    assert.equal(deleted.status, 400);
    assert.equal((await deleted.json()).code, "default_project_protected");

    deleted = await fetch(`${base}/api/projects/paper1`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ confirm: "wrong" }),
    });
    assert.equal(deleted.status, 400);
    assert.equal((await deleted.json()).code, "delete_confirmation_required");

    deleted = await fetch(`${base}/api/projects/paper1`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ confirm: "paper1" }),
    });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).data.id, "paper1");

    const projects = await fetch(`${base}/api/projects`, { headers: auth });
    assert.equal(projects.status, 200);
    assert.equal((await projects.json()).data.some((project) => project.id === "paper1"), false);

    out = await commandWithHeaders(base, "list_dir", {}, projectHeaders);
    assert.equal(out.res.status, 404);
    assert.equal(out.json.code, "project_not_found");
  });
});

test("account deletion requires confirmation and password, stops runtimes, and removes account data", async () => {
  await withAuthApp(async ({ app, base }) => {
    const loggedIn = await login(base);
    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);
    let out = await commandWithHeaders(base, "write_workspace_file", {
      path: "report.md",
      content: "paper project",
    }, { ...loggedIn.auth, "X-Open-Science-Project": "paper1" });
    assert.equal(out.res.status, 200);

    out = await commandWithHeaders(base, "start_runtime", {}, loggedIn.auth);
    assert.equal(out.res.status, 200);
    assert.equal(app.runtimeManager.statsAll().running, 1);

    let deleted = await fetch(`${base}/api/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ confirm: "wrong", password: "correct horse battery staple" }),
    });
    assert.equal(deleted.status, 400);
    assert.equal((await deleted.json()).code, "account_delete_confirmation_required");

    deleted = await fetch(`${base}/api/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ confirm: "alice", password: "wrong password" }),
    });
    assert.equal(deleted.status, 403);
    assert.equal((await deleted.json()).code, "invalid_password");

    deleted = await fetch(`${base}/api/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ confirm: "alice", password: "correct horse battery staple" }),
    });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).data.id, "alice");
    assert.equal(app.runtimeManager.statsAll().running, 0);

    await assert.rejects(
      () => readFile(path.join(app.config.dataDir, "users", "alice", "projects", "paper1", "workspace", "report.md"), "utf8"),
      (err) => err?.code === "ENOENT",
    );

    const me = await fetch(`${base}/api/me`, { headers: loggedIn.auth });
    assert.equal(me.status, 401);
    assert.equal((await me.json()).code, "unauthorized");

    const relogin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        password: "correct horse battery staple",
      }),
    });
    assert.equal(relogin.status, 401);
    assert.equal((await relogin.json()).code, "invalid_credentials");
  });
});

test("deleted bootstrap accounts are not recreated after server restart", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-account-delete-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const loggedIn = await login(running.base);
    const deleted = await fetch(`${running.base}/api/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...loggedIn.auth },
      body: JSON.stringify({ confirm: "alice", password: "correct horse battery staple" }),
    });
    assert.equal(deleted.status, 200);
    await running.app.close();
    running = null;

    running = await startAppWithDataDir(dataDir, {
      devAuth: false,
      bootstrapUser: "alice",
      bootstrapPassword: "correct horse battery staple",
    });
    const ready = await fetch(`${running.base}/api/ready`);
    assert.equal(ready.status, 503);
    assert.equal((await ready.json()).data.checks.auth.code, "no_login_users");

    const relogin = await fetch(`${running.base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        password: "correct horse battery staple",
      }),
    });
    assert.equal(relogin.status, 401);
    assert.equal((await relogin.json()).code, "invalid_credentials");
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("project deletion rejects projects with active tasks", async () => {
  await withPausedTaskApp(async ({ base }) => {
    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "paper1", name: "Paper 1" }),
    });
    assert.equal(created.status, 200);

    const task = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Open-Science-Project": "paper1" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "queued.md", content: "queued" },
      }),
    });
    assert.equal(task.status, 202);
    assert.equal((await task.json()).data.status, "queued");

    const deleted = await fetch(`${base}/api/projects/paper1`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "paper1" }),
    });
    assert.equal(deleted.status, 409);
    assert.equal((await deleted.json()).code, "project_busy");
  });
});

test("account deletion rejects accounts with active tasks", async () => {
  await withPausedTaskApp(async ({ base }) => {
    const task = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "queued.md", content: "queued" },
      }),
    });
    assert.equal(task.status, 202);
    assert.equal((await task.json()).data.status, "queued");

    const deleted = await fetch(`${base}/api/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "dev" }),
    });
    assert.equal(deleted.status, 409);
    assert.equal((await deleted.json()).code, "account_busy");
  });
});

test("user roots reject symbolic links", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-user-symlink-"));
  const usersRoot = path.join(dataDir, "users");
  const outsideUser = path.join(dataDir, "outside-user");
  await mkdir(usersRoot, { recursive: true });
  await mkdir(outsideUser, { recursive: true });
  await symlink(outsideUser, path.join(usersRoot, "dev"));

  let running = null;
  try {
    running = await startAppWithDataDir(dataDir);
    const me = await fetch(`${running.base}/api/me`);
    assert.equal(me.status, 403);
    assert.equal((await me.json()).code, "path_forbidden");
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("per-user project containers reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const outsideProjects = path.join(app.config.dataDir, "outside-projects");
    await mkdir(outsideProjects, { recursive: true });
    await symlink(outsideProjects, path.join(user.rootDir, "projects"));

    const listed = await fetch(`${base}/api/projects`);
    assert.equal(listed.status, 403);
    assert.equal((await listed.json()).code, "path_forbidden");

    const out = await command(base, "list_dir");
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("project roots reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const projectsRoot = path.join(user.rootDir, "projects");
    await mkdir(projectsRoot, { recursive: true });
    const outsideProject = path.join(app.config.dataDir, "outside-project");
    await mkdir(outsideProject, { recursive: true });
    await symlink(outsideProject, path.join(projectsRoot, "escape"));

    const out = await commandWithHeaders(base, "list_dir", {}, { "X-Open-Science-Project": "escape" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "escape", name: "Escape" }),
    });
    assert.equal(created.status, 403);
    assert.equal((await created.json()).code, "path_forbidden");

    const proxied = await fetch(`${base}/api/runtime/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Open-Science-Project": "escape" },
      body: "{}",
    });
    assert.equal(proxied.status, 403);
    assert.equal((await proxied.json()).code, "path_forbidden");
  });
});

test("cached project roots are revalidated before reuse", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideProject = path.join(app.config.dataDir, "outside-cached-project");
    await mkdir(outsideProject, { recursive: true });
    await rm(project.rootDir, { recursive: true, force: true });
    await symlink(outsideProject, project.rootDir);

    const out = await command(base, "list_dir");
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("project metadata files reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideMeta = path.join(app.config.dataDir, "outside-project.json");
    const metaFile = path.join(project.rootDir, "project.json");
    await writeFile(outsideMeta, "{\"id\":\"default\"}\n", "utf8");
    await rm(metaFile, { force: true });
    await symlink(outsideMeta, metaFile);

    const out = await command(base, "list_dir");
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("project jsonl logs reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideAudit = path.join(app.config.dataDir, "outside-audit.jsonl");
    const auditFile = path.join(project.metaDir, "audit.jsonl");
    await writeFile(outsideAudit, "{\"outside\":true}\n", "utf8");
    await symlink(outsideAudit, auditFile);

    const out = await command(base, "list_dir");
    assert.equal(out.res.status, 200);
    assert.equal(await readFile(outsideAudit, "utf8"), "{\"outside\":true}\n");

    const logs = await fetch(`${base}/api/logs/audit`);
    assert.equal(logs.status, 403);
    assert.equal((await logs.json()).code, "path_forbidden");
  });
});

test("provenance files reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideProvenance = path.join(app.config.dataDir, "outside-provenance.jsonl");
    const provenanceFile = path.join(project.metaDir, "provenance.jsonl");
    await writeFile(outsideProvenance, "{\"outside\":true}\n", "utf8");
    await symlink(outsideProvenance, provenanceFile);

    let out = await command(base, "record_provenance", {
      path: "artifact.md",
      tool: "test",
    });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
    assert.equal(await readFile(outsideProvenance, "utf8"), "{\"outside\":true}\n");

    out = await command(base, "list_provenance", { path: "artifact.md" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("provenance records are scoped, versioned, capped, and rotated", async () => {
  await withApp(
    async ({ app, base }) => {
      let out = await command(base, "record_provenance", {
        path: "fig/plot.py",
        tool: "write",
        content: "x".repeat(110 * 1024),
        log: "Generated the plot",
        sessionId: "ses_1",
        callId: "call_plot_1",
        model: "mock/model",
      });
      assert.equal(out.res.status, 200);

      out = await command(base, "record_provenance", {
        path: "fig/plot.py",
        tool: "edit",
        content: "print(2)",
        log: "Updated the plot",
        sessionId: "ses_1",
        callId: "call_plot_2",
      });
      assert.equal(out.res.status, 200);

      out = await command(base, "list_provenance", { path: "fig/plot.py" });
      assert.equal(out.res.status, 200);
      const records = out.json.data;
      assert.equal(records.length, 2);
      assert.deepEqual(records.map((record) => record.version), [1, 2]);
      assert.equal(records[0].path, "fig/plot.py");
      assert.equal(records[0].tool, "write");
      assert.equal(records[0].log, "Generated the plot");
      assert.equal(records[0].sessionId, "ses_1");
      assert.equal(records[0].callId, "call_plot_1");
      assert.equal(records[0].model, "mock/model");
      assert.equal(Number.isInteger(records[0].ts), true);
      assert.equal(records[0].content.endsWith("[truncated]"), true);
      assert.ok(Buffer.byteLength(records[0].content, "utf8") <= 100 * 1024);
      assert.equal(records[1].tool, "edit");
      assert.equal(records[1].content, "print(2)");

      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      const absoluteArtifact = path.join(project.workspaceDir, "fig", "absolute.md");
      out = await command(base, "record_provenance", {
        path: absoluteArtifact,
        tool: "write",
        content: "absolute runtime path",
        log: `write → ${absoluteArtifact}`,
        sessionId: "ses_absolute",
        callId: "call_absolute",
      });
      assert.equal(out.res.status, 200);
      const duplicateRequests = await Promise.all([
        command(base, "record_provenance", {
          path: absoluteArtifact,
          tool: "write",
          content: "absolute runtime path",
          sessionId: "ses_absolute",
          callId: "call_absolute",
        }),
        command(base, "record_provenance", {
          path: absoluteArtifact,
          tool: "write",
          content: "absolute runtime path",
          sessionId: "ses_absolute",
          callId: "call_absolute",
        }),
      ]);
      assert.deepEqual(duplicateRequests.map((item) => item.res.status), [200, 200]);
      out = await command(base, "record_provenance", {
        path: absoluteArtifact,
        tool: "write",
        content: "absolute runtime path",
        sessionId: "ses_absolute",
      });
      assert.equal(out.res.status, 200);
      out = await command(base, "list_provenance", { path: absoluteArtifact });
      assert.equal(out.res.status, 200);
      assert.equal(out.json.data.length, 1);
      assert.equal(out.json.data[0].path, "fig/absolute.md");
      assert.equal(out.json.data[0].log, "write → fig/absolute.md");

      await readFile(path.join(project.metaDir, "provenance.jsonl.1"), "utf8");

      out = await command(base, "record_provenance", {
        path: "notes/unicode.md",
        tool: "write",
        content: "汉".repeat(40 * 1024),
      });
      assert.equal(out.res.status, 200);

      out = await command(base, "list_provenance", { path: "notes/unicode.md" });
      assert.equal(out.res.status, 200);
      assert.equal(out.json.data[0].content.endsWith("[truncated]"), true);
      assert.ok(Buffer.byteLength(out.json.data[0].content, "utf8") <= 100 * 1024);
      assert.equal(out.json.data[0].content.includes("\uFFFD"), false);

      out = await command(base, "record_provenance", {
        path: "../escape.md",
        tool: "write",
        content: "escape",
      });
      assert.equal(out.res.status, 403);
      assert.equal(out.json.code, "path_forbidden");

      out = await command(base, "list_provenance", { path: "/etc/passwd" });
      assert.equal(out.res.status, 400);
      assert.equal(out.json.code, "invalid_path");
    },
    { maxLogFileBytes: 800 },
  );
});

test("environment lockfile metadata rejects symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const envDir = path.join(project.metaDir, "env");
    const outsideLockfile = path.join(app.config.dataDir, "outside-lockfile.txt");
    await mkdir(envDir, { recursive: true });
    await writeFile(outsideLockfile, "outside", "utf8");
    await symlink(outsideLockfile, path.join(envDir, "abc123.txt"));

    const out = await command(base, "read_env_lockfile", { hash: "abc123" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("base-scoped file APIs stay inside the selected project", async () => {
  await withAuthApp(async ({ base }) => {
    const { auth } = await login(base);
    for (const id of ["paper1", "paper2"]) {
      const created = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({ id, name: id }),
      });
      assert.equal(created.status, 200);
    }

    const paper2 = { ...auth, "X-Open-Science-Project": "paper2" };
    let out = await commandWithHeaders(base, "write_workspace_file", {
      root: "base",
      path: "paper2-only.md",
      content: "paper 2 data",
    }, paper2);
    assert.equal(out.res.status, 200);

    out = await commandWithHeaders(base, "upload_file", {
      root: "base",
      filename: "uploads/from-command.bin",
      encoding: "base64",
      data: Buffer.from("command upload").toString("base64"),
    }, paper2);
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "uploads/from-command.bin");

    const directUpload = await fetch(`${base}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...paper2 },
      body: JSON.stringify({
        root: "base",
        filename: "uploads/from-api.txt",
        data: "api upload",
      }),
    });
    assert.equal(directUpload.status, 200);
    assert.equal((await directUpload.json()).data.path, "uploads/from-api.txt");

    out = await commandWithHeaders(base, "read_artifact", {
      root: "base",
      path: "uploads/from-command.bin",
    }, paper2);
    assert.equal(out.res.status, 200);
    assert.equal(Buffer.from(out.json.data.data, "base64").toString("utf8"), "command upload");

    const paper1 = { ...auth, "X-Open-Science-Project": "paper1" };
    out = await commandWithHeaders(base, "list_dir", { root: "base" }, paper1);
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data.map((entry) => entry.name), []);

    out = await commandWithHeaders(base, "read_artifact", {
      root: "base",
      path: "../paper2/workspace/paper2-only.md",
    }, paper1);
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("async tasks can run command API work and expose status", async () => {
  await withApp(async ({ base }) => {
    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "task-output.md", content: "from task" },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;
    assert.match(task.id, /^task_/);

    const finished = await waitForTask(base, task.id);
    assert.equal(finished.status, "succeeded");
    assert.equal(Object.hasOwn(finished, "result"), false);
    assert.equal(JSON.stringify(finished).includes("from task"), false);

    const read = await command(base, "read_artifact", { path: "task-output.md" });
    assert.equal(read.json.data.data, "from task");

    const list = await fetch(`${base}/api/tasks`);
    assert.equal(list.status, 200);
    assert.ok((await list.json()).data.some((item) => item.id === task.id));
  });
});

test("async task API rejects runtime lifecycle commands", async () => {
  await withApp(async ({ base }) => {
    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "start_runtime",
        args: {},
      }),
    });
    assert.equal(created.status, 403);
    const body = await created.json();
    assert.equal(body.code, "task_command_forbidden");
    assert.match(body.error, /cannot be queued/);

    const status = await command(base, "runtime_status");
    assert.equal(status.res.status, 200);
    assert.equal(status.json.data.running, false);
  });
});

test("async task APIs and logs do not expose command args or results", async () => {
  await withApp(async ({ app, base }) => {
    const secretPath = "private/task-secret.txt";
    const secret = "TASK_RESULT_SECRET_9fb8e7";
    const write = await command(base, "write_workspace_file", {
      path: secretPath,
      content: secret,
    });
    assert.equal(write.res.status, 200);

    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "read_artifact",
        args: { path: secretPath },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;

    const finished = await waitForTask(base, task.id);
    assert.equal(finished.status, "succeeded");
    assert.equal(Object.hasOwn(finished, "result"), false);

    const detail = await fetch(`${base}/api/tasks/${task.id}`);
    assert.equal(detail.status, 200);
    const detailText = await detail.text();
    assert.equal(Object.hasOwn(JSON.parse(detailText).data, "result"), false);

    const list = await fetch(`${base}/api/tasks`);
    assert.equal(list.status, 200);
    const listText = await list.text();

    let taskLogsText = "";
    for (let i = 0; i < 10; i++) {
      const taskLogs = await fetch(`${base}/api/logs/tasks`);
      assert.equal(taskLogs.status, 200);
      taskLogsText = await taskLogs.text();
      if (taskLogsText.includes(task.id)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const stateText = await readFile(path.join(project.metaDir, "tasks-state.json"), "utf8");

    for (const surface of [detailText, listText, taskLogsText, stateText]) {
      assert.equal(surface.includes(secret), false);
      assert.equal(surface.includes(secretPath), false);
    }
  });
});

test("task state files reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideState = path.join(app.config.dataDir, "outside-tasks-state.json");
    const stateFile = path.join(project.metaDir, "tasks-state.json");
    await writeFile(outsideState, "{\"version\":1,\"tasks\":[]}\n", "utf8");
    await symlink(outsideState, stateFile);

    const listed = await fetch(`${base}/api/tasks`);
    assert.equal(listed.status, 403);
    assert.equal((await listed.json()).code, "path_forbidden");

    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: "list_dir", args: {} }),
    });
    assert.equal(created.status, 403);
    assert.equal((await created.json()).code, "path_forbidden");
    assert.equal(await readFile(outsideState, "utf8"), "{\"version\":1,\"tasks\":[]}\n");
  });
});

test("async task records persist across server restarts", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-tasks-state-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir);
    const created = await fetch(`${running.base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "persisted-task.md", content: "task state" },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;
    const finished = await waitForTask(running.base, task.id);
    assert.equal(finished.status, "succeeded");
    await running.app.close();
    running = null;

    running = await startAppWithDataDir(dataDir);
    const list = await fetch(`${running.base}/api/tasks`);
    assert.equal(list.status, 200);
    const persisted = (await list.json()).data.find((item) => item.id === task.id);
    assert.ok(persisted);
    assert.equal(persisted.status, "succeeded");
    assert.equal(persisted.error, null);

    const fetched = await fetch(`${running.base}/api/tasks/${task.id}`);
    assert.equal(fetched.status, 200);
    const fetchedTask = (await fetched.json()).data;
    assert.equal(fetchedTask.status, "succeeded");
    assert.equal(Object.hasOwn(fetchedTask, "result"), false);
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("concurrent task state writes retain terminal status across restart", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-concurrent-task-state-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir, {
      maxConcurrentTasks: 8,
      maxConcurrentTasksPerProject: 8,
    });
    const responses = await Promise.all(
      Array.from({ length: 16 }, (_, index) => fetch(`${running.base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "write_workspace_file",
          args: { path: `concurrent/task-${index}.txt`, content: `task ${index}` },
        }),
      })),
    );
    assert.equal(responses.every((response) => response.status === 202), true);
    const tasks = await Promise.all(responses.map(async (response) => (await response.json()).data));
    const finished = await Promise.all(tasks.map((task) => waitForTask(running.base, task.id)));
    assert.equal(finished.every((task) => task.status === "succeeded"), true);

    await running.app.close();
    running = null;
    running = await startAppWithDataDir(dataDir);
    const list = await fetch(`${running.base}/api/tasks`);
    assert.equal(list.status, 200);
    const persisted = new Map((await list.json()).data.map((task) => [task.id, task]));
    for (const task of tasks) {
      assert.equal(persisted.get(task.id)?.status, "succeeded");
      assert.equal(persisted.get(task.id)?.error, null);
    }
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("unfinished persisted async tasks are marked failed after restart", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-orphaned-task-"));
  const metaDir = path.join(dataDir, "users", "dev", "projects", "default", ".openscience");
  await mkdir(metaDir, { recursive: true });
  await writeFile(
    path.join(metaDir, "tasks-state.json"),
    `${JSON.stringify(
      {
        version: 1,
        tasks: [
          {
            id: "task_orphaned",
            // A command this deployment no longer serves: the notebook's, deleted
            // on 2026-09-19. State files written before the upgrade still name it,
            // and recovery must not depend on the command existing.
            command: "kernel_execute",
            status: "running",
            userId: "dev",
            projectId: "default",
            createdAt: "2026-01-01T00:00:00.000Z",
            queuedAt: "2026-01-01T00:00:00.000Z",
            startedAt: "2026-01-01T00:00:01.000Z",
            finishedAt: null,
            error: null,
          },
        ],
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  let running = null;
  try {
    running = await startAppWithDataDir(dataDir);
    const list = await fetch(`${running.base}/api/tasks`);
    assert.equal(list.status, 200);
    const recovered = (await list.json()).data.find((item) => item.id === "task_orphaned");
    assert.ok(recovered);
    assert.equal(recovered.status, "failed");
    assert.equal(recovered.error.code, "server_restarted");
    assert.equal(typeof recovered.finishedAt, "string");

    const events = await fetch(`${running.base}/api/logs/tasks?limit=10`);
    assert.equal(events.status, 200);
    const rows = (await events.json()).data;
    assert.ok(rows.some((row) => row.taskId === "task_orphaned" && row.event === "server_restarted"));

    const metrics = await fetch(`${running.base}/api/metrics`);
    assert.equal(metrics.status, 200);
    assert.equal((await metrics.json()).data.tasks.byStatus.failed, 1);
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("project storage quota is enforced for workspace writes and replacements", async () => {
  await withQuotaApp(async ({ base }) => {
    let out = await command(base, "write_workspace_file", {
      path: "quota.txt",
      content: "12345678",
    });
    assert.equal(out.res.status, 200);

    out = await command(base, "write_workspace_file", {
      path: "quota.txt",
      content: "1234",
    });
    assert.equal(out.res.status, 200);

    out = await command(base, "write_workspace_file", {
      path: "too-large.txt",
      content: "123456789",
    });
    assert.equal(out.res.status, 413);
    assert.equal(out.json.code, "project_quota_exceeded");

    const upload = await fetch(`${base}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "upload.bin",
        encoding: "base64",
        data: Buffer.from("123456789").toString("base64"),
      }),
    });
    assert.equal(upload.status, 413);
    assert.equal((await upload.json()).code, "project_quota_exceeded");
  });
});

test("project storage quota serializes concurrent workspace writes", async () => {
  await withQuotaApp(async ({ base }) => {
    const results = await Promise.all([
      command(base, "write_workspace_file", {
        path: "concurrent-a.txt",
        content: "12345678",
      }),
      command(base, "write_workspace_file", {
        path: "concurrent-b.txt",
        content: "abcdefgh",
      }),
    ]);

    const statuses = results.map(({ res }) => res.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 413], JSON.stringify(results.map(({ res, json }) => ({ status: res.status, json }))));
    const rejected = results.find(({ res }) => res.status === 413);
    assert.equal(rejected.json.code, "project_quota_exceeded");

    const listed = await command(base, "list_dir", { root: "workspace", rel: "" });
    assert.equal(listed.res.status, 200);
    assert.equal(listed.json.data.length, 1);
    assert.equal(listed.json.data[0].size, 8);
  });
});

test("project usage scans are bounded for quota checks and metrics", async () => {
  await withApp(
    async ({ app, base }) => {
      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      await writeFile(path.join(project.workspaceDir, "a.txt"), "a", "utf8");
      await writeFile(path.join(project.workspaceDir, "b.txt"), "b", "utf8");
      await writeFile(path.join(project.workspaceDir, "c.txt"), "c", "utf8");

      const out = await command(base, "write_workspace_file", {
        path: "new.txt",
        content: "x",
      });
      assert.equal(out.res.status, 413);
      assert.equal(out.json.code, "project_scan_too_large");

      const metrics = await fetch(`${base}/api/metrics`);
      assert.equal(metrics.status, 200);
      const storage = (await metrics.json()).data.project.storage;
      assert.equal(storage.usedBytes, null);
      assert.equal(storage.scanLimited, true);
      assert.equal(storage.error, "project_scan_too_large");
    },
    { maxProjectBytes: 1024, maxProjectUsageScanEntries: 2 },
  );
});

test("runtime startup refuses projects that already exceed the storage quota", async () => {
  await withApp(
    async ({ app, base }) => {
      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      await writeFile(path.join(project.workspaceDir, "oversized-runtime-input.txt"), "123456789", "utf8");

      const started = await command(base, "start_runtime");
      assert.equal(started.res.status, 413);
      assert.equal(started.json.code, "project_quota_exceeded");

      const status = await command(base, "runtime_status");
      assert.equal(status.res.status, 200);
      assert.equal(status.json.data.running, false);
      assert.equal(status.json.data.lastEvent, "quota_exceeded");
      assert.equal(status.json.data.error, "project_quota_exceeded");
    },
    { maxProjectBytes: 8 },
  );
});

test("concurrent project-quota stops wait for the same terminal runtime state", async () => {
  await withApp(async ({ app }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const runtime = await app.runtimeManager.start(project);
    const originalClose = runtime.close;
    let releaseClose;
    const closeGate = new Promise((resolve) => {
      releaseClose = resolve;
    });
    runtime.close = async () => {
      await closeGate;
      await originalClose();
    };

    const firstStop = app.runtimeManager.stopQuotaExceededRuntime(project, { recordMissing: false });
    await new Promise((resolve) => setImmediate(resolve));
    let secondSettled = false;
    const secondStop = app.runtimeManager
      .stopQuotaExceededRuntime(project, { recordMissing: false })
      .finally(() => {
        secondSettled = true;
      });
    await new Promise((resolve) => setImmediate(resolve));
    const settledBeforeCloseCompleted = secondSettled;
    releaseClose();
    const stopResults = await Promise.all([firstStop, secondStop]);
    assert.equal(settledBeforeCloseCompleted, false);
    assert.deepEqual(stopResults, [true, true]);
    const status = await app.runtimeManager.status(project);
    assert.equal(status.running, false);
    assert.equal(status.lastEvent, "quota_exceeded");
    assert.equal(status.error, "project_quota_exceeded");
  });
});

// Removed with the browser pass-through: "runtime proxy stops a project runtime
// after agent writes exceed the storage quota". What it uniquely tested was that
// the quota check rode on the proxy call, and there is no proxy call — a prompt
// reaches a kernel through the ledger, which writes the brief and the research
// context into the workspace first, so no ceiling can both admit a dispatch and
// be crossed by the run's own artifact. The guarantee itself is unchanged and is
// held by the two tests below, which measure the workspace rather than the
// caller: the monitor stops a runtime whose project goes over, whoever wrote it.

test("runtime quota monitor stops background writes that exceed the project quota", async () => {
  await withApp(
    async ({ app, base }) => {
      const started = await command(base, "start_runtime");
      assert.equal(started.res.status, 200);
      assert.equal(app.runtimeManager.statsAll().quota.monitored, 1);

      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      await writeFile(path.join(project.workspaceDir, "background-write.bin"), "123456789", "utf8");

      const status = await waitForRuntimeStatus(base, (data) =>
        data.running === false && data.lastEvent === "quota_exceeded" ? data : null,
      );
      assert.equal(status.error, "project_quota_exceeded");
      assert.equal(app.runtimeManager.statsAll().quota.monitored, 0);

      const row = await waitForRuntimeLogs(base, (rows) =>
        rows.find((item) => item.event === "quota_exceeded" && item.error === "project_quota_exceeded"),
      );
      assert.equal(row.maxProjectBytes, 8);
    },
    { maxProjectBytes: 8, runtimeQuotaCheckIntervalMs: 20, runtimeIdleTimeoutMs: 0 },
  );
});

test("runtime quota monitor fails closed when workspace usage cannot be scanned safely", async () => {
  await withApp(
    async ({ app, base }) => {
      const started = await command(base, "start_runtime");
      assert.equal(started.res.status, 200);

      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      await writeFile(path.join(project.workspaceDir, "first.txt"), "1", "utf8");
      await writeFile(path.join(project.workspaceDir, "second.txt"), "2", "utf8");

      const status = await waitForRuntimeStatus(base, (data) =>
        data.running === false && data.lastEvent === "quota_check_failed" ? data : null,
      );
      assert.equal(status.error, "project_scan_too_large");

      const row = await waitForRuntimeLogs(base, (rows) =>
        rows.find((item) => item.event === "quota_check_failed" && item.error === "project_scan_too_large"),
      );
      assert.equal(row.maxProjectBytes, 1024);
    },
    {
      maxProjectBytes: 1024,
      maxProjectUsageScanEntries: 1,
      runtimeQuotaCheckIntervalMs: 20,
      runtimeIdleTimeoutMs: 0,
    },
  );
});

test("project audit and task event logs are readable through scoped APIs", async () => {
  await withApp(async ({ base }) => {
    const write = await command(base, "write_workspace_file", {
      path: "logged.md",
      content: "logged",
    });
    assert.equal(write.res.status, 200);

    const audit = await fetch(`${base}/api/logs/audit?limit=10`);
    assert.equal(audit.status, 200);
    const auditRows = (await audit.json()).data;
    assert.ok(auditRows.some((row) => row.command === "write_workspace_file" && row.status === "completed"));

    const upload = await fetch(`${base}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "uploaded.txt",
        encoding: "base64",
        data: Buffer.from("audit me").toString("base64"),
      }),
    });
    assert.equal(upload.status, 200);
    const preview = await fetch(`${base}/api/files/preview/uploaded.txt`);
    assert.equal(preview.status, 200);

    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "task-log.md", content: "task logged" },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;
    await waitForTask(base, task.id);

    const events = await fetch(`${base}/api/logs/tasks?limit=10`);
    assert.equal(events.status, 200);
    const rows = (await events.json()).data;
    assert.ok(rows.some((row) => row.taskId === task.id && row.event === "succeeded"));

    const expandedAudit = await fetch(`${base}/api/logs/audit?limit=20`);
    const expandedRows = (await expandedAudit.json()).data;
    assert.ok(expandedRows.some((row) => row.action === "file.upload" && row.target === "uploaded.txt"));
    assert.ok(expandedRows.some((row) => row.action === "file.preview" && row.target === "uploaded.txt"));
    assert.ok(expandedRows.some((row) => row.action === "task.create" && row.target === task.id));
  });
});

test("project log APIs read a bounded tail of large jsonl files", async () => {
  await withApp(
    async ({ app, base }) => {
      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      const rows = Array.from({ length: 40 }, (_, index) =>
        JSON.stringify({
          action: "log.tail",
          status: "completed",
          index,
          padding: "x".repeat(64),
        }),
      );
      await writeFile(path.join(project.metaDir, "audit.jsonl"), `${rows.join("\n")}\n`, "utf8");

      const res = await fetch(`${base}/api/logs/audit?limit=5`);
      assert.equal(res.status, 200);
      const data = (await res.json()).data;
      assert.deepEqual(data.map((row) => row.index), [39, 38, 37, 36, 35]);
      assert.equal(data.some((row) => row.index === 0), false);
    },
    { maxLogReadBytes: 1024 },
  );
});

test("project log APIs include the rotated jsonl tail", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    await writeFile(
      path.join(project.metaDir, "audit.jsonl.1"),
      [
        JSON.stringify({ action: "rotated", status: "completed", index: 1 }),
        JSON.stringify({ action: "rotated", status: "completed", index: 2 }),
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(project.metaDir, "audit.jsonl"),
      `${JSON.stringify({ action: "current", status: "completed", index: 3 })}\n`,
      "utf8",
    );

    const res = await fetch(`${base}/api/logs/audit?limit=3`);
    assert.equal(res.status, 200);
    const data = (await res.json()).data;
    assert.deepEqual(data.map((row) => row.index), [3, 2, 1]);
  });
});

test("project log APIs reject symlinked rotated jsonl files", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideAudit = path.join(app.config.dataDir, "outside-rotated-audit.jsonl");
    const auditFile = path.join(project.metaDir, "audit.jsonl");
    await writeFile(auditFile, `${JSON.stringify({ action: "current", status: "completed" })}\n`, "utf8");
    await writeFile(outsideAudit, "{\"outside\":true}\n", "utf8");
    await symlink(outsideAudit, `${auditFile}.1`);

    const logs = await fetch(`${base}/api/logs/audit`);
    assert.equal(logs.status, 403);
    assert.equal((await logs.json()).code, "path_forbidden");
    assert.equal(await readFile(outsideAudit, "utf8"), "{\"outside\":true}\n");
  });
});

test("project operational logs rotate at the configured file size", async () => {
  await withApp(
    async ({ app, base }) => {
      for (let i = 0; i < 20; i += 1) {
        const out = await command(base, "list_dir", {});
        assert.equal(out.res.status, 200);
      }

      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      const current = await readFile(path.join(project.metaDir, "audit.jsonl"), "utf8");
      const rotated = await readFile(path.join(project.metaDir, "audit.jsonl.1"), "utf8");
      assert.equal(current.includes("command.list_dir"), true);
      assert.equal(rotated.includes("command.list_dir"), true);
      assert.ok(current.length < 1_200);
    },
    { maxLogFileBytes: 600 },
  );
});

test("file upload APIs accept scoped nested paths and reject traversal", async () => {
  await withApp(async ({ base }) => {
    const restUpload = await fetch(`${base}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "inputs/raw/data.txt",
        encoding: "base64",
        data: Buffer.from("rest upload").toString("base64"),
      }),
    });
    assert.equal(restUpload.status, 200);
    assert.equal((await restUpload.json()).data.path, "inputs/raw/data.txt");

    let out = await command(base, "read_artifact", { path: "inputs/raw/data.txt" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.data, "rest upload");

    out = await command(base, "upload_file", {
      filename: "inputs/generated/result.bin",
      encoding: "base64",
      data: Buffer.from("command upload").toString("base64"),
    });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "inputs/generated/result.bin");

    out = await command(base, "read_artifact", { path: "inputs/generated/result.bin" });
    assert.equal(out.res.status, 200);
    assert.equal(Buffer.from(out.json.data.data, "base64").toString("utf8"), "command upload");

    const traversal = await fetch(`${base}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "../escape.txt",
        encoding: "base64",
        data: Buffer.from("bad").toString("base64"),
      }),
    });
    assert.equal(traversal.status, 403);
    assert.equal((await traversal.json()).code, "path_forbidden");
  });
});

test("metrics report current project resource usage without filesystem paths", async () => {
  await withApp(async ({ base }) => {
    const write = await command(base, "write_workspace_file", {
      path: "metrics.txt",
      content: "metrics",
    });
    assert.equal(write.res.status, 200);

    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "metrics-task.txt", content: "done" },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;
    await waitForTask(base, task.id);

    const metrics = await fetch(`${base}/api/metrics`);
    assert.equal(metrics.status, 200);
    const body = (await metrics.json()).data;
    assert.equal(body.project.id, "default");
    assert.equal(body.project.storage.maxBytes, 1024 * 1024 * 1024);
    assert.ok(body.project.storage.usedBytes >= "metrics".length);
    assert.equal(body.tasks.total, 1);
    assert.equal(body.tasks.active, 0);
    assert.equal(body.tasks.queued, 0);
    assert.equal(body.tasks.byStatus.succeeded, 1);
    assert.equal(Object.hasOwn(body.tasks, "queuedGlobal"), false);
    assert.equal(body.runtime.running, false);
    assert.equal(typeof body.server.pid, "number");
    assert.equal(typeof body.server.memory.rssBytes, "number");
    assert.equal(JSON.stringify(body).includes("os-web-api-"), false);
  });
});

test("queued async tasks can be canceled before execution", async () => {
  await withPausedTaskApp(async ({ base }) => {
    const created = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        command: "write_workspace_file",
        args: { path: "never-written.md", content: "nope" },
      }),
    });
    assert.equal(created.status, 202);
    const task = (await created.json()).data;
    assert.equal(task.status, "queued");

    const canceled = await fetch(`${base}/api/tasks/${task.id}/cancel`, { method: "POST" });
    assert.equal(canceled.status, 200);
    const body = await canceled.json();
    assert.equal(body.data.status, "canceled");

    const read = await command(base, "read_artifact", { path: "never-written.md" });
    assert.notEqual(read.res.status, 200);
  });
});

test("async task API rejects work when the project queue is full", async () => {
  await withPausedTaskApp(
    async ({ base }) => {
      const first = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "write_workspace_file",
          args: { path: "queued-1.md", content: "one" },
        }),
      });
      assert.equal(first.status, 202);
      assert.equal((await first.json()).data.status, "queued");

      const rejected = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "write_workspace_file",
          args: { path: "queued-2.md", content: "two" },
        }),
      });
      assert.equal(rejected.status, 429);
      const body = await rejected.json();
      assert.equal(body.code, "task_queue_full");
      assert.match(body.error, /project/);
      assert.equal(rejected.headers.get("retry-after"), "5");

      const list = await fetch(`${base}/api/tasks`);
      assert.equal(list.status, 200);
      const tasks = (await list.json()).data;
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].status, "queued");
    },
    { maxQueuedTasksPerProject: 1, maxQueuedTasks: 10 },
  );
});

test("users isolate projects with the same project id", async () => {
  await withAuthApp(async ({ app, base }) => {
    const alice = await login(base);
    await app.store.createUser("bob", "another correct battery staple", "Bob");
    const bob = await login(base, "bob", "another correct battery staple");

    await commandWithHeaders(
      base,
      "write_workspace_file",
      { path: "shared.md", content: "alice data" },
      alice.auth,
    );
    await commandWithHeaders(
      base,
      "write_workspace_file",
      { path: "shared.md", content: "bob data" },
      bob.auth,
    );

    const aliceRead = await commandWithHeaders(
      base,
      "read_artifact",
      { path: "shared.md" },
      alice.auth,
    );
    const bobRead = await commandWithHeaders(
      base,
      "read_artifact",
      { path: "shared.md" },
      bob.auth,
    );

    assert.equal(aliceRead.json.data.data, "alice data");
    assert.equal(bobRead.json.data.data, "bob data");
  });
});

test("workspace file commands are scoped and previewable", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "write_workspace_file", {
      path: "reports/summary.md",
      content: "# Summary\n",
    });
    assert.equal(out.res.status, 200);

    out = await command(base, "list_dir", { rel: "reports" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data[0].name, "summary.md");

    out = await command(base, "read_artifact", { path: "reports/summary.md" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.data, "# Summary\n");

    out = await command(base, "preview_url", { path: "reports/summary.md" });
    assert.equal(out.res.status, 200);
    const preview = await fetch(out.json.data);
    assert.equal(preview.status, 200);
    assert.equal(await preview.text(), "# Summary\n");
  });
});

test("workspace previews are sandboxed and downloads sanitize filenames", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "write_workspace_file", {
      path: "reports/preview.html",
      content: "<!doctype html><script>fetch('/api/me')</script>",
    });
    assert.equal(out.res.status, 200);

    const preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("reports/preview.html")}`);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(preview.headers.get("cache-control"), "no-store");
    const csp = preview.headers.get("content-security-policy") ?? "";
    assert.match(csp, /sandbox/);
    assert.match(csp, /script-src 'none'/);
    assert.match(csp, /connect-src 'none'/);
    // Framed by the shell, and by nothing else.
    assert.match(csp, /frame-ancestors 'self'/);
    assert.equal(preview.headers.get("x-frame-options"), "SAMEORIGIN");

    const unsafeName = "bad\"\nname.txt";
    out = await command(base, "write_workspace_file", {
      path: unsafeName,
      content: "download me",
    });
    assert.equal(out.res.status, 200);

    const download = await fetch(`${base}/api/files/download/${encodeURIComponent(unsafeName)}`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("cache-control"), "no-store");
    assert.equal(download.headers.get("content-disposition"), 'attachment; filename="bad__name.txt"');
    assert.equal(await download.text(), "download me");
  });
});

test("workspace downloads retain Unicode names through an ASCII-safe disposition", async () => {
  await withApp(async ({ base }) => {
    const name = "Alpha 协议 📊.md";
    const written = await command(base, "write_workspace_file", { path: name, content: "# Original bytes\n" });
    assert.equal(written.res.status, 200);
    const response = await fetch(`${base}/api/files/download/${encodeURIComponent(name)}`);
    assert.equal(response.status, 200);
    const disposition = response.headers.get("content-disposition");
    assert.match(disposition, /^[\x20-\x7e]+$/);
    assert.ok(disposition.includes(`filename*=UTF-8''${encodeURIComponent(name)}`));
    assert.equal(await response.text(), "# Original bytes\n");
  });
});

test("a PDF preview is framed by the shell and drawn by the browser's own viewer", async () => {
  // 2026-09-24: every PDF preview in the product showed Chrome's
  // 「该内容被屏蔽了」. The shell's policy allowed no frame of its own origin,
  // the preview answered `X-Frame-Options: DENY`, and its sandbox policy
  // refuses the plugin the browser draws a PDF with.
  await withApp(async ({ base }) => {
    const out = await command(base, "write_workspace_file", { path: "papers/guideline.pdf", content: "%PDF-1.4\n%%EOF\n" });
    assert.equal(out.res.status, 200);
    const shell = (await fetch(`${base}/api/health`)).headers.get("content-security-policy") ?? "";
    assert.match(shell, /frame-src 'self'/, "the shell may frame a preview of its own origin");

    const preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("papers/guideline.pdf")}`);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type") ?? "", /^application\/pdf/);
    assert.equal(preview.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(preview.headers.get("x-content-type-options"), "nosniff", "never read as anything but a PDF");
    const csp = preview.headers.get("content-security-policy") ?? "";
    assert.equal(csp, "frame-ancestors 'self'");
    assert.doesNotMatch(csp, /sandbox/, "a sandboxed document cannot load the PDF viewer");
    assert.doesNotMatch(csp, /object-src|default-src/, "a policy refusing plugins shows an empty frame");
    assert.equal(await preview.text(), "%PDF-1.4\n%%EOF\n");
  });
});

test("workspace file APIs return stable not-found errors", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "read_artifact", { path: "missing.txt" });
    assert.equal(out.res.status, 404);
    assert.equal(out.json.code, "file_not_found");

    out = await command(base, "probe_large_file", { path: "missing.bin" });
    assert.equal(out.res.status, 404);
    assert.equal(out.json.code, "file_not_found");

    out = await command(base, "list_dir", { rel: "missing-dir" });
    assert.equal(out.res.status, 404);
    assert.equal(out.json.code, "directory_not_found");

    const preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("missing.txt")}`);
    assert.equal(preview.status, 404);
    assert.equal((await preview.json()).code, "file_not_found");

    const download = await fetch(`${base}/api/files/download/${encodeURIComponent("missing.txt")}`);
    assert.equal(download.status, 404);
    assert.equal((await download.json()).code, "file_not_found");
  });
});

test("fresh projects provision an empty personal knowledge base", async () => {
  await withApp(async ({ base }) => {
    const out = await command(base, "list_dir", { root: "base", rel: "knowledge-base" });
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data, []);
  });
});

test("workspace file scans enforce an entry limit", async () => {
  await withApp(
    async ({ base }) => {
      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        const out = await command(base, "write_workspace_file", {
          path: name,
          content: name,
        });
        assert.equal(out.res.status, 200);
      }

      let out = await command(base, "list_dir", {});
      assert.equal(out.res.status, 413);
      assert.equal(out.json.code, "directory_too_large");

      out = await command(base, "resolve_artifact", { path: "missing.md" });
      assert.equal(out.res.status, 413);
      assert.equal(out.json.code, "workspace_scan_too_large");
    },
    { maxWorkspaceScanEntries: 2 },
  );
});

test("workspace file APIs reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outside = path.join(app.config.dataDir, "outside.txt");
    await writeFile(outside, "outside secret", "utf8");
    await symlink(outside, path.join(project.workspaceDir, "escape.txt"));
    await writeFile(path.join(project.workspaceDir, "visible.txt"), "visible", "utf8");

    let out = await command(base, "list_dir", {});
    assert.equal(out.res.status, 200);
    assert.deepEqual(out.json.data.map((entry) => entry.name), ["visible.txt"]);

    out = await command(base, "read_artifact", { path: "escape.txt" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");

    out = await command(base, "write_workspace_file", {
      path: "escape.txt",
      content: "overwrite",
    });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");

    const preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("escape.txt")}`);
    assert.equal(preview.status, 403);
    assert.equal((await preview.json()).code, "path_forbidden");

    const upload = await fetch(`${base}/api/files/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "escape.txt",
        encoding: "base64",
        data: Buffer.from("overwrite").toString("base64"),
      }),
    });
    assert.equal(upload.status, 403);
    assert.equal((await upload.json()).code, "path_forbidden");

    out = await command(base, "resolve_artifact", { path: "escape.txt" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, null);
  });
});

test("active workspace persists across server restarts", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-workspace-"));
  let running = null;
  try {
    running = await startAppWithDataDir(dataDir);
    let out = await command(running.base, "new_dated_workspace", { name: "session_2026" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/session_2026");

    out = await command(running.base, "write_workspace_file", {
      path: "note.md",
      content: "persisted workspace",
    });
    assert.equal(out.res.status, 200);

    out = await command(running.base, "workspace_path");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/session_2026");
    await running.app.close();
    running = null;

    running = await startAppWithDataDir(dataDir);
    out = await command(running.base, "workspace_path");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/session_2026");

    out = await command(running.base, "read_artifact", { path: "note.md" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.data, "persisted workspace");
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("active workspace selection rejects symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideWorkspace = path.join(app.config.dataDir, "outside-workspace");
    await mkdir(outsideWorkspace, { recursive: true });
    await symlink(outsideWorkspace, path.join(project.baseDir, "linked-workspace"));

    const out = await command(base, "set_workspace", { path: "linked-workspace" });
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("active workspace selection accepts only project-scoped absolute and display paths", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    await mkdir(path.join(project.baseDir, "absolute-workspace"), { recursive: true });
    await mkdir(path.join(project.baseDir, "display-workspace"), { recursive: true });

    let out = await command(base, "set_workspace", { path: path.join(project.baseDir, "absolute-workspace") });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/absolute-workspace");

    out = await command(base, "set_workspace", { path: "/workspace/default/display-workspace" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/display-workspace");

    out = await command(base, "set_workspace", { path: path.join(app.config.dataDir, "outside-workspace") });
    assert.equal(out.res.status, 400);
    assert.equal(out.json.code, "invalid_workspace");
  });
});

test("selecting the already active workspace is idempotent and keeps its runtime alive", async () => {
  await withApp(async ({ app, base }) => {
    let out = await command(base, "new_dated_workspace", { name: "same-workspace" });
    assert.equal(out.res.status, 200);
    out = await command(base, "start_runtime");
    assert.equal(out.res.status, 200);

    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    out = await command(base, "set_workspace", { path: path.join(project.baseDir, "same-workspace") });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/same-workspace");

    out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, true);
  });
});

test("persisted active workspace rejects symbolic links", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-workspace-symlink-"));
  const projectRoot = path.join(dataDir, "users", "dev", "projects", "default");
  const workspaceRoot = path.join(projectRoot, "workspace");
  const outsideWorkspace = path.join(dataDir, "outside-workspace");
  await mkdir(workspaceRoot, { recursive: true });
  await mkdir(outsideWorkspace, { recursive: true });
  await mkdir(path.join(projectRoot, "runtime"), { recursive: true });
  await mkdir(path.join(projectRoot, ".openscience"), { recursive: true });
  await writeFile(
    path.join(projectRoot, "project.json"),
    `${JSON.stringify({ id: "default", name: "Default Project", activeWorkspace: "linked-workspace" }, null, 2)}\n`,
    "utf8",
  );
  await symlink(outsideWorkspace, path.join(workspaceRoot, "linked-workspace"));

  let running = null;
  try {
    running = await startAppWithDataDir(dataDir);
    const out = await command(running.base, "list_dir", {});
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  } finally {
    await running?.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("workspace file commands reject traversal", async () => {
  await withApp(async ({ base }) => {
    const { res, json } = await command(base, "write_workspace_file", {
      path: "../escape.txt",
      content: "bad",
    });

    assert.equal(res.status, 403);
    assert.equal(json.code, "path_forbidden");
  });
});

test("start_runtime returns the control plane's own surface, never a kernel's", async () => {
  await withApp(async ({ base }) => {
    const { res, json } = await command(base, "start_runtime");
    assert.equal(res.status, 200);
    assert.match(json.data, /\/api\/runtime$/);
    assert.ok(!/opencode|dsh/.test(json.data), "a caller must not be handed anything that names a kernel");

    const session = await fetch(`${json.data}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(session.status, 200);
    const body = (await session.json()).data;
    assert.match(body.id, /^web_mock_/);
  });
});

test("start_runtime makes room from the same user's idle runtime, and refuses when that one is in use", async () => {
  // A researcher moving between projects met the per-user ceiling on the next
  // one while the last sat idle behind a tab they had left. The idle one
  // yields; one still in use — an open connection, here — never does, and
  // then the ceiling refuses as it always has.
  await withApp(
    async ({ app, base }) => {
      const user = await app.store.devUser();
      await app.store.createProject(user, "paper2", "Paper 2");
      const defaultProject = await app.store.defaultProject(user);

      let out = await command(base, "start_runtime");
      assert.equal(out.res.status, 200);

      out = await commandWithHeaders(base, "start_runtime", {}, { "X-Open-Science-Project": "paper2" });
      assert.equal(out.res.status, 200, "the idle runtime of the other project made room");
      const yielded = await app.runtimeManager.status(defaultProject);
      assert.equal(yielded.running, false);
      assert.equal(yielded.lastEvent, "yielded");

      const paper2 = await app.store.requireProject(user, "paper2");
      app.runtimeManager.beginProxy(paper2);
      try {
        out = await command(base, "start_runtime");
        assert.equal(out.res.status, 429);
        assert.equal(out.json.code, "runtime_limit_exceeded");
        assert.match(out.json.error, /user/);
        assert.equal(out.res.headers.get("retry-after"), "5");
        assert.equal((await app.runtimeManager.status(paper2)).running, true, "a warm-up never takes a runtime with an open connection");

        // The shell opening a conversation in this project is the one start
        // that does: that connection is the tab's hidden frame of the project
        // the researcher just left, and nothing is running there (UI plan §2.2).
        out = await command(base, "start_runtime", { opening: true });
        assert.equal(out.res.status, 200, "the researcher's own idle runtime yields to the project they are opening");
        const taken = await app.runtimeManager.status(paper2);
        assert.equal(taken.running, false);
        assert.equal(taken.lastEvent, "yielded");
        assert.equal((await app.runtimeManager.status(defaultProject)).running, true);
      } finally {
        app.runtimeManager.endProxy(paper2);
      }
    },
    { maxRunningRuntimesPerUser: 1, maxRunningRuntimes: 10 },
  );
});

test("a read through a running runtime never measures the project; a write is measured after its answer", async () => {
  // Opening a conversation is about thirty requests through the proxy, and each
  // used to walk the whole project twice — before it started and before it
  // answered — inside a database transaction (2026-09-19: 4–6 s per call on
  // 3,552 entries, with the runtime already warm). The quota is still held:
  // by the monitor, by the start of a runtime, and by a write through here.
  await withApp(
    async ({ app }) => {
      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      await app.runtimeManager.start(project);
      await writeFile(path.join(project.workspaceDir, "grew-while-running.bin"), "x".repeat(64 * 1024));
      const again = await app.runtimeManager.start(project);
      assert.ok(again, "a running runtime is handed back without a walk that would refuse it");
      assert.equal((await app.runtimeManager.status(project)).running, true);
      app.runtimeManager.checkQuotaInBackground(project);
      app.runtimeManager.checkQuotaInBackground(project);
      assert.equal(app.runtimeManager.backgroundQuotaChecks.size, 1, "one measurement at a time per project");
      await app.runtimeManager.backgroundQuotaChecks.get(app.runtimeManager.key(project));
      const status = await app.runtimeManager.status(project);
      assert.equal(status.running, false);
      assert.equal(status.lastEvent, "quota_exceeded");
    },
    { maxProjectBytes: 32 * 1024 },
  );
});

test("runtime_status reports running and stopped runtimes", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, false);
    assert.equal(out.json.data.stale, false);

    out = await command(base, "start_runtime");
    assert.equal(out.res.status, 200);

    out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, true);
    assert.equal(out.json.data.kind, "mock");
    assert.equal(out.json.data.sandboxMode, "mock");
    assert.equal(out.json.data.stale, false);
    assert.equal(out.json.data.lastEvent, "started");

    const logs = await fetch(`${base}/api/logs/runtime?limit=10`);
    assert.equal(logs.status, 200);
    assert.ok((await logs.json()).data.some((row) => row.event === "started" && row.kind === "mock"));

    out = await command(base, "stop_runtime");
    assert.equal(out.res.status, 200);

    out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, false);
    assert.equal(out.json.data.stale, false);
    assert.equal(out.json.data.lastEvent, "stopped");
    assert.equal(out.json.data.kind, "mock");
  });
});

test("workspace changes stop the running hosted runtime so it restarts on the new folder", async () => {
  await withApp(async ({ app, base }) => {
    let out = await command(base, "start_runtime");
    assert.equal(out.res.status, 200);

    out = await command(base, "new_dated_workspace", { name: "session_2026" });
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data, "/workspace/default/session_2026");

    out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, false);
    assert.equal(out.json.data.stale, false);
    assert.equal(out.json.data.lastEvent, "stopped");

    const logs = await fetch(`${base}/api/logs/runtime?limit=20`);
    assert.equal(logs.status, 200);
    const events = (await logs.json()).data.map((row) => row.event);
    assert.ok(events.includes("started"));
    assert.ok(events.includes("stopped"));

    out = await command(base, "start_runtime");
    assert.equal(out.res.status, 200);
    const runtimeUrl = out.json.data;

    const session = await fetch(`${runtimeUrl}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(session.status, 200);
    const sessionBody = (await session.json()).data;
    // The run has to write for the new workspace to be the one it wrote into,
    // and a prompt reaches the kernel only through the ledger now.
    const bound = await fetch(`${base}/api/research-sessions/${encodeURIComponent(sessionBody.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "open-domain" }),
    });
    assert.equal(bound.status, 200);
    const prompt = await fetch(`${base}/api/agent-runs/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sessionBody.id, dispatchId: "workspace-probe", text: "write artifact" }),
    });
    assert.ok([200, 202].includes(prompt.status), `dispatch returned ${prompt.status}`);

    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    assert.equal(project.activeWorkspace, "session_2026");
    // The prompt is sent in the run's own task, after the dispatch was answered (R-PERF A1).
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if ((await app.agentRuns.list(project)).some((run) => run.dispatchStatus === "accepted")) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.match(
      await readFile(path.join(project.workspaceDir, "mock-agent-artifact.md"), "utf8"),
      /Mock agent artifact/,
    );
    await assert.rejects(
      () => readFile(path.join(project.baseDir, "mock-agent-artifact.md"), "utf8"),
      (err) => err?.code === "ENOENT",
    );
  });
});

test("a run dispatched while every runtime slot is taken waits for one instead of failing; past its allowance it is refused as a full house", async () => {
  // 2026-10-05, live acceptance: all of the host's slots were taken and the dispatch answered 429 and left a
  // failed run behind. The slots are the host's limit; the dispatch stands in line for a bounded time.
  await withApp(async ({ app, base }) => {
    const realStart = app.runtimeManager.start.bind(app.runtimeManager);
    const full = () => new HttpError(429, "runtime_capacity_full", "Every runtime slot of the server is taken; limit is 4.", { retryAfterSeconds: 0.02 });
    let refusals = 0;
    app.runtimeManager.start = async (project, options) => {
      if (refusals < 2) { refusals += 1; throw full(); }
      return realStart(project, options);
    };
    const bind = async (sessionId) => {
      const bound = await fetch(`${base}/api/research-sessions/${sessionId}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "open-domain" }),
      });
      assert.equal(bound.status, 200);
    };
    const dispatch = (sessionId, dispatchId) => fetch(`${base}/api/agent-runs/dispatch`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, dispatchId, text: "write artifact" }),
    });
    await bind("ses-wait");
    const waited = await dispatch("ses-wait", "wait-1");
    assert.ok([200, 202].includes(waited.status), `dispatch returned ${waited.status} ${await waited.clone().text()}`);
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    // The wait for a slot is the run's own task since R-PERF A1: the dispatch is answered first, then the run starts.
    const settled = async (/** @type {string} */ dispatchId, /** @type {(run: any) => boolean} */ done) => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        const found = (await app.agentRuns.list(project)).find((run) => run.dispatchId === dispatchId);
        if (found && done(found)) return found;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`${dispatchId} never settled`);
    };
    const started = await settled("wait-1", (run) => run.dispatchStatus !== "dispatching");
    assert.equal(refusals, 2, "two refusals were waited out");
    assert.notEqual(started.status, "failed", "the run the person asked for is the one that started");
    assert.equal((await app.agentRuns.list(project)).length, 1);

    // Past its allowance the refusal is the full house: the dispatch was answered, so the run is settled failed with that code
    // (and the person told), where it used to be a 429 with no run behind it.
    app.config.runtimeStartWaitMs = 0;
    app.runtimeManager.start = async () => { throw full(); };
    await bind("ses-full");
    const refused = await dispatch("ses-full", "wait-2");
    assert.equal(refused.status, 202);
    const failed = await settled("wait-2", (run) => run.status !== "running");
    assert.equal(failed.status, "failed");
    assert.equal(failed.errorCode, "runtime_capacity_full");
  }, { runtimeStartWaitMs: 5_000 });
});

test("runtime idle timeout stops inactive project runtimes", async () => {
  await withApp(
    async ({ base }) => {
      let out = await command(base, "start_runtime");
      assert.equal(out.res.status, 200);

      out = await command(base, "runtime_status");
      assert.equal(out.res.status, 200);
      assert.equal(out.json.data.running, true);

      const status = await waitForRuntimeStatus(base, (data) =>
        data.running === false && data.lastEvent === "idle_timeout" ? data : null,
      );
      assert.equal(status.kind, "mock");
      assert.equal(status.stale, false);

      const logs = await fetch(`${base}/api/logs/runtime?limit=20`);
      assert.equal(logs.status, 200);
      assert.ok((await logs.json()).data.some((row) =>
        row.event === "idle_timeout" && row.kind === "mock" && row.idleTimeoutMs === 500,
      ));
    },
    { runtimeIdleTimeoutMs: 500 },
  );
});

test("runtime idle timeout waits for a call still in flight", async () => {
  await withApp(
    async ({ app, base }) => {
      // The pass-through is gone, so "an active proxied stream" is now a
      // control-plane call still in flight. The rule is unchanged and so is the
      // thing that enforces it: while the runtime has an active proxy slot the
      // idle stop must not fire, or a long read is cut off by its own idleness.
      const manager = app.runtimeManager;
      // Looked up before the start, so nothing is awaited between the start and the slot (2026-10-12: CI failed here again).
      const user = await app.store.devUser();
      const project = await app.store.defaultProject(user);
      const started = await command(base, "start_runtime");
      assert.equal(started.res.status, 200);
      // The vulnerable window is between `start_runtime` returning and this
      // line: nothing holds the runtime open in it, so an idle timeout shorter
      // than the scheduling jitter of a loaded full-suite run lets the runtime
      // idle out before the proxy slot is ever taken — and the failure then
      // reads as "an in-flight call did not keep the runtime alive", which is
      // the opposite of what happened. Observed once in a full run on
      // 2026-09-07 and never when the file ran alone.
      //
      // The property under test is unchanged, and so is its shape: the slot is
      // held for longer than the idle timeout, so the assertion still proves
      // that holding it prevents the stop. Only the margin moved: a 200 ms
      // timeout lost to the HTTP round trip of the start on a loaded CI runner
      // (2026-10-12), so the timeout is 800 ms and the slot is held for 1000.
      manager.beginProxy(project);
      try {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        assert.ok(manager.activeProxyCount() > 0);
        const active = await command(base, "runtime_status");
        assert.equal(active.res.status, 200);
        assert.equal(active.json.data.running, true, "an in-flight call must keep the runtime alive");
      } finally {
        manager.endProxy(project);
      }
      const status = await waitForRuntimeStatus(base, (data) =>
        data.running === false && data.lastEvent === "idle_timeout" ? data : null,
      );
      assert.equal(status.kind, "mock");
    },
    { runtimeIdleTimeoutMs: 800 },
  );
});

test("runtime state files reject symbolic links", async () => {
  await withApp(async ({ app, base }) => {
    const user = await app.store.devUser();
    const project = await app.store.defaultProject(user);
    const outsideState = path.join(app.config.dataDir, "outside-runtime-state.json");
    const stateFile = path.join(project.metaDir, "runtime-state.json");
    await writeFile(outsideState, "{\"version\":1,\"running\":false}\n", "utf8");
    await symlink(outsideState, stateFile);

    const out = await command(base, "runtime_status");
    assert.equal(out.res.status, 403);
    assert.equal(out.json.code, "path_forbidden");
  });
});

test("runtime_status persists stopped runtime state across server restarts", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-runtime-state-"));
  const first = await startAppWithDataDir(dataDir);
  try {
    let out = await command(first.base, "start_runtime");
    assert.equal(out.res.status, 200);
    out = await command(first.base, "stop_runtime");
    assert.equal(out.res.status, 200);
  } finally {
    await first.app.close();
  }

  const second = await startAppWithDataDir(dataDir);
  try {
    const out = await command(second.base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, false);
    assert.equal(out.json.data.stale, false);
    assert.equal(out.json.data.lastEvent, "stopped");
    assert.equal(out.json.data.kind, "mock");
  } finally {
    await second.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("runtime_status marks previously running runtime state as stale after server restart", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-runtime-stale-"));
  const first = await startAppWithDataDir(dataDir);
  try {
    const started = await command(first.base, "start_runtime");
    assert.equal(started.res.status, 200);
    const status = await command(first.base, "runtime_status");
    assert.equal(status.json.data.running, true);
    assert.equal(status.json.data.stale, false);
  } finally {
    await first.app.close();
  }

  const second = await startAppWithDataDir(dataDir);
  try {
    const out = await command(second.base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, false);
    assert.equal(out.json.data.stale, true);
    assert.equal(out.json.data.lastEvent, "started");
    assert.equal(out.json.data.kind, "mock");
    assert.equal(JSON.stringify(out.json.data).includes("os-web-runtime-stale-"), false);

    const metrics = await fetch(`${second.base}/api/metrics`);
    assert.equal(metrics.status, 200);
    const body = (await metrics.json()).data;
    assert.equal(body.runtime.running, false);
    assert.equal(body.runtime.stale, true);
    assert.equal(body.runtime.lastEvent, "started");
  } finally {
    await second.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("server startup cleans stale docker runtime state before accepting traffic", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-runtime-startup-cleanup-"));
  let app;
  try {
    const docker = await fakeDockerBin(dataDir);
    const projectRoot = path.join(dataDir, "users", "dev", "projects", "default");
    const metaDir = path.join(projectRoot, ".openscience");
    await mkdir(path.join(projectRoot, "workspace"), { recursive: true });
    await mkdir(path.join(projectRoot, "runtime"), { recursive: true });
    await mkdir(metaDir, { recursive: true });
    await writeFile(
      path.join(metaDir, "runtime-state.json"),
      `${JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        userId: "dev",
        projectId: "default",
        event: "started",
        running: true,
        kind: "dsh",
        startedAt: "2026-07-09T00:00:00.000Z",
        pid: null,
        exitedAt: null,
        sandboxMode: "docker",
        networkMode: "bridge",
        containerName: "open-science-stale-default",
      })}\n`,
      "utf8",
    );

    app = createWebApiApp({
      dataDir,
      port: 0,
      runtimeMode: "kernel",
      runtimeSandboxMode: "docker",
      runtimeContainerBin: docker,
      runtimeContainerImage: "evimed-runtime-dsh:test",
      devAuth: true,
    });
    await app.listen(0, "127.0.0.1");

    const state = JSON.parse(await readFile(path.join(metaDir, "runtime-state.json"), "utf8"));
    assert.equal(state.event, "orphan_cleanup");
    assert.equal(state.running, false);
    assert.equal(state.containerName, "open-science-stale-default");
    const logs = (await readFile(path.join(metaDir, "runtime.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(logs.some((row) => row.event === "startup_orphan_cleanup" && row.result === "removed"));
  } finally {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("runtime_status marks interrupted starting runtime state as stale", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-runtime-starting-"));
  const metaDir = path.join(dataDir, "users", "dev", "projects", "default", ".openscience");
  await mkdir(metaDir, { recursive: true });
  await writeFile(
    path.join(metaDir, "runtime-state.json"),
    `${JSON.stringify(
      {
        version: 1,
        updatedAt: new Date().toISOString(),
        userId: "dev",
        projectId: "default",
        event: "starting",
        running: false,
        // The kernel this build writes into runtime state. The app under test
        // runs in mock mode, so reading `dsh` back out still proves the value
        // came off disk rather than from a server constant, and the fixture no
        // longer describes a deployment this build could not have produced.
        kind: "dsh",
        startedAt: null,
        pid: null,
        exitedAt: null,
        sandboxMode: "docker",
        networkMode: "bridge",
        containerName: "open-science-dev-default-test",
        error: null,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const running = await startAppWithDataDir(dataDir);
  try {
    const out = await command(running.base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, false);
    assert.equal(out.json.data.stale, true);
    assert.equal(out.json.data.lastEvent, "starting");
    assert.equal(out.json.data.kind, "dsh");
    assert.equal(out.json.data.sandboxMode, "docker");
    assert.equal(JSON.stringify(out.json.data).includes("os-web-runtime-starting-"), false);
  } finally {
    await running.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("docker runtime startup reports container cleanup failures", async () => {
  const tmp = await mkdtemp(path.join(tmpdir(), "os-web-runtime-cleanup-"));
  const runtimeDataDir = await mkdtemp(path.join(await realpath("/tmp"), "rt-"));
  try {
    const dockerBin = await fakeRuntimeCleanupFailDockerBin(tmp);
    await withApp(
      async ({ base }) => {
        const out = await command(base, "start_runtime");
        assert.equal(out.res.status, 502, JSON.stringify(out.json));
        assert.equal(out.json.code, "runtime_cleanup_failed");

        const status = await command(base, "runtime_status");
        assert.equal(status.res.status, 200);
        assert.equal(status.json.data.running, false);
        assert.equal(status.json.data.lastEvent, "failed");
        assert.equal(status.json.data.error, "runtime_cleanup_failed");

        const row = await waitForRuntimeLogs(base, (logs) =>
          logs.find((entry) => entry.event === "cleanup_failed" && entry.sandboxMode === "docker"),
        );
        assert.match(row.error, /permission denied/);
      },
      {
        dataDir: runtimeDataDir,
        runtimeMode: "kernel",
        runtimeSandboxMode: "docker",
        runtimeContainerBin: dockerBin,
        runtimeContainerImage: "evimed-runtime-dsh:test",
      },
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
    await rm(runtimeDataDir, { recursive: true, force: true });
  }
});

// `host OpenCode startup cleans a stale same-project process from runtime
// state` was removed here with the kernel it tested. It drove the host
// sandbox through `runtimeMode: "opencode"` and an `opencodeBin`, neither of
// which this build has any more.
//
// It is recorded rather than silently dropped because it also explains why
// the suite stopped terminating: the test spawns a shell that loops forever,
// and once its first assertion failed against the retired kernel the process
// it had spawned outlived the run. Every assertion in the file passed and the
// runner then sat on that child until it was killed, which reads as "the
// tests hang" and says nothing about a process.

test("restart_runtime replaces a project runtime through the command API", async () => {
  await withApp(async ({ base }) => {
    let out = await command(base, "start_runtime");
    assert.equal(out.res.status, 200);
    const first = out.json.data;

    out = await command(base, "restart_runtime");
    assert.equal(out.res.status, 200);
    assert.match(out.json.data, /\/api\/runtime$/);

    out = await command(base, "runtime_status");
    assert.equal(out.res.status, 200);
    assert.equal(out.json.data.running, true);
    assert.equal(out.json.data.kind, "mock");

    out = await command(base, "stop_runtime");
    assert.equal(out.res.status, 200);

    const logs = await fetch(`${base}/api/logs/runtime?limit=20`);
    assert.equal(logs.status, 200);
    const events = (await logs.json()).data.map((row) => row.event);
    assert.ok(events.includes("stopped"));
    assert.ok(events.filter((event) => event === "started").length >= 2);
    assert.equal(first.endsWith("/api/runtime"), true);

    const audit = await fetch(`${base}/api/logs/audit?limit=30`);
    assert.equal(audit.status, 200);
    const rows = (await audit.json()).data;
    const runtimeRows = rows.filter((row) => row.action?.startsWith("runtime."));
    assert.ok(runtimeRows.some((row) => row.action === "runtime.start" && row.command === "start_runtime"));
    assert.ok(runtimeRows.some((row) => row.action === "runtime.restart" && row.command === "restart_runtime"));
    const stopped = runtimeRows.find((row) => row.action === "runtime.stop" && row.command === "stop_runtime");
    assert.ok(stopped);
    assert.equal(stopped.target, "runtime");
    assert.equal(stopped.runtimeAction, "stop");
    assert.equal(stopped.runtimeKind, "mock");
    assert.equal(stopped.runtimeSandboxMode, "mock");
    assert.equal(stopped.runtimeRunning, false);
    assert.equal(stopped.runtimeStale, false);
    // The retired pass-through path this used to name can no longer be built,
    // so the assertion is stated over the kernel that exists: an audit row is
    // the control plane's own record and must not name a kernel at all.
    assert.equal(/opencode|dsh/i.test(JSON.stringify(runtimeRows)), false, "an audit row must not name a kernel");
    assert.equal(JSON.stringify(runtimeRows).includes("dsh.sock"), false, "a control socket path must not reach an audit row");
  });
});

test("upload_file stores browser-provided base64 data", async () => {
  await withApp(async ({ base }) => {
    const { res, json } = await command(base, "upload_file", {
      filename: "data/data.bin",
      encoding: "base64",
      data: Buffer.from("abc").toString("base64"),
    });
    assert.equal(res.status, 200);
    assert.equal(json.data, "data/data.bin");

    const read = await command(base, "read_artifact", { path: "data/data.bin" });
    assert.equal(read.json.data.encoding, "base64");
    assert.equal(Buffer.from(read.json.data.data, "base64").toString("utf8"), "abc");
  });
});

test("upload endpoints use file-size body limits without relaxing generic commands", async () => {
  await withApp(
    async ({ base }) => {
      const commandPayload = Buffer.alloc(40, "a").toString("base64");
      const commandBody = {
        filename: "limits/command.bin",
        encoding: "base64",
        data: commandPayload,
      };
      assert.ok(JSON.stringify(commandBody).length > 32);

      let out = await command(base, "upload_file", commandBody);
      assert.equal(out.res.status, 200);
      assert.equal(out.json.data, "limits/command.bin");

      let preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("limits/command.bin")}`);
      assert.equal(preview.status, 200);
      assert.equal(await preview.text(), "a".repeat(40));

      const directBody = {
        filename: "limits/direct.bin",
        encoding: "base64",
        data: Buffer.alloc(40, "b").toString("base64"),
      };
      assert.ok(JSON.stringify(directBody).length > 32);

      const direct = await fetch(`${base}/api/files/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(directBody),
      });
      assert.equal(direct.status, 200);
      assert.equal((await direct.json()).data.path, "limits/direct.bin");

      preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("limits/direct.bin")}`);
      assert.equal(preview.status, 200);
      assert.equal(await preview.text(), "b".repeat(40));

      const taskBody = {
        command: "upload_file",
        args: {
          filename: "limits/task.bin",
          encoding: "base64",
          data: Buffer.alloc(40, "t").toString("base64"),
        },
      };
      assert.ok(JSON.stringify(taskBody).length > 32);
      const taskCreated = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(taskBody),
      });
      assert.equal(taskCreated.status, 202);
      const task = (await taskCreated.json()).data;
      const finished = await waitForTask(base, task.id);
      assert.equal(finished.status, "succeeded");

      preview = await fetch(`${base}/api/files/preview/${encodeURIComponent("limits/task.bin")}`);
      assert.equal(preview.status, 200);
      assert.equal(await preview.text(), "t".repeat(40));

      out = await command(base, "write_workspace_file", {
        path: "generic.txt",
        content: "x".repeat(128),
      });
      assert.equal(out.res.status, 413);
      assert.equal(out.json.code, "body_too_large");

      const genericTask = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "write_workspace_file",
          args: { path: "generic-task.txt", content: "x".repeat(128) },
        }),
      });
      assert.equal(genericTask.status, 413);
      assert.equal((await genericTask.json()).code, "body_too_large");

      out = await command(base, "upload_file", {
        filename: "limits/too-large.bin",
        encoding: "base64",
        data: Buffer.alloc(65, "c").toString("base64"),
      });
      assert.equal(out.res.status, 413);
      assert.equal(out.json.code, "file_too_large");
    },
    { maxJsonBytes: 32, maxFileBytes: 64 },
  );
});

test("static frontend assets are served with SPA fallback", async () => {
  await withStaticApp(async ({ base }) => {
    const asset = await fetch(`${base}/assets/app.js`);
    assert.equal(asset.status, 200);
    assert.equal(await asset.text(), "console.log('ok')");

    const route = await fetch(`${base}/sessions/demo`);
    assert.equal(route.status, 200);
    assert.equal(await route.text(), "<div id=\"root\"></div>");
  });
});

test("a build file the release no longer has is a 404, while every page address keeps the fallback", async () => {
  // 2026-09-23 plan §2.1: a tab opened before a release asks for the old
  // hashed chunk; index.html in its place failed the module MIME check and
  // replaced the whole shell with the router's English error page.
  await withStaticApp(async ({ base }) => {
    for (const missing of ["/assets/InboxPage-0ld4a5h.js", "/assets/index-0ld4a5h.css", "/assets/", "/assets"]) {
      const asset = await fetch(`${base}${missing}`);
      assert.equal(asset.status, 404, missing);
      assert.match(asset.headers.get("content-type") ?? "", /application\/json/, `${missing} must not be the page`);
      assert.equal(asset.headers.get("cache-control"), "no-store", missing);
      assert.equal((await asset.json()).code, "not_found");
    }
    // A page address ending in what looks like a file name is still a page.
    for (const page of ["/app/runs/run_1/files/deliverables/evidence/report.md", "/app/inbox", "/login"]) {
      const route = await fetch(`${base}${page}`);
      assert.equal(route.status, 200, page);
      assert.equal(await route.text(), "<div id=\"root\"></div>", page);
    }
    // The file that exists is still served.
    assert.equal((await fetch(`${base}/assets/app.js`)).status, 200);
  });
});

test("an API or gateway path no route serves is a 404 in JSON, never the page", async () => {
  // Found on the pilot (2026-10-03): GET /api/plugins, a route the server does
  // not have, answered 200 text/html with index.html, signed in or not. A JSON
  // client got markup, and anything counting statuses saw a healthy call.
  await withStaticApp(async ({ base }) => {
    // With 循证进化 off, the knowledge plugin's manifest address is a missing route too, not a page it would parse as JSON.
    for (const missing of ["/api/definitely-not-a-route", "/api/plugins", "/api", "/api/", "/internal/nothing/v1", "/internal", "/evolution/source-requests.json"]) {
      for (const method of ["GET", "HEAD"]) {
        const answer = await fetch(`${base}${missing}`, { method });
        assert.equal(answer.status, 404, `${method} ${missing}`);
        assert.match(answer.headers.get("content-type") ?? "", /application\/json/, `${method} ${missing} must not be the page`);
        if (method === "GET") assert.equal((await answer.json()).code, "not_found", missing);
      }
    }
    // A page whose address merely starts with the same letters is still a page.
    for (const page of ["/apiary", "/internals", "/app/api", "/evolutionary"]) {
      const route = await fetch(`${base}${page}`);
      assert.equal(route.status, 200, page);
      assert.equal(await route.text(), "<div id=\"root\"></div>", page);
    }
  });
});

test("static frontend assets reject symbolic links", async () => {
  await withStaticApp(async ({ base, dataDir, staticDir }) => {
    const outside = path.join(dataDir, "outside.js");
    await writeFile(outside, "console.log('outside')", "utf8");
    await symlink(outside, path.join(staticDir, "assets/linked.js"));

    const asset = await fetch(`${base}/assets/linked.js`);
    assert.equal(asset.status, 403);
    assert.equal((await asset.json()).code, "path_forbidden");

    const route = await fetch(`${base}/sessions/demo`);
    assert.equal(route.status, 200);
    assert.equal(await route.text(), "<div id=\"root\"></div>");
  });
});

test("readiness rejects symlinked static index", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-api-"));
  const staticDir = await mkdtemp(path.join(tmpdir(), "os-web-static-"));
  const outsideIndex = path.join(dataDir, "outside-index.html");
  await writeFile(outsideIndex, "<div id=\"root\"></div>", "utf8");
  await symlink(outsideIndex, path.join(staticDir, "index.html"));
  const app = createWebApiApp({ dataDir, staticDir, port: 0, runtimeMode: "mock", devAuth: true });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const res = await fetch(`${base}/api/ready`);
    assert.equal(res.status, 503);
    const body = (await res.json()).data;
    assert.equal(body.ok, false);
    assert.equal(body.checks.staticDir.ok, false);
    assert.equal(body.checks.staticDir.code, "path_forbidden");
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test("the internal gateways are labelled and ledgered like every other route", async () => {
  // The runtime's entire outbound traffic — every model call, every source
  // fetch, every search — leaves through three paths that answered before the
  // error ledger and were labelled "/static" in the metrics. A provider 401
  // storm and a wave of images were the same line on the dashboard.
  await withApp(async ({ base, dataDir }) => {
    const paths = [
      "/internal/model/v1/chat/completions",
      "/internal/sources/v1/fetch",
      "/internal/search/v1/query",
      // The two searches the runtime's tools post to (kb_search, frontier_search).
      "/internal/kb/v1/search",
      "/internal/frontier/v1/search",
      // And the knowledge base as a tree (kb_browse).
      "/internal/kb/v1/browse",
    ];
    for (const pathname of paths) {
      const response = await fetch(`${base}${pathname}`);
      assert.equal(response.status, 404, `${pathname} answers its own 404 on a wrong method`);
    }
    const file = path.join(dataDir, ".openscience", "errors.jsonl");
    let records = [];
    for (let attempt = 0; attempt < 50 && records.length < paths.length; attempt += 1) {
      const text = await readFile(file, "utf8").catch(() => "");
      records = text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      if (records.length < paths.length) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    for (const pathname of paths) {
      const record = records.find((entry) => entry.route === pathname);
      assert.ok(record, `${pathname} must reach the ledger the API routes already use`);
      assert.equal(record.code, "not_found");
      assert.equal(record.status, 404);
    }
    assert.ok(!records.some((entry) => entry.route === "/static"), "no gateway failure may be filed as static traffic");
  });
});

test("every other internal gateway gets its own label, never /static", async () => {
  // Production 2026-10-09/10: 181 workload-token refusals were filed as "POST /static" because the judge,
  // ToolUniverse, semantics, extension and result gateways had no label.
  await withApp(async ({ base, dataDir }) => {
    const expected = new Map([
      ["/internal/judge/v1/ask", "/internal/judge/v1/ask"],
      ["/internal/tooluniverse/v1/rpc", "/internal/tooluniverse/v1/rpc"],
      ["/internal/semantics/v1/read", "/internal/semantics/v1/:action"],
      ["/internal/extensions/v1/x", "/internal/extensions/v1/:action"],
      ["/internal/results/v1/rows", "/internal/results/v1/:action"],
    ]);
    for (const pathname of expected.keys()) {
      await fetch(`${base}${pathname}`, { method: "POST", headers: { authorization: "Bearer not-a-token", "content-type": "application/json" }, body: "{}" });
    }
    const file = path.join(dataDir, ".openscience", "errors.jsonl");
    let records = [];
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const text = await readFile(file, "utf8").catch(() => "");
      records = text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      if (records.length >= expected.size) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(records.length > 0, "the refusals reach the error ledger");
    assert.ok(!records.some((entry) => entry.route === "/static"), "no gateway refusal may be filed as static traffic");
    for (const record of records) assert.ok([...expected.values()].includes(record.route), `unexpected label ${record.route}`);
  });
});

test("a download that does not finish is not audited as a completed delivery", async () => {
  // The audit used to be written before the first byte moved, and a read error
  // answered with a bare res.destroy(). A reader could be handed a truncated
  // report while the audit recorded a successful delivery of the full size.
  await withApp(async ({ base, dataDir }) => {
    const big = "x".repeat(6 * 1024 * 1024);
    const written = await command(base, "write_workspace_file", { path: "big.txt", content: big });
    assert.equal(written.res.status, 200);

    const auditFile = path.join(dataDir, "users", "dev", "projects", "default", ".openscience", "audit.jsonl");
    const readAudit = async () => {
      const text = await readFile(auditFile, "utf8").catch(() => "");
      return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    };

    const controller = new AbortController();
    const response = await fetch(`${base}/api/files/download/big.txt`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-length"), String(big.length));
    const reader = response.body.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => {});

    let record = null;
    for (let attempt = 0; attempt < 100 && !record; attempt += 1) {
      const rows = await readAudit();
      record = rows.reverse().find((row) => row.action === "file.download" && row.target === "big.txt");
      if (!record) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(record, "an interrupted download must still be audited");
    assert.equal(record.status, "failed", "an interrupted download is not a completed delivery");
    assert.ok(record.bytes < big.length, `only ${record.bytes} of ${big.length} bytes left the server`);

    const complete = await fetch(`${base}/api/files/download/big.txt`);
    assert.equal((await complete.text()).length, big.length);
    let done = null;
    for (let attempt = 0; attempt < 100 && !done; attempt += 1) {
      const rows = await readAudit();
      done = rows.reverse().find((row) => row.action === "file.download" && row.status === "completed");
      if (!done) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(done, "a delivery that did finish is still audited as completed");
    assert.equal(done.bytes, big.length);
  });
});

test("a ledger that cannot be written says so instead of dropping the record", async () => {
  // Every one of the three ledgers swallowed its own write failure, so the one
  // failure the audit chain cannot record was its own: a full disk or a lost
  // EACCES left the requests succeeding and the record simply absent.
  await withApp(
    async ({ base, dataDir }) => {
      const ledgerDir = path.join(dataDir, ".openscience");
      await mkdir(ledgerDir, { recursive: true });

      // The counter is process-wide, so measure the delta rather than assume
      // this test is the first thing to have written a ledger.
      const readCount = async () => {
        const res = await fetch(`${base}/api/ops/metrics`, { headers: { Authorization: "Bearer metrics-secret" } });
        const body = await res.text();
        const match = /^open_science_ledger_write_failures_total\{ledger="errors"\} (\d+)$/m.exec(body);
        assert.ok(match, "the metric must be present whether or not anything has failed");
        return Number(match[1]);
      };
      const before = await readCount();

      await chmod(ledgerDir, 0o500);
      try {
        const rejected = await fetch(`${base}/api/projects/does-not-exist-at-all`);
        assert.ok(rejected.status >= 400, "the request still answers even though its record cannot be filed");
      } finally {
        await chmod(ledgerDir, 0o700);
      }

      let after = before;
      for (let attempt = 0; attempt < 50 && after === before; attempt += 1) {
        after = await readCount();
        if (after === before) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(
        after > before,
        `a ledger append that failed must be counted where an operator already looks (${before} → ${after})`,
      );
    },
    { operatorMetricsToken: "metrics-secret" },
  );
});

test("an unreadable project directory is an error, not an empty account", async () => {
  // fs.readdir(root).catch(() => []) returned the empty list plus a
  // synthesised "default", which is exactly what a new user sees. Someone
  // whose project directory lost its permissions was shown a fresh account
  // and told, in effect, that their work was gone.
  await withApp(async ({ base, dataDir }) => {
    const listed = await fetch(`${base}/api/projects`);
    assert.equal(listed.status, 200);

    const root = path.join(dataDir, "users", "dev", "projects");
    await chmod(root, 0o000);
    try {
      const response = await fetch(`${base}/api/projects`);
      assert.notEqual(response.status, 200, "an unreadable directory must not answer like an empty one");
      assert.equal((await response.json()).code, "projects_unreadable");
    } finally {
      await chmod(root, 0o700);
    }

    const recovered = await fetch(`${base}/api/projects`);
    assert.equal(recovered.status, 200, "and it recovers once the directory is readable again");
  });
});

test("saving a connector credential answers what the source said, keeps the value either way, and never echoes it", async () => {
  // 2026-10-04: the route returns the store's check result (verified / rejected
  // / unreachable / unchecked) beside the expiry, and the listing carries it
  // per credential. The value goes in once and is not in any answer.
  const saved = [];
  const store = {
    async migrate() {},
    async set(userId, connector, value) {
      saved.push({ userId, connector, value });
      return { connector, expiresAt: null, check: connector === "umls" ? "rejected" : "verified" };
    },
    async status() {
      return [{ id: "umls", title: "UMLS", source: "user", own: { updatedAt: "2026-10-04T00:00:00.000Z", expiresAt: null, expired: false, check: { state: "rejected", checkedAt: "2026-10-04T00:00:01.000Z" } }, needsAttention: false }];
    },
    async remove() { return true; },
    deploymentConfigured() { return false; },
  };
  await withAuthApp(async ({ base }) => {
    const loggedIn = await login(base);
    const put = (connector) => fetch(`${base}/api/connectors/${connector}`, {
      method: "PUT",
      headers: { Cookie: loggedIn.cookie, "Content-Type": "application/json", "X-Open-Science-CSRF": loggedIn.csrfToken },
      body: JSON.stringify({ value: "typed-secret-value-4711" }),
    });
    const rejected = await put("umls");
    assert.equal(rejected.status, 200);
    assert.deepEqual((await rejected.json()).data, { connector: "umls", source: "user", expiresAt: null, check: "rejected" });
    const verified = await put("evimed-evidence");
    assert.equal((await verified.json()).data.check, "verified", "the platform's own evidence API takes a researcher's key");
    assert.deepEqual(saved.map((entry) => entry.connector), ["umls", "evimed-evidence"], "a refused value is still saved");
    assert.ok(saved.every((entry) => entry.value === "typed-secret-value-4711" && typeof entry.userId === "string"));
    const list = await fetch(`${base}/api/connectors`, { headers: { Cookie: loggedIn.cookie } });
    const body = await list.text();
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(body).data[0].own.check.state, "rejected");
    assert.ok(!body.includes("typed-secret-value-4711"));
  }, { connectorCredentials: store });
});

test("connector credentials are a named absence on a file-store deployment, and need a session", async () => {
  // The routes exist on every deployment; the store exists only where there is
  // a database to keep encrypted rows in and a gateway secret to key them
  // under. A file-store deployment therefore answers 503 by name rather than
  // 404, so a client can tell "not here" from "no such route".
  await withAuthApp(async ({ base }) => {
    assert.equal((await fetch(`${base}/api/connectors`)).status, 401);
    const loggedIn = await login(base);
    const list = await fetch(`${base}/api/connectors`, { headers: { Cookie: loggedIn.cookie } });
    assert.equal(list.status, 503);
    assert.equal((await list.json()).code, "connector_credentials_unavailable");
    const put = await fetch(`${base}/api/connectors/opengwas`, {
      method: "PUT",
      headers: { Cookie: loggedIn.cookie, "Content-Type": "application/json", "X-Open-Science-CSRF": loggedIn.csrfToken },
      body: JSON.stringify({ value: "x" }),
    });
    assert.equal(put.status, 503);
    // An unknown connector is refused by name before the store is consulted,
    // on any deployment.
    const unknown = await fetch(`${base}/api/connectors/not-a-connector`, {
      method: "DELETE",
      headers: { Cookie: loggedIn.cookie, "X-Open-Science-CSRF": loggedIn.csrfToken },
    });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).code, "connector_unknown");
    // The platform's own evidence API was the standing example of an unknown
    // one until 2026-10-04; it is a connector now, so it reaches the store (and
    // is told so by name where there is none).
    const evidence = await fetch(`${base}/api/connectors/evimed-evidence`, {
      method: "DELETE",
      headers: { Cookie: loggedIn.cookie, "X-Open-Science-CSRF": loggedIn.csrfToken },
    });
    assert.equal(evidence.status, 503);
    assert.equal((await evidence.json()).code, "connector_credentials_unavailable");
  });
});

test("an unclassified failure is recorded with the code underneath it and never its message", async () => {
  const { errorCause } = await import("../src/server.mjs");
  assert.equal(errorCause(Object.assign(new Error("ENOTEMPTY: directory not empty, rmdir '/data/users/alice/projects/p-1'"), { code: "ENOTEMPTY" })), "ENOTEMPTY");
  assert.equal(errorCause(Object.assign(new Error("deadlock detected"), { code: "40P01" })), "40P01");
  assert.equal(errorCause(new TypeError("Cannot read properties of undefined (reading 'id')")), "TypeError");
  assert.equal(errorCause({ code: "has spaces and /paths" }), "unknown");
  assert.equal(errorCause(null), "unknown");
});

test("the composed app answers the plugins page's inventory in the platform's own words, and the old path with the old fields beside it", async () => {
  await withAuthApp(async ({ base }) => {
    // Anonymous: the inventory is an account's, and development auth is not a login for it.
    assert.equal((await fetch(`${base}/api/projects/default/inventory`)).status, 401);
    const loggedIn = await login(base);
    const headers = { Cookie: loggedIn.cookie };
    const me = (await (await fetch(`${base}/api/me`, { headers })).json()).data;
    const project = encodeURIComponent(me.project.id);
    const inventory = await fetch(`${base}/api/projects/${project}/inventory`, { headers });
    assert.equal(inventory.status, 200);
    assert.equal(inventory.headers.get("cache-control"), "no-store");
    const { data } = await inventory.json();
    assert.deepEqual(data.groups.map((group) => group.id), ["conversation"]);
    const items = data.groups[0].items;
    for (const id of ["loopx", "memory", "citations", "basics", "research-tools"]) assert.ok(items.some((item) => item.id === id), `${id} is a row`);
    const loopx = items.find((item) => item.id === "loopx");
    assert.equal(loopx.title, "长任务");
    assert.match(loopx.does, /可随时暂停/);
    assert.equal(items.find((item) => item.id === "memory").opens.to, "/app/memory");
    assert.ok(data.researchTools.count > 0 && data.researchTools.groups.length > 0);
    assert.equal(JSON.stringify(data).includes("计算引擎"), false);

    const old = await fetch(`${base}/api/projects/${project}/plugin-inventory`, { headers });
    assert.equal(old.status, 200);
    const legacy = (await old.json()).data;
    assert.deepEqual(Object.keys(legacy).sort(), ["engines", "groups", "items", "projectId", "researchTools", "webRead"]);
    assert.deepEqual(legacy.groups, data.groups);
    assert.deepEqual(legacy.engines, []);
  });
});


test('workspace upload returns server ownership ID and preserves upload on ledger failure', async () => {
  const calls = [];
  let fail = false;
  const uploadOwnership = { recordWorkspace: async (project, upload) => {
    calls.push({ user: project.userId, project: project.id, ...upload });
    if (fail) throw Object.assign(new Error('database unavailable'), { code: 'ledger_down' });
    return 'upload_trusted';
  }, record: async () => {} };
  await withApp(async ({ base }) => {
    const send = () => fetch(`${base}/api/files/upload`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'inputs/report.txt', data: 'data', fileId: 'client-forged', userId: 'attacker' }) });
    let response = await send(); assert.equal(response.status, 200);
    let data = (await response.json()).data;
    assert.equal(data.path, 'inputs/report.txt'); assert.equal(data.fileId, 'upload_trusted');
    assert.ok(calls[0].user); assert.notEqual(calls[0].user, 'attacker'); assert.equal(calls[0].project, 'default');
    fail = true; response = await send(); assert.equal(response.status, 200); data = (await response.json()).data;
    assert.equal(data.path, 'inputs/report.txt'); assert.equal(data.fileId, undefined);
    assert.equal(data.ownershipWarning.code, 'upload_ownership_unavailable');
    const file = await command(base, 'read_artifact', { path: 'inputs/report.txt' });
    assert.equal(file.res.status, 200); assert.equal(file.json.data.data, 'data');
  }, { uploadOwnership });
});
