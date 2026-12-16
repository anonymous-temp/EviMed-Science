// Learning invariants the register held by convention (E7-P2, E7-P3, E7-P4), closed on 2026-12-12 by executing the functions every
// learning path asks: `learningRefusal` / `learningTriggersFor` (the lesson loop), `isPlatformStartedRun` (the memory admission's
// `automated_run`), `learningRunOutcome` (what a run's evidence adds up to) and `conversationsThatWrote` (the observation promotion's
// count). Generated inputs, no source text. The register row says what each property does not reach (the stores and the engine).
import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { LEARNING_EVIDENCE_KINDS, LEARNING_EVIDENCE_VERDICTS, isResearcherOwnedWork, learningRunOutcome } from "@evimed/domain";
import { learningRefusal, learningTriggersFor } from "../../src/learningTriggers.mjs";
import { isPlatformStartedRun } from "../../src/memoryDispatch.mjs";
import { CONVERSATIONS_TO_PROMOTE, conversationsThatWrote } from "../../src/nativeMemoryObservations.mjs";

const ROUTES = [undefined, "choice:clinical-evidence-synthesis", "matched:meta-analysis", "llm:deep-research", "unrouted:none", "session-binding",
  "geo:content", "geo:evidence", "vcr:evidence", "vcr:definition", "autopilot:evidence", "autopilot:evidence:topic", "autopilot-verify:evidence", "platform-evolution",
  "platform-learning", "loopx-continuation", "schedule"];
const AGENTS = ["clinical-evidence-synthesis", "open-domain-answer", "geo-content", "meta-analysis"];
const managed = (/** @type {string | undefined} */ route) => String(route ?? "").startsWith("geo:") || String(route ?? "").startsWith("vcr:");

const runArbitrary = fc.record({
  automated: fc.constantFrom(true, false, undefined),
  effectiveRouteReason: fc.constantFrom(...ROUTES),
  effectiveAgentId: fc.constantFrom(...AGENTS),
  status: fc.constantFrom("succeeded", "failed"),
  corrections: fc.integer({ min: 0, max: 2 }),
}).map((shape) => ({
  id: "run_p3", sessionId: "session_1", artifacts: ["deliverables/d1/report.md"], transcript: { completeness: "complete" },
  startedAt: "2026-12-11T01:00:00.000Z", finishedAt: "2026-12-11T01:30:00.000Z", ...shape,
}));

test("E7-P3 an automated run off the managed routes is refused by the lesson loop (not_researcher_work), queues no lesson, and is platform-started for memory, whatever its route, agent, status or corrections (fast-check)", () => {
  let automatedCases = 0;
  fc.assert(fc.property(runArbitrary, (run) => {
    const project = { id: "research", userId: "user_1", archivedAt: null };
    if (run.automated === true && !managed(run.effectiveRouteReason)) {
      automatedCases += 1;
      assert.equal(isResearcherOwnedWork(run), false);
      assert.equal(learningRefusal({ run, runs: [run], project }), "not_researcher_work");
      assert.deepEqual(learningTriggersFor({ run, runs: [run], project }), []);
      assert.equal(isPlatformStartedRun(run), true, "the memory admission answers automated_run for it");
    }
    // The platform's own routes teach nothing either, automated flag or not. (`autopilot:` executions are not among them: the owner's
    // ruling of 2026-09-29 keeps them researcher-owned; only their re-check, `autopilot-verify`, is the platform's.)
    if (/^(autopilot-verify|autopilot:evidence:|platform-)/.test(String(run.effectiveRouteReason ?? ""))) assert.deepEqual(learningTriggersFor({ run, runs: [run], project }), []);
  }), { numRuns: 2_000 });
  assert.ok(automatedCases > 200, `${automatedCases} automated cases`);
});

test("E7-P3 counterexample to the unqualified statement (owner ruling 2026-09-29, open scope): an automated managed run (geo:, vcr:) or a scheduled execution (autopilot:) with a correction queues a lesson, while memory treats the same run as platform-started", () => {
  for (const [effectiveRouteReason, automated] of [["geo:content", true], ["vcr:evidence", true], ["autopilot:task-1", false]]) {
    const run = { id: "run_managed", sessionId: "session_1", status: "succeeded", automated, effectiveRouteReason, effectiveAgentId: "clinical-evidence-synthesis",
      corrections: 1, artifacts: ["deliverables/d1/report.md"], transcript: { completeness: "complete" }, startedAt: "2026-12-11T01:00:00.000Z", finishedAt: "2026-12-11T01:30:00.000Z" };
    assert.equal(isResearcherOwnedWork(run), true);
    assert.deepEqual(learningTriggersFor({ run, runs: [run], project: { id: "research", userId: "user_1", archivedAt: null } }).map((lesson) => lesson.trigger), ["correction"]);
    assert.equal(isPlatformStartedRun(run), true, "the two channels disagree on this run: lessons learn from it, memory does not");
  }
});

