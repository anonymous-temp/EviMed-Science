// Upstream moves a default and nothing errors: our composition text is
// byte-identical, the container boots, the run works, and one guarantee is
// gone. DSH 0.1.2-alpha.4 turned `web_fetch` on by default "for Python SDK,
// Headless, ACP and custom Profiles" - we are a custom profile - and the same
// release stopped exposing the general-purpose `workflow` tool in Web PTC mode.
// Neither would have produced a single error message here.
//
// These tests hold `check-kernel-defaults.mjs` to the three things that make it
// worth having: it reads the real composition rather than a list beside it, it
// goes red when a setting we depend on stops holding, and it says which of the
// differences between two kernels are ours. The mutations below flip
// invariants OTHER than web_fetch on purpose - the point of the mechanism is
// that the NEXT flip is caught by the same code, and a guard that only knows
// last month's incident is a keyword, not a mechanism.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_PROVENANCE,
  DECLARED_INVARIANTS,
  SOURCES,
  checkKernelDefaults,
  deriveFromAbsentList,
  deriveFromPatch,
  diffConfigurations,
  formatReport,
  parseCordisDocument,
  scalarValue,
} from "../../../scripts/ops/check-kernel-defaults.mjs";
import { renderProfilePatch } from "../src/dshProfilePatch.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const script = path.join(repoRoot, "scripts/ops/check-kernel-defaults.mjs");

/** @param {keyof typeof SOURCES} key */
const source = (key) => path.join(repoRoot, SOURCES[key]);

/** A temp copy of a real source file with one edit applied. Returns its absolute path. */
async function mutatedCopy(name, text, edit) {
  const next = edit(text);
  assert.notEqual(next, text, `the mutation for ${name} changed nothing; the fixture edit is stale and the test below would prove nothing`);
  const dir = await mkdtemp(path.join(tmpdir(), "evimed-kernel-defaults-"));
  const file = path.join(dir, name);
  await writeFile(file, next, "utf8");
  return file;
}

function problemsOfKind(report, kind) {
  return report.problems.filter((problem) => problem.kind === kind);
}

