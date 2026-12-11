// Who may write a project's run ledger, and what the finish of a run journals (C-09, C-02, E2-A2). Static checks over the source, each
// asserting that its scan found what it scans.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { questionWaitingInboxItem, questionWaitingKey } from "../src/notificationService.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const openScience = path.resolve(here, "../../..");

/** Every .mjs under a directory, without node_modules and tests. @param {string} dir @returns {Promise<string[]>} */
async function sources(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.name === "node_modules" || entry.name === "test" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await sources(full));
    else if (entry.name.endsWith(".mjs")) found.push(full);
  }
  return found;
}

const WRITE_CALL = /\b(writeFile|appendFile|createWriteStream|writeJsonFileAtomic\w*|writeFileAtomic\w*|rename|truncate)\s*\(/;

test("C-09 exactly one module writes a project's runs.jsonl, and only the composition root constructs a run store that writes", async () => {
  const files = [
    ...await sources(path.join(openScience, "apps/server/src")),
    ...await sources(path.join(openScience, "scripts")),
    ...await sources(path.join(openScience, "packages")),
  ];
  assert.ok(files.length > 500, `the scan read the server, the scripts and the packages (${files.length} files)`);
  const naming = [];
  const writers = [];
  const constructing = [];
  const appending = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const relative = path.relative(openScience, file);
    if (text.includes("runs.jsonl")) {
      naming.push(relative);
      if (WRITE_CALL.test(text)) writers.push(relative);
    }
    if (/new AgentRunStore\(/.test(text)) constructing.push(relative);
    if (/import \{[^}]*\bappendRunLedgerEvent\b/.test(text)) appending.push({ relative, text });
  }
  assert.ok(naming.includes("apps/server/src/agentRuns.mjs") && naming.length >= 2, `modules naming the ledger: ${naming.join(", ")}`);
  assert.deepEqual(writers, ["apps/server/src/agentRuns.mjs"], "only the run store writes the ledger file");
  assert.deepEqual(constructing.sort(), ["apps/server/src/server.mjs", "scripts/ops/learned-method-sources.mjs"].sort());
  // The ops script's store only reads: every use of it is `.list(`.
  const script = await readFile(path.join(openScience, "scripts/ops/learned-method-sources.mjs"), "utf8");
  const uses = [...script.matchAll(/\bagentRuns\.(\w+)\(/g)].map((match) => match[1]);
  assert.ok(uses.length > 0, "the script's uses of its store were found");
  assert.deepEqual([...new Set(uses)], ["list"], "the ops script never writes through its run store");
  // Inside the run store, the ledger file is written by the one append path.
  const store = await readFile(path.join(openScience, "apps/server/src/agentRuns.mjs"), "utf8");
  assert.equal([...store.matchAll(/async function writeNextLedger\(/g)].length, 1);
  // The one export of that append (the walk's fixture seeds a finished run into a live app) is called under the same process's
  // project storage lock, never as a second process.
  assert.deepEqual(appending.map((item) => item.relative), ["scripts/ops/walk-fixture/runs.mjs"]);
  for (const { text } of appending) assert.match(text, /withProjectStorageMutation\(project, \(\) => appendRunLedgerEvent\(/);
  assert.ok([...store.matchAll(/withProjectStorageMutation\(/g)].length > 3, "ledger appends run under the project storage lock");
});

test("C-02 every effect of a run's finish is a journaled step, and the decision read is not", async () => {
  const server = await readFile(path.join(openScience, "apps/server/src/server.mjs"), "utf8");
  const start = server.indexOf("async function completeFinishedRun(project, run, journal) {");
  assert.ok(start > 0, "the finish's steps were found");
  const end = server.indexOf("\n  runFinished = new RunFinishedJobs(", start);
  const body = server.slice(start, end);
  for (const step of ["memory.native_turn_commit", "results.capture", "usage.late_attribution", "vcr.complete", "geo.complete", "credits.settle",
    "goals.round", "teams.round", "inbox.run_finished", "run.transcript", "learning.triggers"]) {
    assert.match(body, new RegExp(`step\\("${step.replace(".", "\\.")}"`), `${step} is journaled`);
  }
  assert.match(body, /journal\.once\(name, \(\) => stepOnce\(name, work\)\)/, "step goes through the journal");
  assert.match(body, /stepOnce\("clinical\.context"/, "the privacy read is asked again, never skipped as already done");
  assert.match(body, /\} finally \{\n\s+await step\("credits\.settle", \(\) => settleCharge\(\)\);/, "the settlement's safety net is the same journaled step");
  // No effect is awaited bare: the orchestrators' and the inbox's calls are inside steps.
  for (const bare of [/\n {6}await vcr\.orchestrator\.onRunFinished/, /\n {6}await geo\.orchestrator\.onRunFinished/, /\n {6}await trackLearningWrite\(/, /\n {6}await attributeLateCalls\(/]) {
    assert.doesNotMatch(body, bare);
  }
  assert.match(server, /onRunFinished: \(project, run\) => \(runFinished \? runFinished\.runNow\(project, run\)/);
});

test("E2-A2 the waiting-question item is one per question, in plain words, and opens the conversation", () => {
  const item = questionWaitingInboxItem({ id: "proj" }, { id: "run_1", title: "SGLT2 抑制剂对心衰住院的影响综述" }, "call_7");
  assert.equal(item.noticeType, "question");
  assert.equal(item.idempotencyKey, questionWaitingKey("run_1", "call_7"));
  assert.notEqual(questionWaitingKey("run_1", "call_7"), questionWaitingKey("run_1", "call_8"), "a second question is its own item");
  assert.deepEqual(item.actions, [{ id: "open", label: "打开对话", style: "primary" }]);
  assert.match(item.title, /[一-鿿]/);
  for (const text of [item.title, item.body]) assert.doesNotMatch(text, /ask_user|kernel|DSH|run_|call_|turn/i, "no internal names reach the person");
});
