// E2 D4 / E8-18 (2026-12-11): an alert whose silence would mean "broken" has a companion that fires on the absence of its data,
// and the three rules E2 named as green on nothing are fixed in kind. Read from the rules file; a scan that finds no rule fails.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ALERT_NOTICES } from "../src/alertNotices.mjs";

const RULES_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../deploy/web/monitoring/open-science.rules.json");
const rules = JSON.parse(await readFile(RULES_FILE, "utf8")).groups.flatMap((/** @type {any} */ group) => group.rules);
const byName = new Map(rules.map((/** @type {any} */ rule) => [rule.alert, rule]));

/** Gauges whose alert reads "healthy" when the series is missing, and the metric whose absence must page instead. */
const SILENCE_MEANS_BROKEN = {
  OpenScienceApiMetricsUnavailable: "up{job=\"open-science-web\"}",
  OpenScienceReadinessCheckFailed: "open_science_readiness_check",
  OpenScienceMemoryIndexRefusingWrites: "open_science_memory_index_writing",
  OpenScienceRuntimeCapacityNearLimit: "open_science_runtime_running",
  FrontierNoSuccessfulCollection: "open_science_frontier_plugin_last_ok_fetch_timestamp_seconds",
  GeoProbeLoopStalled: "open_science_geo_loop_last_ok_timestamp_seconds{loop=\"probe\"}",
};

test("E8-18 every alert whose silence would mean broken has a companion that fires when its data is absent", () => {
  assert.ok(rules.length >= 48, `read ${rules.length} rules`);
  for (const [alert, metric] of Object.entries(SILENCE_MEANS_BROKEN)) {
    assert.ok(byName.has(alert), `${alert} is a rule`);
    const companions = rules.filter((/** @type {any} */ rule) => rule.expr.includes(`absent(${metric})`) || rule.expr.includes(`absent(${metric.replace(/\{.*$/, "")})`));
    assert.ok(companions.length > 0, `${alert}: no rule fires on absent(${metric})`);
  }
});

test("E2-D4 a collector that never succeeded pages; the run failure ratio is not the only run alert; terminal product-job failures page", () => {
  const never = byName.get("FrontierCollectionNeverSucceeded");
  assert.ok(never, "the never-succeeded case FrontierNoSuccessfulCollection excludes has its own rule");
  assert.match(never.expr, /open_science_frontier_plugin_last_ok_fetch_timestamp_seconds == 0/);
  assert.match(never.expr, /absent\(open_science_frontier_plugin_last_ok_fetch_timestamp_seconds\)/);
  assert.match(never.expr, /open_science_frontier_enabled == 1/, "only while the module is on");
  const stalled = byName.get("OpenScienceNoRunsFinishing");
  assert.ok(stalled, "zero finished runs on a day with traffic pages");
  assert.match(stalled.expr, /evimed_runs_finished_total/);
  assert.match(stalled.expr, /or on\(\) vector\(0\)/, "a counter with no series yet counts as zero finished, not as no data");
  assert.match(stalled.expr, /open_science_http_requests_total/, "conditioned on the platform being used");
  const jobs = byName.get("ProductJobsFailingTerminally");
  assert.ok(jobs, "terminal product-job failures page");
  assert.match(jobs.expr, /open_science_product_job_terminal_total/);
});

test("E8-18 every new absence rule has an inbox sentence", () => {
  const absenceRules = rules.filter((/** @type {any} */ rule) => /absent\(/.test(rule.expr)).map((/** @type {any} */ rule) => rule.alert);
  assert.ok(absenceRules.length >= 4, `found ${absenceRules.length} absence rules`);
  for (const name of absenceRules) assert.ok(Object.hasOwn(ALERT_NOTICES, name), `${name} has a Chinese title and sentence`);
});
