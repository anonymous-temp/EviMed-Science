import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { adaptPlaywrightHttpsAgent } from "../ui-walk.mjs";

const UI_WALK_PATH = fileURLToPath(new URL("../ui-walk.mjs", import.meta.url));

/**
 * Create an ephemeral self-signed certificate for `localhost` in a temp dir
 * (never committed, cleaned up by `t.after`).
 */
async function createLocalCert(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "ui-walk-tls-cert-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keyFile = path.join(dir, "key.pem");
  const certFile = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyFile, "-out", certFile,
      "-days", "1", "-subj", "/CN=localhost",
    ],
    { stdio: "ignore" },
  );
  return {
    key: await readFile(keyFile, "utf8"),
    cert: await readFile(certFile, "utf8"),
  };
}

/**
 * Run the local HTTPS server in a worker thread so TLS ServerHello packets can
 * arrive in the kernel TCP receive buffer while the client thread is still inside
 * its TCP `"connect"` handler — matching a low-RTT remote server.
 */
async function startWorkerTlsServer(t, { key, cert }) {
  const { worker, port } = await new Promise((resolve, reject) => {
    const w = new Worker(
      `
        const { workerData, parentPort } = require("node:worker_threads");
        const https = require("node:https");
        const server = https.createServer({ key: workerData.key, cert: workerData.cert }, (req, res) => {
          req.resume();
          req.on("end", () => {
            const close = req.headers["x-close"] === "1";
            res.writeHead(201, {
              "content-type": "application/json",
              ...(close ? { connection: "close" } : {}),
            });
            res.end(JSON.stringify({ ok: true, servername: req.socket.servername ?? null }));
          });
        });
        server.listen(0, "127.0.0.1", () => parentPort.postMessage({ port: server.address().port }));
      `,
      { eval: true, workerData: { key, cert } },
    );
    w.once("message", ({ port: listenPort }) => resolve({ worker: w, port: listenPort }));
    w.once("error", reject);
  });
  t.after(() => worker.terminate());
  return port;
}

/**
 * Create a fixture `playwright-core` package directory whose
 * `lib/server/utils/happyEyeballs.js` reproduces Playwright 1.58's
 * `HttpsHappyEyeballsAgent` (async DNS lookup + `tls.connect` + `oncreate` on TCP `"connect"`).
 */
async function createPlaywrightFixture(t, { withHappyEyeballs = true, customAgentSource = null } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "ui-walk-pw-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "index.js"), "module.exports = { fixture: true };\n");
  if (withHappyEyeballs) {
    const utilsDir = path.join(dir, "lib", "server", "utils");
    await mkdir(utilsDir, { recursive: true });
    const source = customAgentSource ?? `
const dns = require("node:dns");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");

function busyWaitMs(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {}
}

class HttpsHappyEyeballsAgent extends https.Agent {
  createConnection(options, oncreate) {
    const host = options.hostname || options.host;
    if (net.isIP(host)) return tls.connect(options);
    dns.promises.lookup(host, { all: true }).then((addrs) => {
      const addr = addrs.find((a) => a.family === 4)?.address || addrs[0].address;
      const socket = tls.connect({ ...options, port: options.port, host: addr, servername: host });
      socket.on("connect", () => {
        oncreate?.(null, socket);
        if (options.headers?.["x-post-connect-delay-ms"]) {
          busyWaitMs(Number(options.headers["x-post-connect-delay-ms"]));
        }
      });
      socket.on("error", (err) => oncreate?.(err));
    }).catch((err) => oncreate?.(err));
  }
}

const httpsHappyEyeballsAgent = new HttpsHappyEyeballsAgent({ keepAlive: true });
module.exports = { httpsHappyEyeballsAgent };
`;
    await writeFile(path.join(utilsDir, "happyEyeballs.js"), source);
  }
  return dir;
}

/**
 * Send one HTTPS POST using `agent` and observe the socket state at the exact
 * moment `ClientRequest.prototype.onSocket` receives the socket (before `onSocketNT`),
 * plus `getPeerCertificate().subject` on `secureConnect`.
 */