/** Every evidence event the vocabulary allows: each kind with each verdict, and each kind with none. */
const EVENTS = LEARNING_EVIDENCE_KINDS.flatMap((evidence) => [{ evidence }, ...LEARNING_EVIDENCE_VERDICTS.map((verdict) => ({ evidence, verdict }))]);

test("E7-P4 silence is neutral and never approval: for every sequence of up to three evidence events, adding silent events changes no outcome, and silence alone is unknown (exhaustive)", () => {
  const silent = EVENTS.filter((event) => event.evidence === "silent");
  assert.ok(silent.length > 0 && EVENTS.length === LEARNING_EVIDENCE_KINDS.length * (1 + LEARNING_EVIDENCE_VERDICTS.length));
  /** @type {any[][]} */
  let layer = [[]];
  const all = [[]];
  for (let length = 1; length <= 3; length += 1) {
    layer = layer.flatMap((prefix) => EVENTS.map((event) => [...prefix, event]));
    all.push(...layer);
  }
  let checked = 0;
  for (const sequence of all) {
    const outcome = learningRunOutcome(sequence);
    for (const quiet of silent) {
      assert.equal(learningRunOutcome([...sequence, quiet]), outcome, `${JSON.stringify(sequence)} + ${JSON.stringify(quiet)}`);
      assert.equal(learningRunOutcome([quiet, ...sequence]), outcome);
      checked += 2;
    }
    if (sequence.every((event) => event.evidence === "silent")) assert.equal(outcome, "unknown", `${JSON.stringify(sequence)} reads as ${outcome}`);
    // Clean needs a kept event: a use, or an accept/adopt on the next turn.
    if (outcome === "clean") assert.ok(sequence.some((event) => event.evidence === "used" || (event.evidence === "follow-up" && ["accept", "adopt"].includes(event.verdict))));
  }
  assert.equal(all.length, 1 + EVENTS.length + EVENTS.length ** 2 + EVENTS.length ** 3);
  assert.ok(checked > 10_000, `${checked} checks`);
});

test("E7-P2 the promotion count is the number of distinct conversations among a note's live engine additions and updates: one conversation, its replays and its repeated commits never reach two (fast-check)", async () => {
  const revision = fc.record({
    actor: fc.constantFrom("engine", "engine", "platform", "user"),
    change: fc.constantFrom("added", "updated", "deleted", "restored"),
    undoneAt: fc.constantFrom(null, null, "2026-12-11T02:00:00.000Z"),
    conversation: fc.constantFrom("c1", "c2", "c3"),
    replay: fc.boolean(),
  });
  let promoted = 0;
  let single = 0;
  await fc.assert(fc.asyncProperty(fc.array(revision, { maxLength: 8 }), async (shapes) => {
    // A replay of a failed extraction carries its own engine session and is traced back to the conversation it replays.
    const revisions = shapes.map((shape, index) => ({ actor: shape.actor, change: shape.change, undoneAt: shape.undoneAt,
      engineSession: shape.replay ? `evimed-replay-${index}` : `dsh-${shape.conversation}`, conversation: shape.conversation }));
    const found = await conversationsThatWrote(revisions, async (item) => item.conversation);
    const expected = new Set(revisions.filter((item) => item.actor === "engine" && ["added", "updated"].includes(item.change) && !item.undoneAt).map((item) => item.conversation));
    assert.deepEqual([...found].sort(), [...expected].sort());
    if (found.size >= CONVERSATIONS_TO_PROMOTE) promoted += 1;
    if (new Set(revisions.map((item) => item.conversation)).size === 1) { single += 1; assert.ok(found.size < CONVERSATIONS_TO_PROMOTE, "one conversation promoted a note"); }
  }), { numRuns: 1_000 });
  assert.equal(CONVERSATIONS_TO_PROMOTE, 2);
  assert.ok(promoted > 50 && single > 50, `promoted ${promoted}, single-conversation ${single}: both sides were exercised`);
});
