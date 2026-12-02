// The operator's counter for what the control plane did about 「虚拟课题组」 (`researchTeamService.mjs`).
//
// Principle 15: every limit has a counter. One series, module-level like `researchGoalMetrics.mjs`, every label present from the
// start at zero.
//
//   open_science_research_team_events_total{event}
//       created | round | revived                     a 课题 started, a next round sent, a round the platform ended taken up again
//       paused_no_progress | paused_budget | paused_rounds   a limit held a 课题
//       paused_person | stopped_person | resumed_person | noted_person   the page's acts
//       finished | interrupted | dispatch_failed       what a 课题 with no next round came to
//       asked | answered | partial | unanswered       a request for input or a closed 课题's outcome
//       update_scheduled | update_source_changed       持续跟踪 opened a closed 课题 again
//       observe_failed | review_failed | tick_failed   the bookkeeping itself failed; the 课题 is untouched

export const RESEARCH_TEAM_EVENTS = Object.freeze([
  "created", "round", "revived",
  "paused_no_progress", "paused_budget", "paused_rounds",
  "paused_person", "stopped_person", "resumed_person", "noted_person",
  "finished", "interrupted", "dispatch_failed",
  "asked", "answered", "partial", "unanswered",
  "update_scheduled", "update_source_changed",
  "observe_failed", "review_failed", "tick_failed",
]);

const counts = new Map(RESEARCH_TEAM_EVENTS.map((event) => [event, 0]));

/** @param {string} event */
export function recordResearchTeamEvent(event) {
  if (counts.has(event)) counts.set(event, Number(counts.get(event)) + 1);
}

export function researchTeamMetricFamilies() {
  return [{
    name: "open_science_research_team_events_total",
    help: "What the control plane did about research teams (虚拟课题组), by event.",
    type: "counter",
    series: [...counts].map(([event, value]) => ({ labels: { event }, value })),
  }];
}