function probeRequest(url, { agent, headers = {}, rejectUnauthorized = false }) {
  return new Promise((resolve, reject) => {
    /** @type {{ connecting: boolean, secureEstablished: boolean, hasPendingReadFn: boolean } | null} */
    let onSocketState = null;
    /** @type {string | null} */
    let peerCN = null;
    let reused = false;

    const origProtoOnSocket = http.ClientRequest.prototype.onSocket;
    let restored = false;
    const restore = () => {
      if (!restored) {
        restored = true;
        http.ClientRequest.prototype.onSocket = origProtoOnSocket;
      }
    };

    // Intercept at the prototype so synchronous `createConnection` calls inside `https.request()`
    // are observed at the exact instant `ClientRequest.prototype.onSocket` queues `onSocketNT`.
    http.ClientRequest.prototype.onSocket = function wrappedOnSocket(socket, err) {
      if (this.agent === agent && socket && !err && onSocketState === null) {
        reused = Boolean(this.reusedSocket);
        onSocketState = {
          connecting: Boolean(socket.connecting),
          secureEstablished: Boolean(/** @type {any} */ (socket)._secureEstablished),
          hasPendingReadFn: typeof /** @type {any} */ (socket)._handle?.hasPendingRead === "function",
        };
        socket.once("secureConnect", () => {
          const cert = /** @type {any} */ (socket).getPeerCertificate?.();
          peerCN = cert?.subject?.CN ?? null;
        });
      }
      return origProtoOnSocket.call(this, socket, err);
    };

    let req;
    try {
      req = https.request(url, { method: "POST", agent, headers, rejectUnauthorized }, (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { raw += chunk; });
        res.on("end", () => {
          restore();
          resolve({
            status: res.statusCode,
            body: raw ? JSON.parse(raw) : null,
            onSocketState,
            peerCN,
            reused,
          });
        });
      });
    } catch (error) {
      restore();
      reject(error);
      return;
    }

    req.on("error", (error) => {
      restore();
      reject(Object.assign(error, { onSocketState }));
    });
    req.end(JSON.stringify({ probe: true }));
  });
}

test("adaptPlaywrightHttpsAgent replaces Playwright's async connect-event TLS handoff with synchronous tls.connect (2026-12-17: Node 24.24 hasPendingRead socket hang up)", async (t) => {
  const { key, cert } = await createLocalCert(t);
  const port = await startWorkerTlsServer(t, { key, cert });
  const fixtureDir = await createPlaywrightFixture(t);
  const req = createRequire(import.meta.url);
  const happyPath = path.join(fixtureDir, "lib", "server", "utils", "happyEyeballs.js");
  const happy = req(happyPath);
  const agent = happy.httpsHappyEyeballsAgent;
  t.after(() => agent.destroy());

  // Use a non-root path so `localhostProbeGuard` (which filters only `GET /`) never interferes.
  const target = `https://localhost:${port}/api/auth/register`;

  // 1. Revealing counterexample BEFORE adaptation:
  //    Playwright's HttpsHappyEyeballsAgent passes the TLSSocket to `req.onSocket` inside TCP
  //    `"connect"`, so `socket.connecting` is already `false` while TLS handshake is unfinished.
  //    On Node >= 24.24 (`_handle.hasPendingRead`), a fast TLS ServerHello arriving before
  //    `onSocketNT` causes Node to destroy the socket with `ECONNRESET` ("socket hang up").
  let beforeResult = null;
  let beforeError = null;
  try {
    beforeResult = await probeRequest(target, { agent, headers: { "x-close": "1" } });
  } catch (error) {
    beforeError = error;
  }
  const beforeState = beforeResult?.onSocketState ?? beforeError?.onSocketState;
  assert.ok(beforeState, "the unadapted agent handed a socket to onSocket");
  assert.equal(beforeState.connecting, false, "counterexample: unadapted HttpsHappyEyeballsAgent hands off after TCP connect (socket.connecting === false)");
  assert.equal(beforeState.secureEstablished, false, "counterexample: TLS handshake is not established yet when onSocket runs");

  // On Node >= 24.24 where TLSWrap exposes `hasPendingRead`, also prove the real ECONNRESET failure!
  if (beforeState.hasPendingReadFn) {
    let sawHangUp = beforeError?.code === "ECONNRESET";
    for (let i = 0; i < 10 && !sawHangUp; i += 1) {
      agent.destroy();
      try {
        await probeRequest(target, { agent, headers: { "x-close": "1", "x-post-connect-delay-ms": "50" } });
      } catch (error) {
        if (error?.code === "ECONNRESET") sawHangUp = true;
      }
    }
    assert.equal(sawHangUp, true, "on Node >= 24.24, the unadapted agent fails with ECONNRESET (socket hang up) when ServerHello arrives before onSocketNT");
  }

  // 2. Apply adaptation and verify idempotency.
  assert.deepEqual(adaptPlaywrightHttpsAgent(fixtureDir, { require: req }), { adapted: true, reason: "adapted" });
  assert.deepEqual(adaptPlaywrightHttpsAgent(fixtureDir, { require: req }), { adapted: true, reason: "already_adapted" });

  // 3. Property AFTER adaptation:
  //    - Every fresh socket is returned synchronously with `socket.connecting === true` (so Node 24.24's
  //      `Agent.hasPendingRead(socket)` short-circuits and never misclassifies TLS ServerHello).
  //    - Every fresh connection provides `getPeerCertificate().subject.CN` (no TLS session cache
  //      resumption that would empty `peerCertificate.subject` and crash Playwright's `fetch.js`).
  //    - SNI servername is preserved for hostnames.
  for (let i = 0; i < 6; i += 1) {
    agent.destroy();
    const res = await probeRequest(target, { agent, headers: { "x-close": "1" } });
    assert.equal(res.status, 201);
    assert.equal(res.body?.ok, true);
    assert.equal(res.body?.servername, "localhost");
    assert.equal(res.onSocketState?.connecting, true, "fresh socket must still be connecting when handed to onSocket");
    assert.equal(res.peerCN, "localhost", "fresh connection must expose peerCertificate.subject.CN (no session cache resumption)");
  }

  // Keep-alive socket reuse also succeeds cleanly.
  agent.destroy();
  const firstKeepAlive = await probeRequest(target, { agent });
  const secondKeepAlive = await probeRequest(target, { agent });
  assert.equal(firstKeepAlive.status, 201);
  assert.equal(secondKeepAlive.status, 201);
  assert.equal(secondKeepAlive.reused, true, "keep-alive pool reuse stays intact");

  // TLS verification stays intact when rejectUnauthorized is true.
  agent.destroy();
  await assert.rejects(
    probeRequest(target, { agent, rejectUnauthorized: true }),
    (error) => /SELF_SIGNED|certificate/i.test(`${error?.code ?? ""} ${error?.message ?? ""}`),
    "strict TLS verification must still reject a self-signed certificate",
  );
});

