// Built, tested, and actually wired.
//
// `runtimeManager.capsuleService` was never assigned in the composition root,
// so the capsule method mount was dark in every real deployment while its own
// tests stayed green — a whole feature that existed everywhere except in the
// one place that runs. Every service the learning loop adds is exposed to the
// same failure, and a unit test of a service cannot see it. So this file reads
// the composition root as text and asserts each piece is reachable from it.
//
// And then the same failure happened here anyway, one level in. Every learning
// service was imported, constructed, started, drained and closed — this file
// asserted all five — and `recordObservation` still had no caller, so the
// counters every promotion reads stayed at zero forever. Reachable is not fed.
// The last test in this file is the one that would have caught it, and it is
// written against the producers rather than the services.
//
// A source scan is a weak test in general and the right one here: the thing
// being asserted is *that a name appears in a list*, and the lists
// (`pauseRecurringWork`, `backgroundOperations`, the start and close blocks)
// are read by name at runtime too.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const serverSource = await readFile(new URL("../src/server.mjs", import.meta.url), "utf8");

// The run's finishing steps. Since 2026-12-11 the run ledger's terminal hook is the fast path of a durable job (`runFinishedJobs.mjs`,
// C-02): `onRunFinished` hands the run to `runFinished.runNow`, whose `complete` is `completeFinishedRun`, or, with no product database,
// calls `completeFinishedRun` itself. The steps the tests below read are that function's body, and this first holds that the terminal
// hook still reaches it on both paths — the composition these tests are about, one level further in.
function finishingSteps() {
  assert.match(serverSource, /onRunFinished: \(project, run\) => \(runFinished \? runFinished\.runNow\(project, run\) : completeFinishedRun\(project, run, new RunFinishedJournal\(\)\)\),/,
    "the terminal hook no longer reaches the finishing steps on both paths; this test now checks nothing");
  assert.match(serverSource, /runFinished = new RunFinishedJobs\(\{\s*jobs: productJobs,\s*complete: completeFinishedRun,/,
    "the durable finish no longer runs the finishing steps");
  const body = /async function completeFinishedRun\(project, run, journal\) \{[\s\S]*?\n  \}\n/.exec(serverSource)?.[0] ?? "";
  assert.ok(body.length > 5_000 && /\} finally \{\s*await step\("credits\.settle", \(\) => settleCharge\(\)\);\s*\}\s*\}\n$/.test(body),
    "completeFinishedRun is gone or no longer ends with its settlement; this test now checks nothing");
  return body;
}

test("every learning module the loop needs is imported by the composition root", () => {
  for (const module of [
    "./runTranscripts.mjs",
    "./learningService.mjs",
    "./learningRuntime.mjs",
    "./learningRoutes.mjs",
    "./methodDistillationRuns.mjs",
    "./methodConsolidation.mjs",
    "./learningWorker.mjs",
    "./learningTriggers.mjs",
    "./recordedGateway.mjs",
  ]) {
    assert.match(serverSource, new RegExp(`from "${module.replace(".", "\\.")}"`), `${module} is never imported`);
  }
});

