import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const driver = fileURLToPath(new URL("../../../scripts/ops/capability-acceptance.mjs", import.meta.url));
const mock = `
  import assert from "node:assert/strict";
  import { appendFileSync } from "node:fs";
  const terminal = { id: "blind-run", sessionId: "blind-session", status: "succeeded", artifacts: ["review.md"] };
  let toolReads = 0;
  globalThis.fetch = async (url, options) => {
    const address = new URL(url);
    assert.equal(address.hostname, "offline.invalid");
    assert.ok(!Object.keys(options.headers).some(key => /^(from|contact|email)$/i.test(key)));
    const route = address.pathname + address.search;
    appendFileSync(process.env.BLIND_TEST_REQUESTS, route + "\\n");
    let data = {};
    let status = 200;
    switch (route) {
      case "/api/auth/register":
        return Response.json({ data: { csrfToken: "synthetic" } }, { status: 201, headers: { "set-cookie": "fake=only" } });
      case "/api/projects": status = 201; break;
      case "/api/agents": data = [{ id: "peer-review", version: "1", runtimeAgent: "mock" }]; break;
      case "/api/research-sessions/blind-session": break;
      case "/api/agent-runs/dispatch":
        assert.equal(JSON.parse(options.body).text, "Standalone prompt");
        assert.equal(JSON.parse(options.body).automated, true);
        status = 202;
        data = terminal;
        break;
      case "/api/commands/read_artifact": data = { data: "Offline artifact", encoding: "utf8" }; break;
      case "/api/research-sessions/blind-session/history?runId=blind-run&include=tools":
        toolReads++;
        data = {
          runId: "blind-run", sessionId: "blind-session", available: true, partial: false,
          messages: [
            { role: "user", sessionId: "blind-session", parts: [{ type: "text", text: "User prompt" }] },
            { role: "assistant", sessionId: "blind-session", parts: [{ type: "text", text: "Assistant answer" }] },
            { role: "assistant", sessionId: "child", parts: [{ type: "text", text: "Child text" },
              { type: "tool", tool: "mcp__evimed__research_knowledge_search", status: "completed", input: "Discard tool arguments" }] },
          ],
        };
        if (process.env.BLIND_TEST_TRACE === "fallback") { status = 404; data = null; }
        if (process.env.BLIND_TEST_TRACE === "delayed" && toolReads === 1) data = { available: false, reason: "not_captured" };
        break;
      case "/api/research-sessions/blind-session/history?runId=blind-run":
        data = { sessionId: "blind-session", messages: [{ role: "assistant", text: "Fallback answer" }], partial: false };
        break;
      case "/api/account": break;
      default: assert.fail("Unexpected request " + route);
    }
    return Response.json({ data }, { status });
  };
`;

function fixture(t, mode) {
  const work = mkdtempSync(path.join(os.tmpdir(), "blind-driver-"));
  t.after(() => rmSync(work, { force: true, recursive: true }));
  const outfile = path.join(work, "results");
  const requestFile = path.join(work, "requests.txt");
  const loader = path.join(work, "fetch.mjs");
  const prompt = path.join(work, "prompt.txt");
  writeFileSync(loader, mock);
  writeFileSync(prompt, "Standalone prompt\n");
  writeFileSync(requestFile, "");
  const env = { ...process.env, BLIND_TEST_REQUESTS: requestFile, BLIND_TEST_TRACE: mode };
  const run = (args) => execFileSync(process.execPath, ["--import", loader, driver, "--capability", "peer-review",
    "--base", "https://offline.invalid", "--session", "blind-session", ...args], { env, timeout: 5000, stdio: "pipe" });
  return { run, outfile, prompt, requests: () => readFileSync(requestFile, "utf8").trim().split("\n").filter(Boolean) };
}

for (const mode of ["preserved", "delayed", "fallback"]) test(`standalone prompt captures ${mode} evidence and deletes its account`, t => {
  const f = fixture(t, mode);
  const args = ["--brief-id", "free-fixture-with-no-catalogue-entry", "--prompt-file", f.prompt, "--results-dir", f.outfile];
  f.run(args);
  const record = JSON.parse(readFileSync(path.join(f.outfile, "run.json"), "utf8"));
  const answer = JSON.parse(readFileSync(path.join(f.outfile, "answer.json"), "utf8"));
  assert.equal(record.outcome.status, "succeeded");
  assert.equal(record.brief, args[1]);
  assert.deepEqual(answer, mode !== "fallback" ? {
    messages: ["Assistant answer"], tools: [{ tool: "mcp__evimed__research_knowledge_search", status: "completed" }],
    partial: false, source: "preserved",
  } : { messages: ["Fallback answer"], tools: null, partial: false, source: "history" });
  assert.equal(readFileSync(path.join(f.outfile, "deliverable/review.md"), "utf8"), "Offline artifact");
  assert.equal(f.requests().at(-1), "/api/account");
  const before = f.requests();
  assert.throws(() => f.run(args), /EEXIST/);
  assert.deepEqual(f.requests(), before);
});

test("standalone label without an isolated prompt and output is rejected before fetch", t => {
  const f = fixture(t, "preserved");
  for (const args of [
    ["--brief-id", "free-fixture", "--results-dir", f.outfile],
    ["--brief-id", "../escape", "--prompt-file", f.prompt, "--results-dir", f.outfile],
    ["--brief", "catalogued", "--brief-id", "free-fixture", "--prompt-file", f.prompt, "--results-dir", f.outfile],
  ]) assert.throws(() => f.run(args), /--brief-id requires/);
  assert.deepEqual(f.requests(), []);
});