test("positive controls: adaptPlaywrightHttpsAgent leaves non-HappyEyeballs agents and missing modules untouched, and normalizes connect options", async (t) => {
  const req = createRequire(import.meta.url);

  // Missing happyEyeballs module (e.g. test doubles or future Playwright without it).
  const noHappyDir = await createPlaywrightFixture(t, { withHappyEyeballs: false });
  assert.deepEqual(adaptPlaywrightHttpsAgent(noHappyDir, { require: req }), { adapted: false, reason: "happy_eyeballs_absent" });

  // Unresolvable module specifier.
  assert.deepEqual(
    adaptPlaywrightHttpsAgent(path.join(noHappyDir, "does-not-exist"), { require: req }),
    { adapted: false, reason: "playwright_unresolvable" },
  );

  // Plain https.Agent (not HttpsHappyEyeballsAgent) is left untouched.
  const plainAgentDir = await createPlaywrightFixture(t, {
    withHappyEyeballs: true,
    customAgentSource: `const https = require("node:https"); module.exports = { httpsHappyEyeballsAgent: new https.Agent({ keepAlive: true }) };\n`,
  });
  const plainHappy = req(path.join(plainAgentDir, "lib", "server", "utils", "happyEyeballs.js"));
  const origCreateConnection = plainHappy.httpsHappyEyeballsAgent.createConnection;
  assert.deepEqual(adaptPlaywrightHttpsAgent(plainAgentDir, { require: req }), { adapted: false, reason: "not_happy_eyeballs_agent" });
  assert.equal(plainHappy.httpsHappyEyeballsAgent.createConnection, origCreateConnection);

  // Option forwarding: hostname -> host + servername; IPv4 / bracketed IPv6 -> no SNI; explicit servername / path / socket preserved.
  const optDir = await createPlaywrightFixture(t);
  /** @type {any[]} */
  const seen = [];
  const fakeConnect = (options) => { seen.push(options); return { fakeSocket: true }; };
  assert.deepEqual(
    adaptPlaywrightHttpsAgent(optDir, { require: req, connect: /** @type {any} */ (fakeConnect) }),
    { adapted: true, reason: "adapted" },
  );
  const adaptedAgent = req(path.join(optDir, "lib", "server", "utils", "happyEyeballs.js")).httpsHappyEyeballsAgent;

  adaptedAgent.createConnection({ hostname: "science.evimed.com", port: 443 });
  adaptedAgent.createConnection({ hostname: "science.evimed.com", port: 443, servername: "" });
  adaptedAgent.createConnection({ host: "127.0.0.1", port: 443 });
  adaptedAgent.createConnection({ host: "[::1]", port: 443 });
  const preOpened = { raw: true };
  adaptedAgent.createConnection({ socket: preOpened, servername: "science.evimed.com" });
  adaptedAgent.createConnection({ path: "/tmp/example.sock" });

  assert.deepEqual(seen[0], { hostname: "science.evimed.com", host: "science.evimed.com", port: 443, servername: "science.evimed.com" });
  assert.deepEqual(seen[1], { hostname: "science.evimed.com", host: "science.evimed.com", port: 443, servername: "" });
  assert.equal(seen[2].host, "127.0.0.1");
  assert.equal("servername" in seen[2], false, "IPv4 literal must not set SNI servername");
  assert.equal(seen[3].host, "::1");
  assert.equal("servername" in seen[3], false, "IPv6 literal must be unbracketed and must not set SNI servername");
  assert.equal(seen[4].socket, preOpened);
  assert.equal(seen[5].path, "/tmp/example.sock");
});