test("the learning worker is in all four lists that decide whether it runs", () => {
  // Constructed, started, drained for maintenance, closed on shutdown, and
  // counted as background work. Missing from the drain list, it keeps claiming
  // jobs straight through a maintenance window and nothing reports it; missing
  // from `backgroundOperations`, a drain believes the system is idle mid-job.
  assert.match(serverSource, /learningWorker = new LearningWorker\(\{/);
  assert.match(serverSource, /learningWorker\?\.start\(\);/);
  assert.match(serverSource, /await learningWorker\?\.close\(\);/);
  assert.match(serverSource, /learningWorker\?\.status\?\.\(\)\.running,/);
  const drain = /const pauseRecurringWork = \(\) => \{[\s\S]*?\n  \};/.exec(serverSource);
  assert.ok(drain, "pauseRecurringWork is gone; this test now checks nothing");
  const timerLists = [...drain[0].matchAll(/for \(const worker of \[([^\]]*)\]\)/g)].map((match) => match[1]);
  assert.equal(timerLists.length, 2, "the drain no longer clears two kinds of timer");
  for (const list of timerLists) {
    assert.match(list, /learningWorker/, `the drain list ${JSON.stringify(list)} omits the learning worker`);
  }
});

test("the transcript is captured before anything can decide not to", () => {
  const hook = finishingSteps();
  const capture = hook.indexOf("persistRunTranscript");
  const internalGuard = hook.lastIndexOf("if (internalFor(project.userId, project.id)) {");
  assert.ok(capture > 0, "the terminal hook no longer persists the transcript");
  assert.ok(internalGuard > 0, "the internal-project early-return is gone");
  assert.ok(capture < internalGuard,
    "the transcript capture moved below the early returns; a run of an internal project or an internal agent would stop being recorded");
});

test("the transcript capture and the distill enqueue each report their own failure", async () => {
  const hook = finishingSteps();
  // A throw inside this callback is caught by finishInternal and then caught
  // again, so a step that does not audit for itself fails invisibly.
  assert.match(hook, /securityAudit\(config, "run\.transcript\.persist", "failed"/);
  // Every other step is wrapped once: a throw is audited under the step's own name and counted, then journaled as attempted
  // (`RunFinishedJournal.once`), so the steps behind it still run and a job taken over after a crash does not run it again.
  assert.match(hook, /const stepOnce = async \(\/\*\* @type \{string\} \*\/ name, [^\n]*\) => \{[\s\S]*?runMetrics\.stepFailed\(name\);[\s\S]*?securityAudit\(config, "run\.completion\.step", "failed"/);
  assert.match(hook, /const step = \(\/\*\* @type \{string\} \*\/ name, [^\n]*\) => journal\.once\(name, \(\) => stepOnce\(name, work\)\);/);
  // The enqueue moved into learningTriggers.mjs, which audits through the
  // function the composition root hands it.
  const triggers = await readFile(new URL("../src/learningTriggers.mjs", import.meta.url), "utf8");
  assert.match(triggers, /this\.audit\("learning\.distill\.enqueue"/);
  assert.match(serverSource, /learningTriggers = new LearningTriggers\(\{[\s\S]*?audit: \(event, detail\) => securityAudit\(config, event, "failed", detail\)/);
});

test("the lessons are queued from the terminal hook by themselves", () => {
  // The loop never started under defaults: one producer needed two clicks on
  // one deliverable, the other a server-side repair round that defaults to 0
  // (2026-09-19 proposal §2, fact 3). The rules live in learningTriggersFor
  // and are tested there; this asserts the hook actually calls them — wired is
  // not fed. (Until 2026-10-25 the hook first ran the platform's own memory extraction and queued the lessons after it, with the
  // corrections it reported; what a person corrected now reaches the loop through its own evidence, `learningEvidence.mjs`.)
  const hook = finishingSteps();
  assert.match(hook, /await step\("learning\.triggers", \(\) => learningTriggers\?\.afterRun\(project, run\)/);
  const afterRun = hook.indexOf("learningTriggers?.afterRun(project, run)");
  // The guard that keeps the platform's own projects out of lessons is the last of its kind, below the transcript branch.
  const internalGuard = hook.lastIndexOf("if (internalFor(project.userId, project.id)) {");
  assert.ok(internalGuard > 0 && internalGuard < afterRun,
    "any run in an internal project (an evaluation harness's among them) never queues a lesson");
  // A conversation that read a clinical source is checked like any other (the reply check is a notice that holds nothing back,
  // B1-reply) and seeds no lessons: its guard sits below the reply check and above the queue.
  const replyCheck = hook.indexOf("review.service.considerReply(");
  const clinicalGuard = hook.indexOf("if (!reusableClinicalContext) {", replyCheck);
  assert.ok(replyCheck > internalGuard && clinicalGuard > replyCheck && clinicalGuard < afterRun,
    "a clinical conversation's reply is checked, and the same conversation never queues a lesson");
});

test("background work in an internal project never reaches the inbox as a person's research", () => {
  // 2026-09-21: 20 of the acceptance account's 24 unread items were lessons,
  // sources and their failures — 「9月21日完成 8 项研究：从已完成运行中提炼可复用方法」.
  // Since 2026-09-24 evaluations and scheduled runs leave no item either, not
  // even a quiet one (plan 2026-09-23 §5.8); the rule itself is
  // `runFinishedReachesInbox`, tested in runFinishedNotice.test.mjs, and this
  // asserts the hook hands it every one of its inputs from where they live.
  const hook = finishingSteps();
  assert.match(hook, /if \(notificationService && runFinishedReachesInbox\(run, \{\s*internalProject: internalFor\(project\.userId, project\.id\),\s*automated: automatedRun\(run\),\s*\}\)\) await step\("inbox\.run_finished", /);
  assert.doesNotMatch(hook, /silent/, "nothing is recorded quietly any more");
});

test("a shutdown tells the learning worker first, before it closes anything a job is waiting on", () => {
  // Otherwise what the shutdown ends reads as the job's own failure and costs one
  // of its three attempts — one per release.
  const close = /async close\([^\n]*\) \{[\s\S]*?\n    \},/.exec(serverSource.slice(serverSource.indexOf("runtimeUi.listen();")))?.[0] ?? "";
  const interrupt = close.indexOf("learningWorker?.interrupt();");
  const closed = close.indexOf("await learningWorker?.close();");
  assert.ok(interrupt > 0 && closed > interrupt, "interrupt() must come before the worker is closed in close()");
  assert.equal(close.indexOf("evaluationAbortControllers"), -1, "there is no paired evaluation left to abort");
});

test("the counters have a producer, which is the whole difference between wired and working", () => {
  // Each of these names is a counter movement no other code path can make.
  // Without the first two, `learning.counts` never leaves zero and the harm
  // test has no run to read, so a distillation loop that runs every night can
  // never retire anything it writes, however badly it goes.
  assert.match(serverSource, /const recordMethodUse = async \(\{ project, run, sessions \}\) => \{/);
  assert.match(serverSource, /learningService\.recordObservation\(/, "no producer for the success counters");
  assert.match(serverSource, /learningService\.recordEligible\(/, "no producer for the denominator");
  assert.match(serverSource, /const observedSessions = methodObservationSessionsForRun\(\{ run, projection, sessions \}\);\s*const derived = runMethodObservations\(\{ run, projection, methods, sessions: observedSessions \}\);/,
    "the counter producer must receive only the sessions attributed to the current run");
  assert.match(serverSource, /methodsLoaded: derived\.methodsLoaded/, "the ledger's mounted-method receipt has no writer");
  // The read-without-delegation signal is derived and then fed to the audit
  // ledger. Derived and unfed would be the open-domain line looking unused
  // again, which is the state this signal was added to end.
  assert.match(serverSource, /if \(derived\.invokedWithoutMount\.length\) \{[\s\S]*?securityAudit\(config, "learning\.observation\.record", "unmounted"/,
    "a method the run read without delegating leaves no trace");
  // An audit line is visible to an operator and invisible to the loop. The
  // ledger write is the half that keeps `retirementProposal` from reading a
  // method the non-delegating answer line opens daily as idle.
  assert.match(serverSource, /learningService\.recordRead\(project\.userId, entry\.id, readAt\)/,
    "no producer for the read counter, so the reading never reaches the retirement rule");

  // Fed from the same terminal hook that captured the transcript, and inside
  // the tracked write: it reads the run's projection and the sessions, both of
  // which stop being readable once the container is released.
  const hook = finishingSteps();
  const capture = hook.indexOf("persistRunTranscript");
  const feed = hook.indexOf("await recordMethodUse(");
  assert.ok(feed > 0, "the terminal hook no longer feeds the counters");
  assert.ok(capture < feed, "the feed must follow the capture that proves the sessions were readable");
  assert.match(hook.slice(0, feed), /await step\("run\.transcript", \(\) => trackLearningWrite\(/,
    "an untracked feed can outlive close and write into a store that has gone away");
});

test("the projection the feed attributes against is the run's own, not whatever is on disk", () => {
  // Attribution names deliverables. A projection belonging to a different run
  // holds different deliverable ids, and the failure would not be an error —
  // it would be confident credit assigned to the wrong work.
  // What is read is the run's own (`runWorkflowProjection` scopes it to the run); with none, only what the control plane itself gave the
  // conversation counts, and its deliverables are not invented.
  assert.match(serverSource, /await agentRuns\.runWorkflowProjection\(project, run\)/);
  assert.match(serverSource, /if \(!read && !given\.length\) return;/);
  assert.match(serverSource, /const projection = \{ \.\.\.\(read \?\? \{\}\),/);
});

test("the evaluation corpus has a producer, and the control plane is not it", async () => {
  // Two halves that must stay apart. The run side writes receipts into the
  // project's own meta directory on every finished run; the corpus file that
  // decides what the paired evaluation may build tasks on is merged by hand.
  // A server able to append to that file would be a system quietly widening
  // what it is measured against.
  assert.match(serverSource, /await persistExecutedToolEdges\(\{ project, run, sessions \}\)/);
  assert.ok(!/executed-edges/.test(serverSource), "nothing in the running system may touch the corpus file");
  const module = await readFile(new URL("../src/toolExecutionEdges.mjs", import.meta.url), "utf8");
  // The corpus filename must not appear in any string the module evaluates.
  // Checked against code rather than the whole file, because the module's own
  // comment explains which corpus it feeds and that is exactly the sentence a
  // reader needs; forbidding the words would have cost the explanation.
  const code = module.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/executed-edges/.test(code), "the receipt writer must not know where the corpus lives");
  assert.ok(!/evals/.test(code));
  // And the claim it records is the decidable one. A `semantic` receipt would
  // be a judgement filed as a measurement.
  assert.ok(!/type: "semantic"/.test(module));
});

test("the retention knob has a caller, and it runs whether or not the loop is spending", async () => {
  // `TRANSCRIPT_RETENTION_DAYS` was configuration with no reader: a deployment
  // could set it and every project would still keep every conversation forever.
  assert.match(serverSource, /maintain: async \(\) => \{/);
  assert.match(serverSource, /pruneRunTranscripts\(project, \{ retentionDays: config\.transcriptRetentionDays, beforeRemove: runId => invalidateRsiSource\(/);
  const worker = await readFile(new URL("../src/learningWorker.mjs", import.meta.url), "utf8");
  // On the reconcile timer, not inside `tick` — `tick` returns early when the
  // loop is disabled or outside its spending window, and deleting old files is
  // not spending. A deployment that switched the loop off after trying it is
  // exactly the one whose transcripts nobody would otherwise prune.
  assert.match(worker, /\.then\(\(\) => this\.maintain\(\)\)/);
  const reconcile = /async reconcile\(\) \{[\s\S]*?\n  \}/.exec(worker);
  assert.ok(reconcile, "reconcile is gone; this test now checks nothing");
  assert.ok(!/claimBlockedReason/.test(reconcile[0]), "maintenance must not be gated on the spending window");
});

test("the library cap reaches the nightly proposals, not just the domain", async () => {
  const service = await readFile(new URL("../src/learningService.mjs", import.meta.url), "utf8");
  assert.match(service, /libraryEvictions\(/, "an unbounded library is the failure mode with no symptom");
  // Applied to what survives the per-method rules, so a method already proposed
  // is not proposed twice with two different reasons.
  assert.match(service, /const proposed = new Set\(proposals\.map/);
});

test("the method routes are dispatched, and there is no route that approves anything", async () => {
  assert.match(serverSource, /if \(await learningRoutes\(req, res\)\) return;/);
  const routes = await readFile(new URL("../src/learningRoutes.mjs", import.meta.url), "utf8");
  assert.ok(!/"approve"/.test(routes), "an approve route would be the approval queue the design refuses");
  assert.ok(!/service\.approve\(/.test(routes), "no route may call approve; promotion happens against evidence in the nightly job");
  for (const route of ["retire", "rollback"]) {
    assert.match(routes, new RegExp(`parts\\[1\\] === "${route}"`), `${route} is the reversal the design promises`);
  }
});

test("the public-source gateway can be pointed at fixtures without changing the gateway", () => {
  assert.match(serverSource, /resolveGatewayFetch\(process\.env, overrides\.publicSourceFetch \?\? globalThis\.fetch\)/);
  assert.match(serverSource, /fetchImpl: gatewayFetch,/);
});

test("the learning loop is on by default, and every spend it can reach is still bounded", async () => {
  const config = await readFile(new URL("../src/config.mjs", import.meta.url), "utf8");
  // It was off while it was a feature nobody had asked for. It is on now
  // because its own counters are the production distribution that the
  // retirement window and the contribution floor are meant to be calibrated
  // against, and a knob that must be found before any evidence accumulates
  // produces none.
  assert.match(config, /learningEnabled: overrides\.learningEnabled \?\? boolEnv\("OPEN_SCIENCE_LEARNING_ENABLED", true\)/);
  assert.match(serverSource, /if \(learningService && productJobs && config\.learningEnabled\)/);

  // On by default is only defensible while these three hold. Each is what
  // keeps "on" from meaning "spends whatever it likes".
  assert.match(config, /learningConcurrency: Number\(overrides\.learningConcurrency \?\? process\.env\.OPEN_SCIENCE_LEARNING_CONCURRENCY \?\? 2\)/,
    "an unbounded concurrency would start a container per claimed job");
  assert.match(config, /learningWindow/, "without an off-peak window the loop pays peak price");
  // Every delivery is a lesson since 2026-09-20 (owner ruling: the loop starts
  // by itself, no clicks). What bounds that is the budget the learning runs
  // are charged against, and that nothing is queued from a transcript the
  // promotion rule would refuse.
  assert.match(config, /learningDailyLimitCny: Number\(overrides\.learningDailyLimitCny/, "a lesson per delivery needs a daily ceiling");
  assert.match(config, /learningWeeklyLimitCny: Number\(overrides\.learningWeeklyLimitCny/);
  const triggers = await readFile(new URL("../src/learningTriggers.mjs", import.meta.url), "utf8");
  assert.match(triggers, /if \(ledgerRun\.transcript\?\.completeness !== "complete"\) return "transcript_incomplete";/,
    "a lesson from a partial transcript would be paid for and then refused by the promotion rule");
});

test("a terminal write in flight is waited for before the store it writes into goes away", () => {
  // Found by a temp directory that would not remove: onRunFinished fires from
  // the run store's own monitor, so a transcript write can land after close was
  // asked for. In a test that races the directory removal; in production it
  // races the runtime teardown the write depends on.
  assert.match(serverSource, /const learningWrites = new Set\(\);/);
  // Awaited through its step of the run's finish (`step` awaits `journal.once`, which awaits the work it is handed).
  assert.match(serverSource, /await step\("run\.transcript", \(\) => trackLearningWrite\(\(async \(\) => \{/);
  const close = /async close\([^\n]*\) \{[\s\S]*?\n    \},/.exec(serverSource);
  assert.ok(close, "close is gone; this test now checks nothing");
  // A loop, not one snapshot: a run reaching its terminal hook while an earlier
  // write is being awaited is invisible to `[...learningWrites]` taken once.
  assert.match(close[0], /for \(let drain = 0; learningWrites\.size && drain < \d+; drain \+= 1\) \{/);
  const wait = close[0].indexOf("await Promise.allSettled([...learningWrites])");
  const runtimes = close[0].indexOf("await runtimeManager.closeAll()");
  const store = close[0].indexOf("await agentRuns.closeAll()");
  assert.ok(wait > 0, "close no longer waits for terminal learning writes");
  assert.ok(wait < runtimes, "the wait moved after the runtimes it depends on");
  // And after the store, because the store is what delivers terminal hooks: a
  // drain that runs first drains a set its producer is still adding to, and the
  // next hook writes into a directory that has already been removed.
  assert.ok(store > 0 && store < wait,
    "the run store must stop producing terminal hooks before the drain, or the drain proves nothing");
});

/* ---------------------------------------------------------- audit 2026-09-26 */

test("a project deletion hands its lessons to the learning project and is audited where it outlives the project", () => {
  // L-G1, L-G11: the method, its revisions and the waiting lessons went with
  // the project; the audit line went into the directory being removed.
  // The teardown is one function since the data-analysis API (REVIEWFIX2): `DELETE /api/projects/:id` and that API's `DELETE /analyses/:id`
  // both call it, so this reads it where it is and checks the route still goes through it.
  const begins = serverSource.indexOf("async function deleteResearcherProject(user, project) {");
  const handler = serverSource.slice(begins, serverSource.indexOf("// 「循证 GEO」 (geoService.mjs): composed only", begins));
  assert.ok(begins > 0 && handler.length > 500, "the deletion teardown moved; this test now checks nothing");
  const route = serverSource.slice(serverSource.indexOf('if (!action && req.method === "DELETE") {'),
    serverSource.indexOf('if (pathname.startsWith("/api/commands/") && req.method === "POST")'));
  assert.match(route, /await deleteResearcherProject\(user, project\)/, "the route no longer runs the teardown that hands the lessons over");
  assert.match(handler, /await ensureLearningProject\(store, user\)/);
  assert.match(handler, /beforeDelete: async \(client\) => \{[\s\S]*preserveProjectLessons\(\{ client, userId: user\.id, project, learningProject, runs: lessonRuns \}\)/,
    "inside the deletion's own transaction, before the project row goes");
  assert.match(handler, /securityAudit\(config, "project\.delete", "completed"/);
  assert.doesNotMatch(handler, /await audit\(\{ config, user, project \}, "project\.delete"/, "not into the project being removed");
});

test("the worker reads a moved lesson's run from the copy kept for it, and the hourly pass runs in the learning project", () => {
  const worker = serverSource.slice(serverSource.indexOf("learningWorker = new LearningWorker({"), serverSource.indexOf("maintain: async () => {"));
  assert.match(worker, /project\.id === LEARNING_PROJECT_ID \? archivedLessonRun\(project, runId\) : null/);
  const schedule = serverSource.slice(serverSource.indexOf("const scheduleConsolidation = async () => {"), serverSource.indexOf("consolidationScheduleRun = maintenanceMutation(schedule)"));
  assert.doesNotMatch(schedule, /project_id IS NOT NULL/, "every method is the account's, so a filter on its project finds none");
  assert.match(schedule, /projectId: LEARNING_PROJECT_ID/);
  assert.match(schedule, /await ensureLearningProject\(store, user\);/);
});

test("the hourly pass settles every account with evidence and consolidates every library, past the first 200", () => {
  // Audit 2026-11-03, D3 and D9: it read `ORDER BY user_id LIMIT 200` of the accounts holding a learned method and settled only those, so an
  // account with no method of its own never had its reactions to an official method counted, and the 201st account was never visited.
  const schedule = serverSource.slice(serverSource.indexOf("const scheduleConsolidation = async () => {"), serverSource.indexOf("consolidationScheduleRun = maintenanceMutation(schedule)"));
  assert.ok(schedule.length > 500, "the scheduler moved; this test now checks nothing");
  assert.doesNotMatch(schedule, /LIMIT 200/);
  assert.match(schedule, /for await \(const account of learningPassAccounts\(productDatabase\)\)/);
  const settle = schedule.indexOf("await methodApplied?.settleUser(account.userId)");
  const libraryOnly = schedule.indexOf("if (!account.library) continue;");
  const enqueue = schedule.indexOf('productJobs.enqueue(account.userId, "consolidate"');
  assert.ok(settle > 0 && settle < libraryOnly && libraryOnly < enqueue, "every account is settled; only a library is consolidated, after its settlement");
});

test("a stop reads the bounded run it releases, and the counters reach the metrics page", () => {
  // L-G6: a bounded run's finish released its runtime before writing the
  // transcript, so every one of them recorded `history_unavailable`.
  const begins = serverSource.indexOf("onRuntimeStopping: async (project");
  assert.notEqual(begins, -1, "the stop hook is where this test reads it");
  const ends = serverSource.indexOf("onRuntimeStop: (project,", begins);
  assert.ok(ends > begins, "the stop hook ends where the stop notification begins");
  const hook = serverSource.slice(begins, ends);
  assert.match(hook, /scheduleWakes\.observe\(project\)/);
  // An idle-only stop leaves a run admitted during the idle check to veto the stop; every other stop reads them all.
  assert.match(hook, /const runs = await agentRuns\.list\(project\);\s*running = runsToReadBeforeStop\(idleOnly \? runs\.filter\(run => run\.status !== "running"\) : runs, \{\s*boundedRunId: runtimeManager\.boundedRuntimeScope\(project\)\?\.runId \?\? null,/);
  // L-G5: the ledger's counts and the process counters, on the operator page
  // and beside the method list.
  assert.match(serverSource, /learning: \{ enabled: Boolean\(learningWorker\), counters: learningMetrics \}/);
  assert.match(serverSource, /learningMetricFamilies\(Boolean\(learning\?\.enabled\), learningLedger, learning\?\.counters \?\? null\)/);
  assert.match(serverSource, /runtimeManager\.learningMetrics = learningMetrics;/);
  assert.match(serverSource, /learningMetrics\.observeRun\(\{ loaded: derived\.methodsLoaded\.length, invoked: derived\.methodsInvoked\.length \}\)/);
  assert.match(serverSource, /summary: productDatabase && config\.learningEnabled \? \(userId\) => learningSummary\(productDatabase, userId, \{ consolidationQueue: config\.methodConsolidationQueueEnabled \}\) : null/);
  // L-G7: a run's attributions are read against the methods its runtime carried.
  assert.match(serverSource, /const family = learnedMethodFamilyForRuntime\(\{ projectId: String\(project\.id\), boundedRunId: run\.automated === true \? run\.dispatchId \?\? null : null \}\);/);
});

test("a routine's peers are read where they ran, and the evidence a routine is counted from is fed by the runs it is told of", () => {
  // The family is the feedback ledger's clean settled runs of one scope (learningEvidence.mjs), each with the project its transcript is in; the
  // rules are tested in learningTriggers.test.mjs and learningEvidence.test.mjs. This asserts the composition root hands the parts what they read.
  const triggers = serverSource.slice(serverSource.indexOf("learningTriggers = new LearningTriggers({"), serverSource.indexOf("learningWorker = new LearningWorker({"));
  assert.ok(triggers.length > 0, "the trigger construction is gone; this test now checks nothing");
  assert.match(triggers, /evidence: learningEvidence, onRefused: \(reason\) => learningMetrics\.observeTriggerRefused\(reason\)/);
  assert.match(triggers, /routinePeriodDays: config\.transcriptRetentionDays/, "a peer is never older than the transcript an induction reads");
  const distillation = serverSource.slice(serverSource.indexOf("const distillation = new MethodDistillationRuns({"), serverSource.indexOf("const consolidation = new MethodConsolidation({"));
  assert.match(distillation, /resolveProject: async \(userId, projectId\) => \{\s*const user = await store\.userById\(userId\);\s*return user \? store\.requireProject\(user, projectId\) : null;/);
  assert.match(distillation, /similarity: methodSimilarity,/, "the related methods are the nearest by meaning");
  assert.match(distillation, /resolveRun: async \(peerProject, runId\)/, "a peer is digested from its own ledger record");
  assert.match(serverSource, /learningWorker = new LearningWorker\(\{\s*jobs: productJobs, distillation, consolidation, evidence: learningEvidence,/);
});

test("what later became of a result has its producers: a correction and a recalculation reach the join, and a lesson is told what the run read", () => {
  // Constructed is not fed. The join (`methodFeedback.mjs`) carries a correction of a result, and a trusted
  // recalculation of it, to the methods the producing run read; a method's record has a second axis only if both
  // producers reach it, and a lesson from the correction can only narrow the method that was read if it is told which.
  assert.match(serverSource, /from "\.\/methodFeedback\.mjs"/);
  assert.match(serverSource, /const methodFeedback = learningService && config\.learningEnabled \? new MethodFeedbackService\(\{/);
  assert.match(serverSource, /new ResultReplayService\(\{[\s\S]*?compared: async input => \{\s*await methodFeedback\?\.fromReplay\(input\)/);
  assert.match(serverSource, /new ResultCorrectionService\(\{[\s\S]*?methods: \(\) => methodFeedback/);
  assert.match(serverSource, /usedMethods: methodFeedback \? \(project, run\) => methodFeedback\.usedForLesson\(project, run\) : null/);
  // The researcher's own switch and a capsule trial apply to it as to every other lesson.
  const join = serverSource.slice(serverSource.indexOf("const methodFeedback ="), serverSource.indexOf("const resultRoutes ="));
  assert.match(join, /memoryPausedFor\(memorySettings, project\.userId, project\.id, run\.sessionId\)/);
  assert.match(join, /!state\.learning && !state\.trial/);
});

test("the promotion of a person's method to the pack of everyone's is handed the independent-family harm check, a ledger to write its refusals in, and the moments it is told and ticked at", () => {
  // Constructed with neither, it would skip every check and say so on a counter nobody reads (review L14c): wired is not fed.
  const call = serverSource.slice(serverSource.indexOf("officialPromotion = createOfficialPromotion({"), serverSource.indexOf("learningService.onTookEffect = async"));
  assert.match(call, /harm: judgeService \? async \(\{ text \}\) => judgeService\.judge\("J23", \{ text \}, \{ \.\.\.await ensureEvidenceProject\(store\),/);
  assert.match(call, /module: "learning", limits: \{ daily: 0, weekly: 0, moduleDaily: 0 \}/, "no spend cap: method learning has none (owner 2026-10-10), the per-day count is the bound");
  assert.match(call, /audit: \(event, detail\) => securityAudit\(config, event, "recorded", detail\),/);
  assert.match(call, /recentGuestRun: async \(userId, runId\) => \(runId \? \(await guestMarkedRuns\(productDatabase, userId, \[runId\]\)\)\.has\(runId\) : false\)/, "a method learned in a guest run is refused");
  assert.match(call, /review: config\.reviewProvider === "dashscope" \?/, "no independent reviewer, nothing is considered");
  // The learning service tells it when a method may have come into force (a person who paused learning is read at that moment); the housekeeping tick judges and re-checks.
  const told = serverSource.slice(serverSource.indexOf("learningService.onTookEffect = async"), serverSource.indexOf("// Sharing a capsule with other accounts of this deployment"));
  assert.match(told, /memoryPausedFor\(memorySettings, userId, null\)\)\.learning\) return;/);
  assert.match(told, /officialPromotion\?\.consider\(\{ userId, method \}\)/);
  assert.match(serverSource, /await evidenceOutcomes\?\.tick\(\);\s*await officialPromotion\?\.tick\(\);/);
  // What the handbook arm left in a database is taken away once at start, and a failure of that costs the start nothing.
  assert.match(serverSource, /void retireHandbookArm\(\{ database: productDatabase, report: \(line\) => process\.stderr\.write\(`\$\{line\}\\n`\) \}\)\.catch\(\(\) => \{\}\);/);
});

test("a new turn of a conversation is read once as the answer to the run before it, beside the adoption and never in front of it", () => {
  // Constructed is not fed: the follow-up judgement exists only if the adoption of a native turn calls it, and a call that waited would hold the turn.
  assert.match(serverSource, /void learningEvidence\?\.onNewTurn\(full, \{ sessionId, text, requestId: input\?\.requestIds\?\.\[0\] \?\? "" \}\)\.catch\(\(\) => null\);/);
  const call = serverSource.slice(serverSource.indexOf("learningEvidence = new LearningEvidence({"), serverSource.indexOf("learningTriggers = new LearningTriggers({"));
  assert.match(call, /judge: new FollowUpJudge\(config, \{ usageLedger,/);
  assert.match(call, /methodsOpened: methodFeedback \? async \(project, run\) => \[\s*\.\.\.\(await methodFeedback\.usedBy\(project, run\)\)\.methods\.map/);
  assert.match(call, /\.\.\.await officialOpenedBy\(project\.userId, run\),/, "and the platform's official methods it opened, so a reaction can be about one of them");
  assert.match(call, /report: \(reason\) => learningMetrics\.observeEvidenceFailure\(reason\)/);
  // The loop's own evidence is no researcher-feedback signal of the evolution module: since 2026-11-09 no reaction is handed to it at all.
  assert.doesNotMatch(serverSource, /type: "researcher-feedback"/);
});

test("the gates that turn a finished run away before the loop is asked are counted too, by their reason", () => {
  // A refusal nobody counts looks like a loop with nothing to learn (2026-10-12 to 10-23, eleven days of it). The run-finished hook returns before
  // `afterRun` for the platform's own projects, its own capabilities and a conversation that read clinical context; each says which, on the counter.
  for (const reason of ["internal_project", "internal_agent", "clinical_context"]) {
    assert.match(serverSource, new RegExp(`\\{ learningMetrics\\.observeTriggerRefused\\("${reason}"\\); return; \\}`), reason);
  }
});

test("the 2026-10-12 learning levers reach the parts that read them: the unused-method stop and its denominator", () => {
  // Constructed with the option is not fed: `recordCarried` is the only writer of the count the stop reads, and a
  // `MethodConsolidation` built without the limit would fall back to the domain's default and ignore the deployment's.
  const record = serverSource.slice(serverSource.indexOf("const recordMethodUse = async"), serverSource.indexOf("// Constructed after the runtime exists"));
  assert.match(record, /if \(derived\.answered\) \{[^]*?for \(const \{ id: methodId, reason \} of derived\.carriedBy\) \{\s*await learningService\.recordCarried\(project\.userId, methodId, reason \?\? undefined\)/,
    "a card is counted by why it was there: the exposure slot's is not a load the method is stopped for");
  assert.match(serverSource, /unusedAfterLoads: config\.learningUnusedRetireLoads, onRetirement: \(code\) => learningMetrics\.observeRetirement\(code\)/);
  // The repair sample is gone (2026-10-25): a repaired delivery queues no lesson, so nothing is handed the share and nothing counts it.
  assert.doesNotMatch(serverSource, /repairShare|learningRepairDistillShare|observeRepairSample/);
});

test("the loop's counters are kept for a conversation that read a clinical source too: they carry no text, so the early return does not come before them", () => {
  // 2026-10-23: `recordMethodUse` sat after `if (!reusableClinicalContext) return;`, so every study conversation left no counter and no
  // `carried`, and a method the study's work used daily read as idle.
  const block = serverSource.slice(serverSource.indexOf("const reusableClinicalContext = "), serverSource.indexOf("// The platform's own projects (an evaluation harness's among them) must not"));
  const counted = block.indexOf("await recordMethodUse({ project, run, sessions });");
  const refused = block.indexOf("if (!reusableClinicalContext) return;");
  assert.ok(counted > 0 && refused > 0, "both are in the transcript branch");
  assert.ok(counted < refused, "the counters come first");
  assert.equal(block.split("await recordMethodUse({ project, run, sessions });").length - 1, 1, "and once");
});

test("a method that changed or was stopped, and a conversation that is about to begin, reach the runtime that is up", () => {
  assert.match(serverSource, /learningService\.onMountChange = \(userId\) => runtimeManager\.refreshCapsuleMethods\(\{ userId \}\)/);
  assert.match(serverSource, /runtimeManager\.methodSimilarity = methodSimilarity;/, "the mount ranks the library by the consolidation's own reading of close");
  // Always composed: a GEO plan's selected request needs its frozen route whether or not the learning loop is on.
  const native = serverSource.slice(serverSource.indexOf("preparePrompt: async"), serverSource.indexOf("authorizeMutation: maintenanceService"));
  assert.match(native, /request\?\.mode !== "steer"/, "a steer is the same conversation");
  assert.match(native, /runtimeManager\.refreshCapsuleMethods\(\{ userId: project\.userId, projectId: project\.id, sessionId: String\(request\?\.sessionId \?\? ""\),\s*query: nativeInputText\(request\?\.content\)/);
  assert.match(native, /scopeId: runScopeOf\(prepared\.route\.effectiveAgentId, OPEN_DOMAIN_ANSWER_AGENT_ID\)/, "the scope is the route the first message was given");
  assert.match(native, /if \(failed\) throw failed\.error;/, "a route that could not be prepared is still told, after the methods were");
});

test("a conversation that planned and delegated nothing is counted against what the control plane gave it, not skipped for want of a receipt", () => {
  // 2026-10-23: `readRunStateProjection` scopes a native turn's projection through its workflow proof, which a turn that called none of
  // the plan tools does not have, so `recordMethodUse` returned at once for the answer line and its methods were never carried or read.
  const record = serverSource.slice(serverSource.indexOf("const recordMethodUse = async"), serverSource.indexOf("// Constructed after the runtime exists"));
  assert.match(record, /const learnedGiven = run\.sessionId \? runtimeManager\.methodsGivenTo\(project, String\(run\.sessionId\)\) : \[\];/);
  assert.match(record, /const officialOffered = run\.sessionId \? runtimeManager\.officialGivenTo\(project, String\(run\.sessionId\)\)\.offered : \[\];\s*const given = \[\.\.\.learnedGiven, \.\.\.officialOffered\.map\(\(method\) => \(\{ \.\.\.method, reason: "similarity" \}\)\)\];\s*if \(!read && !given\.length\) return;/,
    "the platform's official methods the conversation was offered are carried like any other card");
  assert.match(record, /Array\.isArray\(read\?\.mountedMethods\) && read\.mountedMethods\.length \? read\.mountedMethods/, "the runtime's own receipt is preferred");
});
