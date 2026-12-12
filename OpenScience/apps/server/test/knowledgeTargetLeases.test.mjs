// E7 C-11 / E2 consistency-3: since OpenViking v0.5.3 a knowledge-page write-back is a download, a compare and a write in two
// requests. For any interleaving of compiles and write-backs on one target, a write-back's write lands only on the bytes it was checked
// against (a compile's pages are never overwritten silently), and every write-back either lands or is refused by name — so neither the
// person's edit nor the compile is lost without a record.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import fc from "fast-check";

import { createTargetLeases, leasesConflict } from "../src/knowledgeTargetLeases.mjs";
import { projectWikiUri } from "../src/openVikingLayout.mjs";
import { OpenVikingResources } from "../src/openVikingResources.mjs";

const USER = "user-1";
const PROJECT = "project-1";
const WIKI = projectWikiUri(USER, PROJECT);
const PAGE = `${WIKI}/topic.md`;
const sha = (/** @type {Buffer | string} */ value) => createHash("sha256").update(value).digest("hex");

/**
 * An engine whose every request yields to the fast-check scheduler, so the property explores the orders of the requests. A compile,
 * once submitted, rewrites the page at a scheduled moment and then ends; a write that lands on bytes other than the ones its caller
 * checked is a silent overwrite and is recorded.
 * @param {any} s the scheduler @param {Map<string, string>} expectedFor the hash each write-back was checked against, by its content
 */
function engine(s, expectedFor) {
  const pages = new Map([[PAGE, Buffer.from("v0")]]);
  /** @type {Map<string, { status: string }>} */
  const tasks = new Map();
  /** @type {string[]} */ const overwrites = [];
  let compiles = 0;
  const client = {
    configured: true,
    /** @param {any} request */
    async request(request) {
      await s.schedule(Promise.resolve(), `${request.method ?? "GET"} ${request.path}`);
      if (request.path === "/api/v1/content/download") {
        const bytes = pages.get(request.query.uri);
        if (!bytes) throw Object.assign(new Error("gone"), { code: "memory_index_not_found" });
        return { bytes: Buffer.from(bytes) };
      }
      if (request.path === "/api/v1/content/batch-write") {
        const [operation] = request.body.operations;
        const current = sha(pages.get(operation.uri) ?? "");
        if (current !== expectedFor.get(operation.content)) overwrites.push(`${operation.content} over ${pages.get(operation.uri)}`);
        pages.set(operation.uri, Buffer.from(operation.content));
        return { result: {} };
      }
      if (request.path === "/api/v1/compile") {
        compiles += 1;
        const taskId = `task-${String(compiles).padStart(8, "0")}`;
        tasks.set(taskId, { status: "running" });
        // The engine's own work, after the submission answered: it rewrites the page, then the task ends.
        void s.schedule(Promise.resolve(), `compile ${taskId} writes`).then(() => {
          pages.set(PAGE, Buffer.from(`compiled-by-${taskId}`));
          return s.schedule(Promise.resolve(), `compile ${taskId} ends`);
        }).then(() => { tasks.set(taskId, { status: "completed" }); });
        return { result: { task_id: taskId, status: "running" } };
      }
      const polled = /^\/api\/v1\/tasks\/([\w-]+)$/.exec(request.path);
      if (polled) return { result: { task_id: polled[1], status: tasks.get(polled[1])?.status ?? "completed" } };
      throw new Error(`unexpected ${request.path}`);
    },
  };
  return { client, pages, overwrites };
}

/** A lease port that never refuses: the arrangement before the fix, for the control run. */
const noLeases = { acquire: async () => "always", release: async () => {} };

/**
 * One scenario: `writers` write-backs (each checked against the page as it is when it starts) and `compiles` compiles, each polled
 * until it ends, all interleaved by the scheduler.
 * @param {any} s @param {number} writers @param {number} compiles @param {any} [leases]
 */