test("ui-walk.mjs adapts Playwright's HttpsHappyEyeballsAgent before throwaway account registration", async (t) => {
  const { key, cert } = await createLocalCert(t);
  const port = await startWorkerTlsServer(t, { key, cert });
  const dir = await mkdtemp(path.join(tmpdir(), "ui-walk-e2e-agent-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pwDir = path.join(dir, "playwright-core");
  const utilsDir = path.join(pwDir, "lib", "server", "utils");
  await mkdir(utilsDir, { recursive: true });
  await writeFile(
    path.join(utilsDir, "happyEyeballs.js"),
    `
const https = require("node:https");
class HttpsHappyEyeballsAgent extends https.Agent {
  createConnection(_options, oncreate) {
    const err = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    process.nextTick(() => oncreate?.(err));
  }
}
module.exports = { httpsHappyEyeballsAgent: new HttpsHappyEyeballsAgent({ keepAlive: false }) };
`,
  );
  await writeFile(
    path.join(pwDir, "index.js"),
    `
const https = require("node:https");
const { httpsHappyEyeballsAgent } = require("./lib/server/utils/happyEyeballs");
function send(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, agent: httpsHappyEyeballsAgent, rejectUnauthorized: false }, (res) => {
      let raw = "";
      res.on("data", (c) => { raw += c; });
      res.on("end", () => resolve({
        status: () => res.statusCode,
        ok: () => res.statusCode >= 200 && res.statusCode < 300,
        json: async () => (raw ? JSON.parse(raw) : null),
        headersArray: () => [{ name: "set-cookie", value: "evimed_session=s1; Path=/; HttpOnly" }],
      }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}
module.exports = {
  chromium: {
    launch: async () => ({
      newContext: async () => ({
        addInitScript: async () => {},
        route: async () => {},
        request: {
          post: async (url, opts) => {
            const res = await send("POST", url, opts?.data);
            return {
              ...res,
              json: async () => ({ data: { user: { id: "u1" }, csrfToken: "csrf-test" } }),
            };
          },
          delete: async (url, opts) => {
            const res = await send("DELETE", url, opts?.data);
            return { ...res, status: () => 200, ok: () => true, json: async () => ({ data: true }) };
          },
          get: async (url) => {
            if (url.endsWith("/api/agents")) {
              // Trigger early clean exit right after registration so we verify registration + deletion without mocking full UI pages.
              return { status: () => 200, ok: () => true, json: async () => ({ data: [{ id: "only-one" }] }) };
            }
            return { status: () => 401, ok: () => false, json: async () => ({}) };
          },
        },
      }),
      close: async () => {},
    }),
  },
};
`,
  );

  const outDir = path.join(dir, "out");
  const result = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [UI_WALK_PATH],
      {
        env: {
          ...process.env,
          OPEN_SCIENCE_WALK_BASE_URL: `https://localhost:${port}`,
          OPEN_SCIENCE_WALK_USER: "",
          OPEN_SCIENCE_WALK_PASSWORD_FILE: "",
          OPEN_SCIENCE_PLAYWRIGHT_CORE: pwDir,
          OPEN_SCIENCE_WALK_OUT: outDir,
          OPEN_SCIENCE_WALK_CHAT: "",
          OPEN_SCIENCE_WALK_ONLY: "account",
          OPEN_SCIENCE_WALK_AXE: "off",
          OPEN_SCIENCE_WALK_BASELINE: "none",
        },
        timeout: 30_000,
      },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
  });

  // Registration AND deletion both went over real TLS through the adapted `httpsHappyEyeballsAgent`
  // (without the adaptation, `HttpsHappyEyeballsAgent.createConnection` would have failed with `socket hang up`).
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /^account created: walk-/m, result.stdout + result.stderr);
  assert.match(result.stdout, /^account deleted: walk-/m, result.stdout + result.stderr);
  assert.match(result.stderr, /capability catalogue answered 200 with 1 ids/, result.stdout + result.stderr);
});
