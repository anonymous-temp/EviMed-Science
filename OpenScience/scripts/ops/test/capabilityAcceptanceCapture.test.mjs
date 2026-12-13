// D2-5 / D3-11: the acceptance capture keeps the binary deliverables a run delivered (hash, size, bytes up to a bound).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inspectRun } from "../research-release.mjs";

const execute = promisify(execFile);
const ops = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The driver against a server that is a function from a file path to a read_artifact answer. */
async function capture(files, { limit, trial, drift, checks: extraChecks } = {}) {
  let readyChecks = 0, registrations = 0;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "acceptance-capture-"));
  const run = { id: "run-1", sessionId: "s", status: "succeeded", effectiveAgentId: "meta-analysis", model: "deepseek-reasoner",
    startedAt: "2026-12-11T01:00:00Z", finishedAt: "2026-12-11T01:10:00Z", durationMs: 600_000, artifacts: Object.keys(files) };
  const server = createServer(async (request, response) => {
    let raw = ""; for await (const chunk of request) raw += chunk;
    let data = null, status = 200;
    if (request.url === "/api/ready") {
      readyChecks++;
      const custom = typeof extraChecks === "function" ? extraChecks(readyChecks) : (extraChecks ?? {});
      const checks = {
        release: { tracked: true, ok: true, revision: (trial ?? "").slice(0, 12),
          releaseId: drift && readyChecks === 2 ? "other" : "candidate" },
        ...custom,
      };
      const ok = Object.values(checks).every((entry) => entry && entry.ok === true);
      status = ok ? 200 : 503;
      data = { ok, checks };
    }
    else if (request.url === "/api/auth/register") { registrations++; response.setHeader("set-cookie", "f=1; HttpOnly"); data = { csrfToken: "f" }; status = 201; }
    else if (request.url === "/api/account" && request.method === "DELETE") data = true;
    else if (request.url === "/api/projects" && request.method === "POST") { status = 201; data = { id: "created" }; }
    else if (request.url === "/api/agents") data = [{ id: "meta-analysis", version: "1", runtimeAgent: "meta" }];
    else if (request.url === "/api/agent-runs") data = [run];
    else if (request.url?.startsWith("/api/research-sessions/")) data = {};
    else if (request.url === "/api/agent-runs/dispatch") { status = 202; data = run; }
    else if (request.url === "/api/commands/read_artifact") { data = files[JSON.parse(raw).path]; if (!data) status = 404; }
    else status = 404;
    response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const script = path.join(root, "scripts/ops/capability-acceptance.mjs");
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.copyFile(path.join(ops, "capability-acceptance.mjs"), script);
    await fs.copyFile(path.join(ops, "throwaway-account.mjs"), path.join(root, "scripts/ops/throwaway-account.mjs"));
    await fs.copyFile(path.join(ops, "connectRetry.mjs"), path.join(root, "scripts/ops/connectRetry.mjs"));
    await fs.mkdir(path.join(root, "evals/fixture"), { recursive: true });
    await fs.writeFile(path.join(root, "evals/acceptance-ledger.json"), JSON.stringify({ capabilities: [{ id: "meta-analysis", evalHarness: "evals/fixture" }] }));
    await fs.writeFile(path.join(root, "evals/fixture/briefs.json"), JSON.stringify({ capability: "meta-analysis", briefs: [{ id: "case", inputs: { topic: "x" } }] }));
    const args = [script, "--capability", "meta-analysis", "--brief", "case", "--base", `http://127.0.0.1:${server.address().port}`, "--project", "shared",
      "--timeout-ms", "30", "--poll-ms", "1", "--artifact-timeout-ms", "5000", ...(limit === undefined ? [] : ["--binary-bytes-limit", String(limit)])];
    if (trial) args.push("--release-trial", trial);
    let result;
    try { result = { ...(await execute(process.execPath, args, { timeout: 20000, env: { PATH: process.env.PATH } })), code: 0 }; }
    catch (error) { if (typeof error.code !== "number") throw error; result = { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
    const results = path.join(root, "evals/fixture/results");
    const names = await fs.readdir(results).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    const [name] = names;
    if (!name) return { result, record: undefined, proof: undefined, readyChecks, registrations, deliverable: () => undefined };
    const runDir = path.join(results, name);
    const record = JSON.parse(await fs.readFile(path.join(runDir, "run.json"), "utf8"));
    // Read before the finally clause removes the tree.
    const kept = new Map();
    for (const entry of record.artifactCapture.files ?? []) {
      if (entry.stored) kept.set(entry.path, await fs.readFile(path.join(runDir, "deliverable", entry.path)));
    }
    const proof = await fs.readFile(path.join(runDir, "trial.json"), "utf8")
      .catch(error => { if (error.code !== "ENOENT") throw error; });
    const inspected = proof ? inspectRun(runDir, { id: "meta-analysis", brief: "case", outputs: [] }) : undefined;
    return { result, record, proof: proof && JSON.parse(proof), inspected, readyChecks, registrations, deliverable: (relative) => kept.get(relative) };
  } finally { await new Promise((resolve) => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); }
}

const base64 = (bytes) => ({ encoding: "base64", data: bytes.toString("base64"), size: bytes.length, mime: "application/octet-stream" });

test("D2-5/D3-11: a delivered DOCX, PDF and PNG are kept byte for byte with their size and hash (pinned: unsupported_encoding before)", async () => {
  const docx = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.from([0, 255, 128, 7, 200])]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const { record, deliverable } = await capture({
    "review/report.docx": base64(docx), "figures/f1.png": base64(png), "notes.md": { encoding: "utf8", data: "# Notes\n" },
  });
  assert.equal(record.artifactCapture.complete, true);
  assert.deepEqual(record.artifactCapture.failed, []);
  assert.deepEqual([...record.artifactCapture.saved].sort(), ["figures/f1.png", "notes.md", "review/report.docx"]);
  const entry = Object.fromEntries(record.artifactCapture.files.map((file) => [file.path, file]));
  assert.equal(entry["review/report.docx"].sha256, sha(docx));
  assert.equal(entry["review/report.docx"].bytes, docx.length);
  assert.equal(entry["figures/f1.png"].sha256, sha(png));
  assert.equal(entry["notes.md"].sha256, sha(Buffer.from("# Notes\n")));
  assert.deepEqual(deliverable("review/report.docx"), docx);
  assert.deepEqual(deliverable("figures/f1.png"), png);
});

test("D2-5: over random byte strings the stored file is the delivered file and the recorded hash is its hash", async () => {
  for (let seed = 1; seed <= 6; seed += 1) {
    const next = rng(seed);
    const payload = Buffer.from(Array.from({ length: 1 + Math.floor(next() * 4000) }, () => Math.floor(next() * 256)));
    const { record, deliverable } = await capture({ "out.bin": base64(payload) });
    assert.equal(record.artifactCapture.files[0].sha256, sha(payload), `seed ${seed}`);
    assert.deepEqual(deliverable("out.bin"), payload, `seed ${seed}`);
  }
});

test("D2-5: a binary over the bound keeps size and hash and says the bytes were not kept; it is still evidence, not a failure", async () => {
  const big = Buffer.alloc(5000, 7);
  const { record, result } = await capture({ "big.pdf": base64(big) }, { limit: 1000 });
  assert.equal(record.artifactCapture.complete, true);
  assert.deepEqual(record.artifactCapture.hashedOnly, ["big.pdf"]);
  assert.deepEqual([record.artifactCapture.files[0].bytes, record.artifactCapture.files[0].sha256, record.artifactCapture.files[0].stored], [5000, sha(big), false]);
  assert.match(result.stdout, /big\.pdf: 5000 bytes over --binary-bytes-limit/);
});

test("D2-5: a payload that is not base64, or whose size disagrees, is a named failure, never a file", async () => {
  const good = Buffer.from("hello bytes");
  const { record } = await capture({
    "garbage.bin": { encoding: "base64", data: "not base64 !!!", size: 3 },
    "short.bin": { encoding: "base64", data: good.toString("base64"), size: good.length + 1 },
    "odd.bin": { encoding: "hex", data: "00" },
  });
  assert.equal(record.artifactCapture.complete, false);
  const reasons = Object.fromEntries(record.artifactCapture.failed.map((item) => [item.path, item.reason]));
  assert.deepEqual(reasons, { "garbage.bin": "invalid_base64", "short.bin": "size_mismatch", "odd.bin": "unsupported_encoding" });
  assert.deepEqual(record.artifactCapture.saved, []);
});

test("release trials bind the exact cleaned-up run and reject a release change", async () => {
  const trial = "a".repeat(40);
  const files = { "report.md": { encoding: "utf8", data: "Done" } };
  const good = await capture(files, { trial });
  assert.equal(good.result.code, 0);
  assert.equal(good.readyChecks, 2);
  assert.deepEqual(good.proof, { revision: trial, releaseId: "candidate", inputsSha256: sha("[]"),
    runSha256: sha(JSON.stringify(good.record, null, 2) + "\n"), accountDeleted: true, redChecks: [] });
  const bad = await capture(files, { trial, drift: true });
  assert.notEqual(bad.result.code, 0);
  assert.equal(bad.proof, undefined);
  assert.equal(bad.readyChecks, 2);
});

test("release trials admit an unhealthy backup (and record redChecks) while refusing any other failing readiness check by name", async () => {
  const trial = "b".repeat(40);
  const files = { "report.md": { encoding: "utf8", data: "Done" } };

  // Unhealthy backup alone returns HTTP 503 on /api/ready, yet switch item 10 does not hold a release for it.
  const backupRed = await capture(files, {
    trial,
    checks: { backup: { ok: false, code: "backup_scheduler_unhealthy" }, runtime: { ok: true } },
  });
  assert.equal(backupRed.result.code, 0);
  assert.equal(backupRed.readyChecks, 2);
  assert.deepEqual(backupRed.proof.redChecks, ["backup"]);
  assert.equal(backupRed.inspected?.binding?.releaseId, "candidate");
  assert.deepEqual(backupRed.inspected?.redChecks, ["backup"]);

  // Any other failing check refuses the trial by name before registering a throwaway account.
  const runtimeRed = await capture(files, {
    trial,
    checks: { backup: { ok: false, code: "backup_scheduler_unhealthy" }, runtime: { ok: false }, modelGateway: { ok: false } },
  });
  assert.notEqual(runtimeRed.result.code, 0);
  assert.equal(runtimeRed.readyChecks, 1);
  assert.equal(runtimeRed.registrations, 0);
  assert.equal(runtimeRed.proof, undefined);
  assert.match(runtimeRed.result.stderr, /release trial readiness failed: modelGateway, runtime/);
});