test("every setting the runtime depends on still holds in the composition the image recorded", async () => {
  const run = spawnSync(process.execPath, [script, "--json"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  assert.equal(run.error, undefined);
  const report = JSON.parse(run.stdout);

  assert.deepEqual(
    report.problems,
    [],
    `settings we depend on no longer hold:\n${report.problems.map((problem) => `  [${problem.kind}] ${problem.detail}`).join("\n")}`,
  );
  assert.equal(run.status, 0);

  // The verdict, then the evidence behind it: `ok` on a checker that walked
  // nothing looks exactly like `ok` on one that walked everything, and this
  // repository has shipped the first kind before.
  // Exact, not a floor: the digest pins the baseline's bytes, so the number of
  // rows read out of them is fixed too, and a parser that thinned out silently
  // is the way a checker starts reporting nothing wrong. Re-recording the image
  // moves BASELINE_PROVENANCE and this number in the same edit.
  // 150 at 0.1.2-rc.1, 157 at 0.1.5-rc.2: eight rows added (open-in-app and
  // its UI half, workspace-files, file-upload, resources, and the right
  // sidebar with its files and document-preview tabs) less the
  // tool-str-replace-editor row upstream dropped. 158 on 2026-09-15: the
  // `evimed-web` row, which registers the platform's provider for the kernel's
  // web registry — ours, not upstream's. 160 on 2026-09-20: `dsh-annotation`
  // and `ui-mermaid`, one row each for the two community client bundles the
  // image installs (rt, plan §3.9). 191 at 0.1.7-rc.2: the preset declarations
  // became rows (four upstream, `preset-evimed-universal` and the registry),
  // and 0.1.7 composes the plugin manager, the config editor, the DeepSeek
  // account and its controller, the terminal and job controllers, schedules,
  // PTC, image offload, Office preview, workspace changes and new settings
  // leaves; `code-runtime`, `workflow-worker-thread` and `agent-presets` left.
  // 192 on 2026-09-30: the request-scoped engine execution-context plugin.
  // 193 on 2026-10-02: the scoped native skill catalogue host plugin.
  // 200 on 2026-10-13: the official OpenViking memory plugin's row and the loopback bridge that serves it.
  // 201 on 2026-10-14 (0.2.0-rc.2): four rows in (the OTLP service, the product-usage pair, the session-log settings
  // leaf) and three out (the schedule rows that left the web app's own patch).
  // 208 on 2026-10-17 (0.2.1-rc.2): nine in (remote-access, working-directory and its tool, the DeepSeek search/fetch API
  // provider, the schedule service and its page back in the web app, the harness developers' context, the secret mask
  // and the 1017 model label), two out (skill-badge, tool-ralph).
  // 209 on 2026-10-31 (merge of the Gitee main e9c9f96f6): `evimed-search-topics`, the row of the independent search-topics host bundle
  // (disabled unless EVIMED_SEARCH_TOPICS_ENABLED), written by hand into the baseline with BASELINE_PROVENANCE.sha256 moved in the same edit.
  // 210 on 2026-11-01 (0.2.1-rc.5): `entry-customization`, the More menus the kernel's web app adds (hidden by the hosted profile).
  // 215 on 2026-11-04 (0.2.2-rc.1): seven in (the native and PTC tool executors, file actions, the context menu, message quotes, file drag,
  // the deliverable-file paragraph), two out (the subagent list-agents leaf, the 1017 model label).
  // 221 on 2026-11-07 (merge of the in silico branch): the six rows of 2026-11-06, four research domains, their optional suite and the
  // authenticated host adapter.
  assert.equal(report.counts.baselineRows, 263, "the recorded composition includes the native client, citation bundle, plugin probe, community clients, engine context, scoped skill catalogue, LoopX and the OpenViking memory plugin with its bridge");
  assert.equal(parseCordisDocument(await readFile(source("baseline"), "utf8")).rows.filter((row) => ["dsh-annotation", "ui-mermaid"].includes(row.id)).length, 2);
  const baseline = parseCordisDocument(await readFile(source("baseline"), "utf8"));
  assert.equal(baseline.byId.get("evimed-engine-context").name, "@evimed/dsh-socket/plugins/engine-context");
  assert.equal(baseline.rows.filter(row => row.id === "evimed-plugin-probe").length, 1);
  assert.equal(baseline.byId.get("evimed-plugin-probe").name, "@evimed/dsh-socket/plugins/plugin-probe");
  assert.equal(baseline.rows.filter(row => row.id === "evimed-skill-catalogue").length, 1);
  assert.equal(baseline.byId.get("evimed-skill-catalogue").name, "@evimed/dsh-socket/plugins/skill-catalogue");
  // 25 since 2026-09-07: the compaction group gained `evimed-compaction`. It
  // began as a provider swap that preserved a run's durable handles across a
  // compaction (deleted 2026-10-25 after its A/B) and is now the request-size
  // guard; it sits beside the kernel's own engine, which does the compaction.
  // 20 since 2026-09-18: the `delegation` group and its four rows (the
  // kernel's subagent, subagent-control, workflow and workflow-worker tools)
  // left the preset; delegation is evimed_delegate over the host's subagent
  // service, and nothing called the workflow tool.
  // 26 since 2026-10-12: the kernel's step list (`tool-todo`), file hand-over
  // (`present`), one-shot sub-agent (`tool-subagent`) and `/compact`
  // (`command-compact`, inside the compaction group) are mounted for general
  // multi-step work.
  // 27 since 2026-11-04: `tool-schedule`, the kernel's scheduled tasks, said in the conversation.
  assert.equal(report.counts.presetRows, 31, "the preset includes core policy, grouped native tools, the clock, the project instructions file, plan mode and the trusted optional hosted extension shim");
  const preset = parseCordisDocument(await readFile(source("preset"), "utf8"));
  assert.equal(preset.rows.filter(row => row.id === "evimed-cowork-bridge").length, 1);
  assert.equal(preset.byId.get("evimed-cowork-bridge").name, "@evimed/dsh-socket/extensions/cowork");
  assert.equal(preset.rows.filter(row => row.id === "evimed-compaction").length, 1);
  assert.equal(preset.rows.filter(row => row.id === "evimed-duplicate-lines").length, 1);
  assert.equal(preset.rows.filter(row => row.id === "evimed-citation-bridge").length, 1);
  assert.equal(preset.byId.get("evimed-citation-bridge").name, "@evimed/dsh-socket/plugins/citation-bridge");
  assert.ok(report.invariants.length >= 20, `only ${report.invariants.length} invariants were derived`);

  // Every invariant the review named, present by address rather than by count.
  const address = (scope, row, key) =>
    report.invariants.find((invariant) => invariant.scope === scope && invariant.row === row && (key === undefined || invariant.key === key));
  assert.ok(address("host", "web-fetch-http", "disabled"), "web_fetch: the direct HTTP fetch provider must stay off");
  assert.ok(address("agent", "tool-web"), "web_fetch: the model must have no fetch tool to reach a provider with");
  assert.ok(address("host", "session-telemetry-otel", "disabled"), "telemetry off");
  assert.ok(address("host", "hmr", "disabled"), "hot reload off");
  assert.ok(address("host", "approval", "config.policy"), "the approval policy has an address the profile patch can write to");
  assert.ok(address("agent", "skill-filesystem", "config.includeDefaultRoots"), "skill root discovery off");
  assert.ok(address("host", "plugin-package-inventory-deepseek", "disabled"), "the plugin inventory is not the model provider's business");
  assert.ok(address("host", "sandbox-policy", "config.mode"), "the sandbox mode lever still reaches the row that reads it");

  // Every invariant carries a reason. A rule nobody can read the reason for is
  // a rule the next person deletes to make a build go green.
  for (const invariant of report.invariants) {
    assert.ok(invariant.why && invariant.why.length > 20, `invariant ${invariant.scope}/${invariant.row} carries no reason`);
    assert.ok(invariant.source, `invariant ${invariant.scope}/${invariant.row} names no source`);
  }

  // No fresh dump in a checkout, and the report must say that rather than
  // printing an empty difference list, which reads as "nothing drifted".
  assert.equal(report.current.mode, "baseline");
  assert.match(formatReport(report), /No fresh --dump-config was supplied, so NO upstream drift was compared/);
});

test("the invariant list is read out of the composition, not retyped beside it", async () => {
  const patchText = await readFile(source("patch"), "utf8");
  const presetText = await readFile(source("preset"), "utf8");

  const fromPatch = deriveFromPatch(patchText);
  assert.deepEqual(
    fromPatch.map((invariant) => `${invariant.row}.${invariant.key}=${invariant.value}`).sort(),
    [
      // 0.1.7: the preset the kernel gives a session that names none, now that
      // a preset is a row and the registry picks among the declared ones.
      "action-cards.disabled=true",
      "agent-preset-registry.config.default=evimed-universal",
      // 0.1.7's DeepSeek account sign-in and its model route: a provider
      // credential in the runtime, which holds none by design.
      "agent-team.disabled=true",
      "cli-account.disabled=true",
      "client-ui-action-cards.disabled=true",
      "client-ui-creation-recommendations.disabled=true",
      "client-ui-plugin-recommendations.disabled=true",
      "creation-recommendations.disabled=true",
      "cua-runtime.disabled=true",
      "deepseek-account.disabled=true",
      // 0.2.0's product-usage pair: upstream disables it with a profile-name expression, held off by value here.
      "deepseek-chat-import.disabled=true",
      "desktop-product-telemetry.disabled=true",
      // Preinstalled research bundles require verified project admission before activation.
      "device-hub.disabled=true",
      "evimed-synthetic-control.disabled=true",
      "evimed-virtual-cohort.disabled=true",
      "evimed-virtual-patient.disabled=true",
      "evimed-virtual-research-suite.disabled=true",
      "evimed-virtual-trial.disabled=true",
      // 0.2.1's guidance for people developing the kernel (its checkout, its page's reload) plus an internal URL.
      "harness-dev-context.disabled=true",
      "hmr.disabled=true",
      "llm-deepseek-account.disabled=true",
      "loopx-driver.disabled=!!js process.env.EVIMED_LOOPX_ENABLED === '0'",
      "loopx-goalbar.disabled=!!js process.env.EVIMED_LOOPX_ENABLED === '0'",
      "loopx-init-command.disabled=true",
      // 0.1.7's MCP-resource tools: offered to every agent with an MCP server,
      // and no server this composition configures serves a resource.
      "mcp-account.disabled=true",
      "mcp-manager.disabled=true",
      "mcp-resources.disabled=true",
      "open-in-app.disabled=true",
      // The official OpenViking memory plugin's row (the bundle is ordered before ours, so this patch reaches the row it
      // inserts): off unless the launch plan gave this runtime a memory gateway, waiting on the loopback bridge, and
      // configured with the six measured settings. Left alone the row is enabled on the plugin's own defaults.
      "openviking-memory-runtime.config.autoRecall=false",
      "openviking-memory-runtime.config.captureToolResults=false",
      "openviking-memory-runtime.config.commitTokenThreshold=20000",
      "openviking-memory-runtime.config.endpoint=!!js String('http://127.0.0.1:') + (process.env.EVIMED_MEMORY_BRIDGE_PORT || '19336')",
      "openviking-memory-runtime.config.skillCatalog=false",
      "openviking-memory-runtime.config.skipSubagentSessions=true",
      "openviking-memory-runtime.config.workspacePeer=false",
      "openviking-memory-runtime.disabled=!!js (process.env.EVIMED_MEMORY_GATEWAY_URL || '') === ''",
      "openviking-memory-runtime.inject[0]=evimedMemoryBridge",
      // 0.2.0's shared OTLP channel factory, under both telemetry adapters.
      "otel.disabled=true",
      "plugin-manager.disabled=true",
      "plugin-package-inventory-deepseek.disabled=true",
      // The four upstream presets the web bundle declares beside ours: a
      // session on any of them carries none of this composition, so
      // `evimed-universal` is the only preset a session can get.
      "plugin-recommendations.disabled=true",
      "preset-chat.disabled=true",
      "preset-cordis.disabled=true",
      "preset-minimal.disabled=true",
      "preset-ptc.disabled=true",
      "preset-standard.disabled=true",
      "product-analytics.disabled=true",
      // The sandbox row's runner (deploy/runtime-dsh/evimed-landlock-run.sh): the kernel's Landlock launcher plus /dev/shm, so that
      // Python's process pools work in a command, and the launcher's own fatal lines as the failure signatures that make it fail closed.
      "remote-connection.disabled=true",
      "sandbox.config.runnerCommand[0]=/usr/local/lib/evimed/evimed-landlock-run",
      "sandbox.config.runnerFailureSignatures[0]=evimed-landlock-run: ",
      "sandbox.config.runnerFailureSignatures[1]=landlock-run: usage error",
      "sandbox.config.runnerFailureSignatures[2]=landlock-run: cannot open rule path",
      "sandbox.config.runnerFailureSignatures[3]=landlock-run: landlock ruleset error",
      "sandbox.config.runnerFailureSignatures[4]=landlock-run: landlock is not enforced",
      "sandbox.config.runnerFailureSignatures[5]=landlock-run: exec failed",
      "sandbox.config.runnerFailureSignatures[6]=landlock-run: out of memory",
      // 0.2.1 brought the kernel's own cron-like prompts back into the web app; scheduled work is the control plane's.
      "schedule.config.newSessionIntervalSeconds=!!js Number(process.env.EVIMED_SCHEDULE_NEW_SESSION_INTERVAL_SECONDS || 900)",
      // 0.1.7 flipped its default on: the whole session log with every request.
      "session-log-deepseek.disabled=true",
      "session-telemetry-otel.disabled=true",
      "skill-office.disabled=true",
      // 0.2.1 holds every child to a per-tree cap of its own (8); the run's concurrency budget is handed to it.
      "subagent.config.maxActiveSubagents=!!js Math.max(1, Math.trunc(Number(process.env.EVIMED_MAX_CONCURRENT_CHILDREN)) || 30)",
      "terminal-controller.disabled=true",
      "tool-agent-team.disabled=true",
      // Pinned when 0.1.2-alpha.4 flipped `fetch` on by default for custom
      // profiles: an inherited value that changed once can change again, and
      // the two older defences (the tool is absent, the provider is disabled)
      // are the ones a single edit can undo. `searchTimeoutMs` comes with it
      // because a patch row replaces a `config` value whole rather than
      // merging keys — dropping it would silently reset the timeout.
      "tool-web.config.fetch=false",
      "tool-web.config.searchTimeoutMs=60000",
      // 0.2.1's `working_directory` tool on the host plane: a session's directory moved anywhere, unconfined.
      "ui-account-notifications.disabled=true",
      "ui-agent-team.disabled=true",
      "ui-connector-account.disabled=true",
      "ui-cua.disabled=true",
      "ui-device-info.disabled=true",
      "ui-open-in-app.disabled=true",
      "ui-plugin-manager.disabled=true",
      "ui-settings-account.disabled=true",
      "ui-sidebar-browser.disabled=false",
      "ui-sidebar-terminal.disabled=true",
      // 0.2.1's DeepSeek search/fetch API providers and the model API's own search: not selected (the gateway is), and
      // not mounted, now that a settings write can change the selection.
      "web-deepseek-api.disabled=true",
      // Sorted, and `-` sorts before `.`, so the disabled row comes first.
      "web-fetch-http.disabled=true",
      "web-runtime.inject[0]=webStartup",
      "web-search-deepseek.disabled=true",
      // 2026-09-15: the composition stopped protecting the web row by absence
      // alone and started naming a provider of its own — one that goes to the
      // control-plane gateway. Both halves, because a patch row replaces
      // `config` whole.
      "web.config.fetchProvider=evimed-gateway",
      "web.config.searchProvider=evimed-gateway",
      "webserver.inject[0]=webStartup",
    ],
    "every host-scope override the bundle patch makes should become an invariant",
  );
  // Derived means derived: the reason is the patch's own prose, and the line
  // number points at the row a reader has to open. A reason typed here instead
  // would be a second copy, and second copies drift.
  const webFetch = fromPatch.find((invariant) => invariant.row === "web-fetch-http");
  assert.match(webFetch.source, /^packages\/socket\/cordis\.patch\.yml:\d+$/);
  assert.equal(patchText.split("\n")[Number(webFetch.source.split(":")[1]) - 1], "- id: web-fetch-http");
  assert.ok(
    patchText.replace(/^#\s?/gm, "").replace(/\s+/g, " ").includes(webFetch.why.slice(0, 120)),
    "the reason must come out of the patch file, not out of this checker",
  );

  const absent = deriveFromAbsentList(presetText);
  const names = absent.map((invariant) => invariant.row);
  // Nine since 2026-10-12. Four names left the list and none of them is a
  // boundary: `tool-todo` and `tool-subagent` are mounted (a general multi-step
  // task had no step list and nothing to delegate with), and `tool-lsp` /
  // `code-runtime` were never rows of the pinned kernel — the entry banned a
  // product direction (「this is not a coding agent」), not a row. What stays is
  // what an unrecorded egress or a second child-to-parent channel would cost.
  // Eight since 2026-12-11: plan mode and the instruction files are mounted
  // (the latter reading only the file the control plane writes, never the
  // workspace), and `command-goal` is named beside `tool-goal`.
  assert.deepEqual(
    names,
    ["str_replace_editor", "tool-web", "tool-ralph", "tool-goal", "command-goal",
      "tool-subagent-control", "tool-workflow", "workflow-worker-thread"],
    "the preset's deliberately-absent block is the list; if it changed, this is where you notice",
  );
  // The composition facts the retired entries are replaced by: the rows a
  // general task works with are mounted, and code work has its tools.
  for (const row of ["tool-todo", "tool-subagent", "present", "tool-ask-user", "command-compact", "tool-bash", "tool-fs", "tool-fs-search", "tool-jobs"]) {
    assert.match(presetText, new RegExp(`^\\s*- id: ${row}$`, "m"), `${row} is not a row of the preset`);
  }
  assert.doesNotMatch(presetText, /not a coding agent/);
  // A reason that spans three comment lines has to arrive whole, or the entry
  // reads as an unexplained ban.
  const toolWeb = absent.find((invariant) => invariant.row === "tool-web");
  assert.match(toolWeb.why, /every web read goes through the control plane's gateways/);
  assert.match(toolWeb.why, /a second pair would only make the model choose between equals/);
});

test("an upstream default flipping back on is caught - a different one from the incident that prompted this", async () => {
  // Not web_fetch. `plugin-package-inventory-deepseek` reports the deployment's
  // enabled plugin list - which capability packages exist, which gates are
  // mounted - to the model provider on every request, and it arrived as a new
  // default in 0.1.2. Upstream re-registering it, or moving it out from under
  // our patch, is the same class of change as the alpha.4 web_fetch flip and
  // has to be caught by the same code, not by a second rule about fetching.
  const dump = await mutatedCopy("alpha5-dump.json", await readFile(source("baseline"), "utf8"), (text) =>
    text.replace(
      "- id: plugin-package-inventory-deepseek\n  name: '@deepseek-ai/dsh-plugin-package-inventory-deepseek'\n  disabled: true\n",
      "- id: plugin-package-inventory-deepseek\n  name: '@deepseek-ai/dsh-plugin-package-inventory-deepseek'\n",
    ),
  );

  const report = await checkKernelDefaults({ dump });
  assert.equal(report.ok, false);
  const [problem, ...rest] = problemsOfKind(report, "value-missing");
  assert.deepEqual(rest, [], "exactly one invariant should have moved; more means the fixture edited more than it meant to");
  assert.equal(problem.row, "plugin-package-inventory-deepseek");
  assert.equal(problem.required, "true");
  assert.equal(problem.found, "(key absent)");
  assert.match(problem.why, /not the provider's business/);
  // The difference is classified as ours, not filed away as an upstream notice.
  const difference = report.differences.find((entry) => entry.row === "plugin-package-inventory-deepseek");
  assert.equal(difference.klass, "pinned");
  // The operator has to be able to read all of that off the output.
  const text = formatReport(report);
  assert.match(text, /plugin-package-inventory-deepseek/);
  assert.match(text, /required: true/);
});

test("an upstream default we depend on but do not set is caught the same way", async () => {
  // `tool-web` is disabled by upstream's own web-app patch, not by ours. We
  // depend on it and pin nothing, which is precisely the alpha.4 shape: the
  // day that patch stops disabling it, nothing of ours changes.
  const dump = await mutatedCopy("alpha5-dump.json", await readFile(source("baseline"), "utf8"), (text) =>
    text.replace("  config:\n    fetch: false\n    searchTimeoutMs: 60000\n  disabled: true\n", "  config:\n    fetch: true\n    searchTimeoutMs: 60000\n"),
  );

  const report = await checkKernelDefaults({ dump });
  assert.equal(report.ok, false);
  const drifted = problemsOfKind(report, "value-drifted").find((problem) => problem.key === "config.fetch");
  assert.ok(drifted, "the web tool offering fetch again must be a failure, not a notice");
  assert.equal(drifted.required, "false");
  assert.equal(drifted.found, "true");
  assert.ok(
    problemsOfKind(report, "value-missing").some((problem) => problem.row === "tool-web" && problem.key === "disabled"),
    "and the row being mounted at all is the other half of the same invariant",
  );
});

test("a difference is classified before it is reported: ours fails, theirs is a notice, unseen keys still print", async () => {
  const baselineText = await readFile(source("baseline"), "utf8");
  const dump = await mutatedCopy("alpha5-dump.json", baselineText, (text) =>
    text
      // (b) an upstream default we hold no opinion about. It used to be
      // `web.config.fetchProvider`, which stopped being an example of one on
      // 2026-09-15 when the composition started naming our own provider there
      // — so the case moved to a key we really do not set, and the old one
      // became the (a) case below, where a drifted invariant fails.
      .replace("    argumentsPreviewChars: 500\n", "    argumentsPreviewChars: 400\n")
      // (c) a row the baseline has never seen
      .replace("- id: tools\n", "- id: tool-web-fetch\n  name: '@deepseek-ai/dsh-tool-web-fetch'\n  config:\n    enabled: true\n- id: tools\n")
      // (c) a key the baseline has never seen, on a row it has
      .replace("    searchTimeoutMs: 60000\n", "    searchTimeoutMs: 60000\n    fetchTimeoutMs: 30000\n"),
  );

  const report = await checkKernelDefaults({ dump });
  const byAddress = new Map(report.differences.map((entry) => [entry.key ? `${entry.row}.${entry.key}` : entry.row, entry]));

  assert.equal(byAddress.get("repeat-tool-reminder.config.argumentsPreviewChars")?.klass, "upstream-default");
  assert.equal(byAddress.get("repeat-tool-reminder.config.argumentsPreviewChars")?.before, "500");
  assert.equal(byAddress.get("repeat-tool-reminder.config.argumentsPreviewChars")?.after, "400");
  assert.equal(byAddress.get("tool-web-fetch")?.klass, "unknown");
  assert.equal(byAddress.get("tool-web.config.fetchTimeoutMs")?.klass, "unknown");

  // A notice is a notice: none of the three may fail the run on their own.
  assert.deepEqual(report.problems, [], "classification (b) and (c) are reports, not gates");
  assert.equal(report.ok, true);

  // But they must reach a human. A silently classified difference is the same
  // as a dropped one.
  const text = formatReport(report);
  assert.match(text, /upstream default moved/);
  assert.match(text, /repeat-tool-reminder\.config\.argumentsPreviewChars: 500 -> 400/);
  assert.match(text, /the baseline has never seen/);
  assert.match(text, /tool-web-fetch/);
});

test("adding a deliberately-absent tool back to the preset is caught with the preset's own reason", async () => {
  // Third invariant class, third mutation: the model-visible surface. The
  // absent list is the composition's statement of what the model may not see,
  // and until now it was a comment - it protected exactly as much as whoever
  // happened to read it.
  const preset = await mutatedCopy("agent.cordis.yml", await readFile(source("preset"), "utf8"), (text) =>
    text.replace("- id: tool-skill\n", "- id: tool-web\n  name: '@deepseek-ai/dsh-tool-web'\n- id: tool-skill\n"),
  );

  const report = await checkKernelDefaults({ overrideFiles: { preset } });
  assert.equal(report.ok, false);
  const [problem, ...rest] = problemsOfKind(report, "absent-row-present");
  assert.deepEqual(rest, []);
  assert.equal(problem.row, "tool-web");
  assert.match(problem.found, /tool-web/);
  assert.match(problem.why, /control plane's gateways/);
});

test("a row that upstream renamed takes its invariant with it, loudly", async () => {
  // The failure mode that has actually happened here: a patch id that matches
  // nothing only warns on stderr and is dropped, so the override stops applying
  // and the composition still looks configured. `verify-composition-references`
  // catches an id our patch names; this catches the value going unenforced.
  const dump = await mutatedCopy("alpha5-dump.json", await readFile(source("baseline"), "utf8"), (text) =>
    text.replace("- id: web-fetch-http\n", "- id: web-fetch-undici\n"),
  );

  const report = await checkKernelDefaults({ dump });
  const [problem] = problemsOfKind(report, "row-missing");
  assert.equal(problem.row, "web-fetch-http");
  assert.match(problem.detail, /only warns on stderr and is dropped/);
});

test("a baseline recorded by a different kernel is never quietly compared", async () => {
  // A version the pin is not, whatever the pin becomes. Written as a literal
  // this fixture went stale the moment the tree moved onto it: the mutation
  // replaced the version with itself, changed nothing, and `mutatedCopy` said
  // so rather than letting the assertion below pass on an unmutated file.
  const nextRelease = `${BASELINE_PROVENANCE.dshVersion}-not-the-recorded-one`;
  const pins = await mutatedCopy("deps-version.json", await readFile(source("pins"), "utf8"), (text) =>
    text.replace(`"version": "${BASELINE_PROVENANCE.dshVersion}"`, `"version": "${nextRelease}"`),
  );

  const report = await checkKernelDefaults({ overrideFiles: { pins } });
  assert.equal(report.ok, false);
  const [problem] = problemsOfKind(report, "baseline-version-mismatch");
  assert.ok(problem, "moving the pin without re-recording the baseline must fail");
  assert.equal(problem.required, nextRelease);
  assert.equal(problem.found, BASELINE_PROVENANCE.dshVersion);
  assert.match(problem.detail, /certifies these invariants against a kernel we do not ship/);
});

test("a baseline whose bytes nobody attested to is not evidence", async () => {
  // The laundering path this closes: the build's `diff -u` refuses when the
  // image's dump differs from the committed baseline, and the obvious remedy is
  // to copy the new dump over the old one - which accepts every default that
  // moved, including a security-relevant one, with no reviewer ever seeing it.
  const baseline = await mutatedCopy("dump-config.baseline.json", await readFile(source("baseline"), "utf8"), (text) =>
    text.replace("- id: web-fetch-http\n  name: '@deepseek-ai/dsh-web-fetch-http'\n  disabled: true\n", "- id: web-fetch-http\n  name: '@deepseek-ai/dsh-web-fetch-http'\n"),
  );

  const report = await checkKernelDefaults({ overrideFiles: { baseline } });
  assert.equal(report.ok, false);
  assert.ok(problemsOfKind(report, "baseline-bytes-unattested").length === 1, "a re-recorded baseline has to be attested before it is believed");
  // And the invariant itself still fails on top of it, so the reason the
  // re-record was wrong is in the same report as the fact that it happened.
  assert.ok(problemsOfKind(report, "value-missing").some((problem) => problem.row === "web-fetch-http"));
});

test("an input this cannot read is an error, never a skip", async () => {
  // Absent evidence is not passing evidence. The nearest existing check
  // (dshProfilePatch.test.mjs, "every row the patch overrides is a row the
  // image's composition has") returns quietly when the baseline is missing,
  // which is the shape of the defect it is there to catch.
  await assert.rejects(
    () => checkKernelDefaults({ overrideFiles: { baseline: path.join(tmpdir(), "no-such-dump-config.json") } }),
    /cannot read baseline .*no-such-dump-config\.json/,
  );
  await assert.rejects(() => checkKernelDefaults({ dump: path.join(tmpdir(), "no-such-candidate.json") }), /cannot read the --dump configuration/);
});

test("wrapped scalar values match one-line dumps without absorbing adjacent keys", () => {
  const single = "- id: a\n  config:\n    key: !!js process.env.A || 'fallback'\n    values:\n      - first second\n    next: true\n";
  const wrapped = single.replace(" || ", " ||\n      ").replace("first second", "first\n        second");
  const keys = parseCordisDocument(wrapped).rows[0].keys;
  assert.deepEqual(keys, parseCordisDocument(single).rows[0].keys);
  assert.equal(keys.get("config.next"), "true");
  assert.throws(() => parseCordisDocument(single.replace(" || ", "\n      stray: ")), /the row scan is wrong/);
});

test("the checker stops rather than guessing when the composition stops parsing", async () => {
  // A parser that shrugs at a line it does not understand produces a short row
  // list, and a short row list produces zero findings. Both halves are checked:
  // the throw, and the floor that catches a scan which merely thinned out.
  assert.throws(() => parseCordisDocument("- id: a\n  name: x\n    stray: 1\n"), /the row scan is wrong/);
  assert.throws(() => parseCordisDocument("- id: a\n- id: a\n"), /two rows share the id/);

  const baseline = await mutatedCopy("dump-config.baseline.json", await readFile(source("baseline"), "utf8"), (text) =>
    text.split("\n").slice(0, 60).join("\n"),
  );
  const report = await checkKernelDefaults({ overrideFiles: { baseline } });
  assert.ok(
    problemsOfKind(report, "extraction-drift").some((problem) => problem.detail.startsWith("baselineRows:")),
    "a composition that suddenly has a handful of rows is a broken read, not a small composition",
  );
});

test("an expression and a literal that read alike are not the same setting", () => {
  // `mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'` and
  // `mode: workspace-write` behave identically today and differently the moment
  // the environment stops being set. Comparing them equal would hide a row that
  // stopped reading the container's environment - the class the memory note
  // "an env lever must reach the container" is about.
  assert.notEqual(scalarValue("!!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'"), scalarValue("'workspace-write'"));
  assert.equal(scalarValue("':memory:'"), ":memory:");
  assert.equal(scalarValue("!!js  process.cwd()"), "!!js process.cwd()");
});

test("every row the control plane's generated patch writes to is a row the image composed", async () => {
  // The addresses in the generated patch are the kernel's names, not ours, and
  // one of them was once inferred rather than read: the patch addressed
  // `permission-presets` with a `presets` list for weeks, DSH warned on stderr
  // and dropped it, and an unattended runtime sat on the stock policy that asks
  // and then waits. Nothing in the patch's own tests fails when the baseline is
  // unreadable - this one does, because a missing baseline is exactly when a
  // renamed row would go unnoticed.
  const baselineText = await readFile(source("baseline"), "utf8");
  const { byId } = parseCordisDocument(baselineText);
  assert.ok(byId.size > 100, `the recorded composition parsed to ${byId.size} rows; nothing below would mean anything`);

  const patch = renderProfilePatch({
    modelGatewayUrl: "https://open-science-web:8787/internal/model/v1",
    model: "deepseek-v4-pro",
    contextWindow: 1000000,
    sessionsDir: "/runtime/dsh-home/sessions",
    mcpServerPath: "/opt/evimed/mcp/evimed-research/server.py",
    mcpEnvironment: { OPEN_SCIENCE_PROJECT_ID: "prj_1" },
    presetSkillsDir: "/opt/evimed/skills",
    capabilitiesDir: "/opt/evimed/capabilities",
    capabilitySkillsDir: "/opt/evimed/capability-skills",
    capsuleMethodsDir: "/runtime/capsule/methods",
    capsuleGatewayUrl: "https://open-science-web:8787/internal/capsule/v1",
    workloadTokenFile: "/runtime/secrets/workload-token",
    bundleVersion: "0.1.0",
    dshVersion: BASELINE_PROVENANCE.dshVersion,
    limits: { deliveryAttemptLimit: 3, maxParallelChildren: 30, maxSteps: 200, maxTokens: 400000, evidenceStaleMinutes: 10, screeningBatchSize: 50 },
    flags: { hosted: true, askUser: false, review: false, capsule: true, requiredEnforcement: "full" },
  });

  const { rows } = parseCordisDocument(patch);
  const overrides = rows.filter((row) => !row.inserted);
  assert.ok(overrides.length >= 8, `the generated patch overrode ${overrides.length} rows; the scan lost them`);
  for (const row of overrides) {
    assert.ok(byId.get(row.id), `the control plane writes to \`${row.id}\`, which ${SOURCES.baseline} does not have`);
  }
  // Row level only, and deliberately: a patch legitimately writes keys the dump
  // does not print, because the dump shows a row's configured values and not
  // its schema defaults - `llm-deepseek.baseURL` and `permission.defaultPreset`
  // are both absent from the recorded composition and both land. Key-level
  // existence is therefore not decidable from a dump; the keys that must exist
  // are the ones DECLARED_INVARIANTS anchors, checked against the composition
  // itself rather than inferred from here.

  // The two addresses the incident was about, anchored rather than assumed.
  const anchored = DECLARED_INVARIANTS.filter((invariant) => invariant.assert === "present").map((invariant) => `${invariant.row}.${invariant.key}`);
  assert.deepEqual(anchored.sort(), ["approval.config.policy", "permission.config.presets"]);
  for (const row of ["approval", "permission"]) {
    assert.ok(
      overrides.some((entry) => entry.id === row),
      `${row} is anchored as an address the profile patch writes to, and the patch no longer writes to it`,
    );
  }
});

test("two identical configurations differ in nothing, and that is asserted rather than assumed", async () => {
  // The control that keeps every diff assertion above honest: if
  // `diffConfigurations` returned an empty list for any pair of inputs, every
  // classification test would still pass. Same bytes in, nothing out; one byte
  // changed, exactly one difference out.
  const baselineText = await readFile(source("baseline"), "utf8");
  const document = parseCordisDocument(baselineText);
  assert.deepEqual(diffConfigurations(document, parseCordisDocument(baselineText), []), []);

  const nudged = parseCordisDocument(baselineText.replace("    maxInlineTokens: 12500\n", "    maxInlineTokens: 12600\n"));
  assert.deepEqual(diffConfigurations(document, nudged, []), [
    { row: "spill-policy", key: "config.maxInlineTokens", before: "12500", after: "12600", klass: "upstream-default" },
  ]);
});

test("losing one entry from the ban list is caught, not absorbed", async () => {
  // Found by an adversarial pass. The deliberately-absent block is parsed with
  // whitespace-sensitive patterns — an entry is `#` + 2-3 spaces, a
  // continuation is `#` + 4 or more — so re-indenting one entry line by a
  // single space demotes a ban to prose. With a floor of six against nine
  // entries, three bans could vanish and every run stayed green. The count is
  // pinned exactly now: changing it is how a reviewer says the composition's
  // ban list changed on purpose.
  const preset = await readFile(path.join(repoRoot, SOURCES.preset), "utf8");

  const lines = preset.split("\n");
  const header = lines.findIndex((line) => /^#\s*Deliberately absent/i.test(line));
  assert.ok(header >= 0, "the preset must still carry the deliberately-absent block");
  const entry = lines.findIndex((line, index) => index > header && /^#\s{2,3}\S/.test(line));
  assert.ok(entry > header, "the block must still hold at least one entry");
  lines[entry] = lines[entry].replace(/^#\s{2,3}/, (match) => `${match} `);
  const presetPath = await mutatedCopy("agent.cordis.yml", preset, () => lines.join("\n"));

  const report = await checkKernelDefaults({ overrideFiles: { preset: presetPath } });
  const drift = report.problems.filter((problem) => problem.kind === "extraction-drift");
  assert.equal(drift.length, 1, "one demoted entry must be reported");
  assert.match(drift[0].detail, /found 7, expected exactly 8/);
});

test("a row form the parser cannot read stops it, rather than shrinking the list", () => {
  // The other half of the same lesson. This parser refuses YAML flow rows
  // instead of skipping them — loud, which is right — and this pins that,
  // because the day the preset adopts flow form the failure must be a visible
  // red rather than a quietly shorter invariant list.
  assert.throws(
    () => parseCordisDocument("- { id: a, name: '@x/flow' }"),
    /not a mapping key/,
  );
});

test("the recorded composition carries the persona the preset says, word for word", async () => {
  // The image build byte-diffs its own dump against the baseline, so a preset row whose text changed and a baseline left
  // behind is a build that fails after the work was reviewed (2026-10-17: the persona stopped naming the working directory,
  // `bbafb0efe`, and the baseline kept `工作目录 {{cwd}}` until the integrated calibration found it). This reads both files
  // and needs no kernel: the persona is the one row whose text is ours, so it is the one a preset edit changes by hand.
  const personaOf = (text) => {
    const found = /prefix: (?:>-\n(?=[ ]+你是 EviMed)|(你是 EviMed[^\n]*)\n)/.exec(text);
    assert.ok(found, "the persona prefix was not found, so this compared nothing");
    const lines = found[1] ? [found[1]] : [];
    const body = text.slice(found.index + found[0].length).split("\n");
    const indent = body[0].length - body[0].trimStart().length;
    for (const line of body) {
      if (!line.trim() || line.length - line.trimStart().length < indent) break;
      lines.push(line.trim());
    }
    assert.ok(lines.length >= 5, "the persona's folded block is five lines or more");
    return lines.join(" ");
  };
  const preset = personaOf(await readFile(source("preset"), "utf8"));
  const baseline = personaOf(await readFile(source("baseline"), "utf8"));
  assert.equal(baseline, preset, "re-record deploy/runtime-dsh/dump-config.baseline.json (and the provenance digest) after a persona edit");
});