async function scenario(s, writers, compiles, leases = undefined) {
  /** @type {Map<string, string>} */
  const expectedFor = new Map();
  const double = engine(s, expectedFor);
  const resources = new OpenVikingResources({ client: double.client, ...(leases ? { leases } : {}) });
  /** @type {string[]} */ const outcomes = [];
  const writeBack = async (/** @type {number} */ index) => {
    await s.schedule(Promise.resolve(), `writer ${index} starts`);
    const content = `edit-${index}`;
    const base = double.pages.get(PAGE);
    expectedFor.set(content, sha(base ?? ""));
    try { await resources.writePage(USER, PAGE, content, { expectedSha256: sha(base ?? "") }); outcomes.push("written"); }
    catch (error) { outcomes.push(/** @type {any} */ (error).code); }
  };
  const compile = async (/** @type {number} */ index) => {
    await s.schedule(Promise.resolve(), `compile ${index} starts`);
    let task;
    try { task = await resources.submitCompile(USER, { from: [`${WIKI}/../sources`.replace("/wiki/..", "")], to: WIKI, skill: "llm-wiki", idempotencyKey: `key-${index}` }); }
    catch (error) { outcomes.push(/** @type {any} */ (error).code); return; }
    outcomes.push("compiled");
    for (let polls = 0; polls < 50 && !task?.terminal; polls += 1) task = await resources.task(USER, task.taskId);
  };
  const work = Promise.all([...Array.from({ length: writers }, (_, i) => writeBack(i)), ...Array.from({ length: compiles }, (_, i) => compile(i))]);
  // Release scheduled steps until every write-back and compile has answered (a step scheduled after a few microtasks is still released).
  await s.waitFor(work);
  return { outcomes, overwrites: double.overwrites, resources };
}

test("C-11 property: for any interleaving of compiles and write-backs on one target, no write lands on bytes it was not checked against", async () => {
  let runs = 0;
  let refusedBusy = 0;
  let written = 0;
  await fc.assert(fc.asyncProperty(fc.scheduler(), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 2 }), async (s, writers, compiles) => {
    const { outcomes, overwrites, resources } = await scenario(s, writers, compiles);
    assert.deepEqual(overwrites, [], "a compile's page was overwritten without a check");
    for (const outcome of outcomes) assert.ok(["written", "compiled", "knowledge_target_busy", "knowledge_page_engine_changed"].includes(outcome), outcome);
    assert.equal(outcomes.length, writers + compiles, "every write-back and compile answered");
    // Every lease was given back: a compile whose task was seen ended, and every write-back.
    assert.deepEqual(/** @type {any} */ (resources.leases).held(), []);
    refusedBusy += outcomes.filter((outcome) => outcome === "knowledge_target_busy").length;
    written += outcomes.filter((outcome) => outcome === "written").length;
    runs += 1;
  }), { numRuns: 200 });
  assert.equal(runs, 200);
  assert.ok(refusedBusy > 0 && written > 0, `both a refusal and a landed write were generated (${refusedBusy}/${written})`);
});

test("C-11 control: without the shared lease the same search finds a write that lands on a compile's newer page", async () => {
  await assert.rejects(fc.assert(fc.asyncProperty(fc.scheduler(), async (s) => {
    const { overwrites } = await scenario(s, 1, 1, noLeases);
    assert.deepEqual(overwrites, []);
  }), { numRuns: 300 }), "the read-then-write gap is real, and the property sees it");
});

test("C-11: the lease rules — a compile covers its pages, a write covers its page, a dead holder is taken over, a re-submission re-enters", async () => {
  let clock = 0;
  const leases = createTargetLeases({ now: () => clock });
  const compile = await leases.acquire(USER, WIKI, "compile", 1000, "key-a");
  assert.ok(compile);
  assert.equal(await leases.acquire(USER, PAGE, "write", 1000), null, "a page under a compiling target is busy");
  assert.equal(await leases.acquire(USER, WIKI, "compile", 1000, "key-b"), null, "a second compile of the target is busy");
  assert.equal(await leases.acquire(USER, WIKI, "compile", 1000, "key-a"), "key-a", "the same compile re-submitted re-enters");
  assert.ok(await leases.acquire("another-user", PAGE, "write", 1000), "another user's pages are another user's");
  clock = 2000;
  const write = await leases.acquire(USER, PAGE, "write", 1000);
  assert.ok(write, "an expired compile lease is taken over");
  assert.equal(await leases.acquire(USER, WIKI, "compile", 1000), null, "a compile waits for a write-back of one of its pages");
  await leases.release(USER, PAGE, "not-the-token");
  assert.equal(await leases.acquire(USER, WIKI, "compile", 1000), null, "only the holder's token gives a lease back");
  await leases.release(USER, PAGE, /** @type {string} */ (write));
  assert.ok(await leases.acquire(USER, WIKI, "compile", 1000));
  assert.equal(leasesConflict(`${WIKI}-other`, "compile", PAGE, "write"), false, "a sibling directory with a shared prefix is not covered");
});
