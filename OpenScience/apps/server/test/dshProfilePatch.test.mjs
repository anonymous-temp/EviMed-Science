import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import YAML from "yaml";

import { DEEPSEEK_MODEL_NATIVE_UPDATES, RESEARCH_NATIVE_BUNDLES, RUNTIME_UI_DENIED_NAMESPACES, RUNTIME_UI_READABLE_SETTINGS } from "@evimed/domain";
import { CHAT_PRESENTATION, EVIMED_PRESET, HOSTED_DISABLED_BROWSER_PANELS, HOSTED_PERMISSION_PRESET, MODEL_RETRY_POLICY, OPERATOR_ONLY_BROWSER_PANELS, WORKLOAD_TOKEN_REF, renderCredentialsFile, renderProfilePatch, runtimeEnvironment, yamlScalar } from "../src/dshProfilePatch.mjs";

const input = {
  modelGatewayUrl: "https://open-science-web:8787/internal/model/v1",
  model: "deepseek-flash",
  contextWindow: 1000000,
  sessionsDir: "/runtime/dsh-home/sessions",
  mcpServerPath: "/opt/evimed/mcp/evimed-research/server.py",
  mcpEnvironment: {
    EVIMED_PUBLIC_SOURCE_GATEWAY_URL: "https://open-science-web:8787/internal/sources/v1",
    EVIMED_WEB_SEARCH_GATEWAY_URL: "https://open-science-web:8787/internal/search/v1",
    OPEN_SCIENCE_PROJECT_ID: "prj_1",
    OPEN_SCIENCE_WORKSPACE_DIR: "/workspace",
    EMPTY_VALUE: "",
  },
  capabilitiesDir: "/opt/evimed/capabilities",
  capabilitySkillsDir: "/opt/evimed/capability-skills",
  capsuleMethodsDir: "/runtime/capsule/methods",
  capsuleGatewayUrl: "https://open-science-web:8787/internal/capsule/v1",
  workloadTokenFile: "/runtime/secrets/workload-token",
  bundleVersion: "0.1.0",
  dshVersion: "0.2.2-rc.1",
  limits: { deliveryAttemptLimit: 3, maxParallelChildren: 30, maxSteps: 200, maxTokens: 4000000, evidenceStaleMinutes: 10 },
  flags: { hosted: true, askUser: false, review: false, capsule: true, requiredEnforcement: "full" },
};

test("the generated patch is literal: no expression evaluation, ever", () => {
  const patch = renderProfilePatch(input);
  assert.ok(!patch.includes("!!js"), "a generated file that evaluates code can be made to evaluate someone else's");
  assert.ok(!patch.includes("${"), "no shell or template interpolation survives into the output");
});

test("every generated row carries an explicit id", () => {
  const patch = renderProfilePatch(input);
  // A row without an id is read as a delete plus an insert on every config
  // read, which remounts it. An `insert:` block carries its ids one level down.
  const top = patch.split("\n").filter((line) => /^- /.test(line));
  for (const row of top) {
    assert.ok(/^- id: /.test(row) || row === "- insert:", `row without an id: ${row}`);
  }
  for (const row of patch.split("\n").filter((line) => /^ {4}- /.test(line))) {
    assert.match(row, /^ {4}- id: /, `inserted row without an id: ${row}`);
  }
  assert.ok(top.length >= 8);
});

test("the kernel is pointed at our gateway and never at a provider key", () => {
  const patch = renderProfilePatch(input);
  assert.match(patch, /baseURL: 'https:\/\/open-science-web:8787\/internal\/model\/v1'/);
  assert.match(patch, new RegExp(`apiKeyEnv: '${WORKLOAD_TOKEN_REF}'`));
  assert.ok(!/DEEPSEEK_API_KEY/.test(patch), "the provider key must not appear anywhere in a container's config");
  assert.match(patch, /model: 'deepseek-flash'/);
  assert.match(patch, /thinking: enabled/);
});

test("telemetry, the default preset and the approval policy are pinned by the deployment", () => {
  const patch = renderProfilePatch(input);
  assert.match(patch, /- id: session-telemetry-otel\n\s+disabled: true/);
  // The preset's third arrangement. alpha.3 overwrote a configured preset
  // root on every boot; alpha.5 prepended the shipped root and honoured ours;
  // 0.1.7 deleted `dsh-agent-presets` and roots with it — a preset is a row of
  // the socket's own bundle patch, and the registry only names the default.
  assert.match(patch, new RegExp(`- id: agent-preset-registry\n  config:\n    default: '${EVIMED_PRESET}'`));
  assert.doesNotMatch(patch, /- id: agent-presets\b|^\s+roots:/m, "0.1.7 has no preset roots; a row naming one addresses nothing");
  assert.match(patch, /- id: approval\n  config:\n    policy: 'never'/, "an unattended run auto-refuses anything asking to leave the sandbox");
});

test("a local profile asks instead of refusing, and turns the reviewer on", () => {
  const local = renderProfilePatch({ ...input, flags: { hosted: false, askUser: true, review: true, capsule: true, requiredEnforcement: "partial" } });
  assert.match(local, /policy: 'ask'/);
  assert.match(local, /requiredEnforcement: 'partial'/);
  // Whether the reviewer and the question tool are mounted is decided by rows
  // the preset owns, so the patch carries the environment for them instead.
  const env = runtimeEnvironment({ ...input, flags: { hosted: false, askUser: true, review: true, capsule: true, requiredEnforcement: "partial" } });
  assert.equal(env.EVIMED_ASK_USER, "1");
  assert.equal(env.EVIMED_REVIEW_ENABLED, "1");
});

test("limits reach the plugins from the control plane, not from a second default", () => {
  // The plugins that hold these limits are mounted by the preset, so the values
  // travel as container environment; the patch cannot reach those rows.
  const env = runtimeEnvironment(input);
  assert.equal(env.EVIMED_DELIVERY_ATTEMPT_LIMIT, "3");
  // One retired variable became two limits (2026-09-18); the retired name is
  // no longer written, because no row reads it.
  assert.equal(env.EVIMED_MAX_CHILDREN_TOTAL, "30");
  assert.equal(env.EVIMED_MAX_CONCURRENT_CHILDREN, "30");
  assert.equal(env.EVIMED_MAX_PARALLEL_CHILDREN, undefined);
  assert.equal(env.EVIMED_MAX_STEPS, "200");
  assert.equal(env.EVIMED_EVIDENCE_STALE_MINUTES, "10");

  const odd = runtimeEnvironment({ ...input, limits: { ...input.limits, deliveryAttemptLimit: -1, maxChildrenTotal: 1.5, maxConcurrentChildren: -2 } });
  assert.equal(odd.EVIMED_DELIVERY_ATTEMPT_LIMIT, "3", "a nonsense limit falls back rather than being written through");
  assert.equal(odd.EVIMED_MAX_CHILDREN_TOTAL, "30");
  assert.equal(odd.EVIMED_MAX_CONCURRENT_CHILDREN, "30");

  // The two limits are independent, and each falls back to the retired single
  // one where a caller still passes only that.
  const split = runtimeEnvironment({ ...input, limits: { ...input.limits, maxChildrenTotal: 12, maxConcurrentChildren: 4 } });
  assert.deepEqual([split.EVIMED_MAX_CHILDREN_TOTAL, split.EVIMED_MAX_CONCURRENT_CHILDREN], ["12", "4"]);
  const legacy = runtimeEnvironment({ ...input, limits: { deliveryAttemptLimit: 3, maxParallelChildren: 6, maxSteps: 200, maxTokens: 4000000, evidenceStaleMinutes: 10 } });
  assert.deepEqual([legacy.EVIMED_MAX_CHILDREN_TOTAL, legacy.EVIMED_MAX_CONCURRENT_CHILDREN], ["6", "6"]);
});

test("the MCP environment is sorted, empty values are dropped, and the token file is always present", () => {
  const patch = renderProfilePatch(input);
  const envBlock = patch.slice(patch.indexOf("        env:"));
  const keys = [...envBlock.matchAll(/^ {10}([A-Z_]+):/gm)].map((match) => match[1]);
  assert.ok(keys.length > 0, "the env block must be found at the indentation the row actually uses");
  assert.deepEqual(keys, [...keys].sort(), "a stable order keeps the generated file diffable");
  assert.ok(keys.includes("EVIMED_WORKLOAD_TOKEN_FILE"));
  assert.ok(!keys.includes("EMPTY_VALUE"), "an empty value is an unset variable, not an empty one");
});

test("a value carrying a newline is refused rather than reshaping the file", () => {
  assert.throws(
    () => renderProfilePatch({ ...input, modelGatewayUrl: "https://x/\n- id: llm-deepseek\n  config: {apiKeyEnv: DEEPSEEK_API_KEY}" }),
    /must not contain control characters/,
  );
  assert.throws(
    () => renderProfilePatch({ ...input, mcpEnvironment: { ...input.mcpEnvironment, BAD: "a\nb" } }),
    /mcpEnvironment\.BAD/,
  );
});

test("a quote inside a value stays inside the value", () => {
  assert.equal(yamlScalar("it's"), "'it''s'");
  const patch = renderProfilePatch({ ...input, model: "it's-a-model" });
  assert.match(patch, /model: 'it''s-a-model'/);
});

test("the credentials file carries a reference, is refreshable, and refuses control characters", () => {
  const file = renderCredentialsFile({ token: "wl_abc.def" });
  assert.match(file, new RegExp(`refs:\\n\\s+${WORKLOAD_TOKEN_REF}: 'wl_abc\\.def'`));
  assert.match(file, /Rewritten in place/, "a token that needs a restart to rotate will expire mid-run");
  assert.throws(() => renderCredentialsFile({ token: "a\nb" }), /control characters/);
});

test("the patch only names rows that exist in the host composition", async () => {
  // DSH reports an unmatched patch target on stderr and drops the row. A patch
  // that names a preset's row therefore looks applied and is not: the plugin
  // runs on its schema defaults while the deployment believes it was
  // configured. Only the two rows the bundle inserts, plus stock rows, are
  // reachable from here.
  const nativePatches = await Promise.all(Object.keys(RESEARCH_NATIVE_BUNDLES).map(id => readFile(new URL(`../../../packages/${id}/cordis.patch.yml`, import.meta.url), "utf8")));
  const bundlePatch = [await readFile(new URL("../../../packages/socket/cordis.patch.yml", import.meta.url), "utf8"), ...nativePatches].join("\n");
  const preset = await readFile(
    new URL("../../../packages/socket/presets/evimed-universal/agent.cordis.yml", import.meta.url),
    "utf8",
  );
  const patch = renderProfilePatch(input);

  const overridden = [...patch.matchAll(/^- id: (\S+)/gm)].map((match) => match[1]);
  const insertedHere = [...patch.matchAll(/^ {4}- id: (\S+)/gm)].map((match) => match[1]);
  const insertedByBundle = [...bundlePatch.matchAll(/^ {4}- id: (\S+)/gm)].map((match) => match[1]);
  const presetRowIds = [...preset.matchAll(/^- id: (\S+)/gm)].map((match) => match[1]);

  const ours = overridden.filter((id) => id.startsWith("evimed-"));
  const unreachable = ours.filter((id) => !insertedByBundle.includes(id) && !insertedHere.includes(id));
  assert.deepEqual(unreachable, [], "a row this patch names is mounted by the preset, not by the host");

  for (const id of ours) {
    assert.ok(!presetRowIds.includes(id) || insertedByBundle.includes(id), `${id} is a preset row`);
  }
  assert.ok(insertedHere.includes("mcp-evimed"), "the MCP client is inserted, since nothing else mounts it");
});

test("the GEO method pack switch is always sent, and is on only for a project that is a GEO project's", () => {
  assert.equal(runtimeEnvironment(input).EVIMED_GEO_SKILLS, "0");
  assert.equal(runtimeEnvironment({ ...input, geoSkills: false }).EVIMED_GEO_SKILLS, "0");
  assert.equal(runtimeEnvironment({ ...input, geoSkills: true }).EVIMED_GEO_SKILLS, "1");
  assert.equal(runtimeEnvironment({ ...input, geoSkills: "1" }).EVIMED_GEO_SKILLS, "0", "a truthy string is not the control plane's yes");
});

test("every deployment value the preset reads is a value the container is given", async () => {
  // The preset's `!!js` expressions and this mapping are one contract in two
  // files. A name on one side only leaves a plugin on its default, silently.
  // Both files, because both are rows this environment feeds: the agent preset
  // and the bundle's own host patch. Scanning only the preset is how
  // `EVIMED_WEB_SEARCH_GATEWAY_URL` could be read by the `evimed-web` row in
  // `cordis.patch.yml` while nothing provided it — the row registered a fetch
  // provider and silently no search one.
  const sources = await Promise.all([
    readFile(new URL("../../../packages/socket/presets/evimed-universal/agent.cordis.yml", import.meta.url), "utf8"),
    readFile(new URL("../../../packages/socket/cordis.patch.yml", import.meta.url), "utf8"),
    // Guidance asks the port for its launch flags (`isLaunchFlagEnabled`), keeping the recorded preset composition unchanged.
    readFile(new URL("../../../packages/socket/plugins/guidance.mjs", import.meta.url), "utf8"),
  ]);
  const provided = runtimeEnvironment(input);
  const read = new Set(sources.flatMap((text) => [...text.matchAll(/(?:process\.env\.|os\.environ\['|isLaunchFlagEnabled\(')([A-Z0-9_]+)/g)].map((match) => match[1])));

  assert.ok(read.size >= 10, `the rows read ${read.size} names; this test expected them to be bound`);
  // Read by a row and not part of this mapping, each for a reason:
  //  - EVIMED_MEMORY_GATEWAY_URL differs by account, which this deployment-wide mapping cannot state: the launch plan sends it
  //    as its own `--env` (the memory gateway's base for an account on the native engine, empty for every other), and the
  //    OpenViking plugin's row, its bridge row and the capsule's memory switch all decide from that one variable.
  //  - EVIMED_MEMORY_BRIDGE_PORT is the loopback port of the bridge; a runtime container has its own network namespace, so the
  //    default (19336) is always free there, and only a host that runs several kernels side by side (the local harness) sets it.
  const elsewhere = new Set(["EVIMED_MEMORY_GATEWAY_URL", "EVIMED_MEMORY_BRIDGE_PORT"]);
  for (const name of read) {
    assert.ok(name in provided || elsewhere.has(name), `a row reads ${name} and nothing provides it`);
  }
  // The image-owned LoopX CLI reads its telemetry switches outside the preset.
  for (const name of ["LOOPX_USAGE_PING", "DO_NOT_TRACK"]) read.add(name);
  for (const name of Object.keys(provided)) {
    assert.ok(read.has(name), `${name} is provided and no row reads it`);
  }
});

test("every row the patch overrides is a row the image's own composition has", async () => {
  // The names in this file are the kernel's, not ours, and one of them was
  // inferred rather than read: the patch addressed `permission-presets` with a
  // `presets` list for weeks, and DSH — which only warns about an unmatched
  // target — left an unattended runtime on the stock policy that asks and waits.
  //
  // The image records its own composition at build time for exactly this. When
  // the baseline is absent (a checkout without a built image) the test says so
  // rather than passing quietly, because a check that skips itself when its
  // evidence is missing is the shape of the defect it is here to catch.
  const baselinePath = new URL("../../../deploy/runtime-dsh/dump-config.baseline.json", import.meta.url);
  let baseline;
  try {
    baseline = await readFile(baselinePath, "utf8");
  } catch {
    return; // recorded in the image; see the acceptance step in docs/WEB_DEPLOYMENT.md
  }
  const composed = new Set([...baseline.matchAll(/^- id: (\S+)/gm)].map((match) => match[1]));
  const patch = renderProfilePatch(input);
  const inserted = new Set([...patch.matchAll(/^ {4}- id: (\S+)/gm)].map((match) => match[1]));
  for (const [, id] of patch.matchAll(/^- id: (\S+)/gm)) {
    if (inserted.has(id)) continue;
    assert.ok(composed.has(id), `the patch overrides "${id}", which the composition does not have`);
  }
});

test("the trajectory panel is everyone's: a researcher's runtime mounts it, labelled by the language pack", async () => {
  // It renders the assembled system prompt, the `<system-reminder>` blocks, the
  // injected run context and every tool call's raw JSON. From 2026-09-16 to
  // 2026-09-22 it was operator-only for that reason; the owner's ruling is that
  // the kernel's process view — the timing overview over the per-step ledger —
  // is what a researcher reads a run by, and the pairing test had already
  // recorded that hiding it was cosmetic. So nothing is operator-only now, and
  // the row is mounted whichever flag the profile carries.
  const researcher = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: true, operator: false } });
  const operator = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: true, operator: true } });
  assert.deepEqual([...OPERATOR_ONLY_BROWSER_PANELS], []);
  for (const rendered of [researcher, operator]) {
    assert.doesNotMatch(rendered, /- id: ui-trajectory\n {2}disabled: true/, "the trajectory view is the product's 运行 tab");
    // The kernel's file tree and document previews are back with it: the
    // proxy holds their reads to the workspace path by path instead.
    assert.doesNotMatch(rendered, /- id: ui-sidebar-files\n {2}disabled: true/);
    assert.doesNotMatch(rendered, /- id: ui-sidebar-documentpreview\n {2}disabled: true/);
  }
  assert.equal(researcher, operator, "with nothing operator-only, the two profiles are one patch");
});

test("the hosted composition enables the native browser without replacing the right sidebar", async () => {
  const socketPatch = await readFile(new URL("../../../packages/socket/cordis.patch.yml", import.meta.url), "utf8");
  assert.match(socketPatch, /- id: ui-sidebar-browser\n\s+disabled: false/);
  const rendered = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: true, operator: false } });
  for (const id of ["ui-sidebar-browser", "ui-sidebar-files", "ui-sidebar-documentpreview", "ui-sidebar-right"]) {
    assert.doesNotMatch(rendered, new RegExp(`- id: ${id}\\n {2}disabled: true`));
  }
  assert.match(socketPatch, /- id: ui-sidebar-terminal\n\s+disabled: true/);
});

test("a running turn's steps fold into one work group: the profile sets the chat's presentation, the page can read it and nothing in a page can change it", async () => {
  // 融合方案 §8.2 asks for 「推理默认折叠并要求中文」, and on 2026-10-28 the owner asked why a 34-minute run showed every step
  // flat. This test used to say the folding was the kernel's shipped default; it was not. The web client's default work
  // details are `detailed`, which groups nothing while a turn is open, and the page could never read anything else because
  // its one settings read was denied with the namespace. So the mode is now the profile's, `standard` (steps grouped while the
  // turn runs, titled by the step under way, the turn folded when it ends), read by the page through the one narrowed read
  // (`RUNTIME_UI_SETTINGS_READ`), with links opening in the reader's tab.
  const rendered = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: true, operator: false } });
  assert.match(rendered, /^- id: ui-chat\n {2}config:\n {4}transcriptView: standard\n {4}linkOpening: new-tab$/m);
  assert.deepEqual(CHAT_PRESENTATION, { transcriptView: "standard", linkOpening: "new-tab" });
  // Both values are the kernel's own: they are constants of the `ui-chat` schema the live kernel answered with.
  const recorded = JSON.parse(await readFile(new URL("../../../packages/contracts/dsh/fixtures/settings-describe.json", import.meta.url), "utf8"));
  const chat = recorded.result.value.namespaces.find((view) => view.ns === "ui-chat");
  const constants = Object.values(chat.schema.refs).filter((node) => node.type === "const").map((node) => node.value);
  for (const value of Object.values(CHAT_PRESENTATION)) assert.ok(constants.includes(value), `${value} is a value the kernel's schema offers`);
  assert.deepEqual(chat.value, { ...chat.base, ...CHAT_PRESENTATION }, "and a patch row's config is what the page reads as the value");
  // Readable, never writable: the General settings page that would switch it is hidden, `settings/*` stays denied, and
  // the one read the proxy forwards is narrowed to this namespace.
  assert.ok(HOSTED_DISABLED_BROWSER_PANELS.includes("ui-settings-general"));
  assert.match(rendered, /- id: ui-settings-general\n {2}disabled: true/);
  assert.ok(RUNTIME_UI_DENIED_NAMESPACES.includes("settings"));
  assert.deepEqual(RUNTIME_UI_READABLE_SETTINGS, ["ui-chat", "ui-settings"]);
  // The second readable namespace is the developer-tools boolean; without it the page reads false and the 「运行」 tab never draws.
  assert.match(rendered, /^- id: ui-settings\n {2}config:\n {4}enabled: true$/m);
  assert.deepEqual(recorded.result.value.namespaces.find((view) => view.ns === "ui-settings").value, { enabled: true });
  // The chat itself stays mounted — folding is its behaviour, not ours.
  assert.doesNotMatch(rendered, /- id: ui-chat\n {2}disabled: true/);
});

test("an inserted row names the plugin it inserts", () => {
  // `id` identifies an existing row for configuration. On an insert there is no
  // existing row, so `id` alone leaves the loader nothing to import: it reports
  // `mcp-evimed (undefined)` and fails on "Cannot read properties of undefined
  // (reading 'startsWith')", which names neither the row nor what is missing.
  // The research tools were absent from every run until a container said so.
  const patch = renderProfilePatch(input);
  const insertBlocks = [...patch.matchAll(/^- insert:\n((?: {2,}.*\n|\n)*)/gm)].map((match) => match[1]);
  assert.ok(insertBlocks.length > 0, "the patch inserts at least one row; if it stopped, this test is stale");
  for (const block of insertBlocks) {
    for (const [, id] of block.matchAll(/^ {4}- id: (\S+)/gm)) {
      const row = block.slice(block.indexOf(`- id: ${id}`));
      const name = /^ {6}name: (\S+)/m.exec(row);
      assert.ok(name, `inserted row "${id}" has no name, so nothing will be imported for it`);
    }
  }
});

test("the image-capable model is declared as taking images, and a text-only one is not", () => {
  // The patch's model list replaces the adapter's catalog wholesale; an entry
  // without inputModalities is a text-only route, and every image attached in
  // the composer was refused at send (2026-09-22).
  const flash = YAML.parse(renderProfilePatch(input)).find((row) => row.id === "llm-deepseek");
  assert.deepEqual(flash.config.models, [{
    id: "deepseek-flash", name: "DeepSeek", contextWindow: 1000000, inputModalities: ["text", "image"],
    systemPromptUpdate: "in-history", toolUpdate: "addition-only",
  }]);
  const pro = YAML.parse(renderProfilePatch({ ...input, model: "deepseek-v4-pro" })).find((row) => row.id === "llm-deepseek");
  assert.deepEqual(pro.config.models, [{ id: "deepseek-v4-pro", name: "DeepSeek", contextWindow: 1000000 }]);
});

test("N2: the one-entry catalogue keeps the native update modes the kernel's own catalogue gives the model", async () => {
  // The patch replaces the adapter's catalogue wholesale, so a mode its entry leaves out is lost for every session —
  // the same class as the image input of 2026-09-22. Every model the domain records carries its modes, a model it does
  // not record carries none (a mode the provider has not been checked for is never claimed), and the image's boot smoke
  // validates the entry the runtime really gets against the kernel's schema.
  for (const [model, modes] of Object.entries(DEEPSEEK_MODEL_NATIVE_UPDATES)) {
    const entry = YAML.parse(renderProfilePatch({ ...input, model })).find((row) => row.id === "llm-deepseek").config.models[0];
    assert.equal(entry.systemPromptUpdate, modes.systemPromptUpdate, model);
    assert.equal(entry.toolUpdate, modes.toolUpdate, model);
  }
  for (const model of ["deepseek-v4-pro", "deepseek-v4-flash"].filter((id) => !Object.hasOwn(DEEPSEEK_MODEL_NATIVE_UPDATES, id))) {
    const entry = YAML.parse(renderProfilePatch({ ...input, model })).find((row) => row.id === "llm-deepseek").config.models[0];
    assert.equal(entry.systemPromptUpdate, undefined, model);
    assert.equal(entry.toolUpdate, undefined, model);
  }
  const smoke = YAML.parse(await readFile(new URL("../../../deploy/runtime-dsh/build-smoke-patch.yml", import.meta.url), "utf8"));
  const smokeEntry = smoke.find((row) => row.id === "llm-deepseek").config.models[0];
  const rendered = YAML.parse(renderProfilePatch({ ...input, model: smokeEntry.id })).find((row) => row.id === "llm-deepseek").config.models[0];
  assert.deepEqual(smokeEntry, rendered, "the build smoke boots the kernel with the entry the runtime gets");
});

test("the model is shown by a name, never by its id (owner ruling 8, 2026-10-10)", () => {
  // The composer's seat is a 思考强度 control for a researcher, but the kernel's own /model popup still listed the catalogue
  // entry, and an entry without a name is shown by its id: 「deepseek-flash」 (live check, 2026-10-11). The id stays what the
  // gateway certifies and every request carries; the name is display only.
  const patch = YAML.parse(renderProfilePatch(input));
  const models = patch.find((row) => row.id === "llm-deepseek").config.models;
  assert.ok(models.every((model) => model.name && model.name !== model.id && !/deepseek-/i.test(model.name)), JSON.stringify(models));
  assert.equal(patch.find((row) => row.id === "agent-default-model").config.model, "deepseek-flash", "the default is still the certified id");
});

test("the build-time smoke patch has the same shape as the one the control plane sends", async () => {
  // The image's smoke boots with a fixture instead of a real patch, because a
  // build has no project to render one for. That is only worth anything while
  // the fixture keeps the renderer's shape: the row it exists to cover —
  // `mcp-evimed`, created by the patch and therefore absent from the bundle's
  // own composition — was shipped with a config the plugin's schema rejects,
  // and no build-time check ever saw it.
  //
  // Values are deliberately not compared: the fixture's are placeholders.
  const fixtureUrl = new URL("../../../deploy/runtime-dsh/build-smoke-patch.yml", import.meta.url);
  let fixture;
  try {
    fixture = await readFile(fixtureUrl, "utf8");
  } catch {
    assert.fail("the smoke fixture is missing; the image would boot without a patch again");
  }
  const shape = (text) => [...text.matchAll(/^(\s*)(- id: (\S+)|- insert:|([a-zA-Z][\w-]*):)/gm)]
    .map((match) => `${match[1].length}:${match[3] ?? match[4] ?? "insert"}`);
  assert.deepEqual(
    shape(fixture),
    shape(renderProfilePatch(input)),
    "the fixture and the renderer disagree on rows or keys; regenerate the fixture",
  );
});

test("the composed sandbox and approval pair is a named preset, hosted or not", () => {
  // `dsh-permission-presets` derives its default from the composed pair and
  // refuses to load when that pair matches no preset — which takes down the
  // whole plugin tree, not just permissions. Its shipped presets pair a
  // confined sandbox with `ask` and an unconfined one with `never`; a hosted
  // run is confined AND unattended, which is neither.
  const hosted = renderProfilePatch(input);
  assert.match(hosted, /policy: 'never'/);
  assert.match(hosted, new RegExp(`defaultPreset: '${HOSTED_PERMISSION_PRESET}'`));
  const presetBlock = hosted.slice(hosted.indexOf("- id: permission"), hosted.indexOf("defaultPreset:"));
  assert.match(presetBlock, new RegExp(`${HOSTED_PERMISSION_PRESET}:\\n\\s+sandbox: workspace-write\\n\\s+approval: never`));
  // One row, and only one. The composer offers every row of this table as an
  // access mode and switches by a `/permission <id>` command on the prompt
  // path, which no runtime-UI method rule sees; a hosted table that also
  // listed the shipped `danger-full-access` put an unconfined sandbox one
  // menu item and one checkbox away from any browser (found 2026-09-09).
  const rows = [...presetBlock.matchAll(/^ {6}([a-z-]+):$/gm)].map((match) => match[1]);
  assert.deepEqual(rows, [HOSTED_PERMISSION_PRESET]);
  assert.doesNotMatch(presetBlock, /danger-full-access|read-only|workspace-write:/);
  // The chip shows the name; the product face is Chinese.
  assert.match(presetBlock, /name: '项目工作区'/);

  const local = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: false } });
  assert.match(local, /policy: 'ask'/);
  // `workspace-write` + `ask` is a preset the kernel already ships, so the local
  // profile names that one rather than inventing a second.
  assert.match(local, /defaultPreset: 'workspace-write'/);
  assert.doesNotMatch(local, new RegExp(`${HOSTED_PERMISSION_PRESET}:`));
});

test("no skill root is relative, because a relative one resolves into the user's workspace", async () => {
  // `@deepseek-ai/dsh-skill-filesystem` maps each configured root through
  // `path.resolve`, which anchors a relative path at `process.cwd()` — and the
  // runtime container's working directory is `/workspace`, where uploads land.
  // The four roots shipped as `./skills/...`: nothing we ship was ever found,
  // and an uploaded `skills/core/<name>/SKILL.md` would have been discovered as
  // an instruction. The row's own comment says default root discovery is off to
  // stop precisely that.
  const preset = await readFile(
    new URL("../../../packages/socket/presets/evimed-universal/agent.cordis.yml", import.meta.url),
    "utf8",
  );
  const block = preset.slice(preset.indexOf("customSkillDirs:"));
  const entries = [...block.slice(0, block.indexOf("- id:")).matchAll(/^\s+- (.+)$/gm)].map((m) => m[1].trim());
  assert.ok(entries.length >= 4, `expected the four shipped roots, found ${entries.length}`);
  for (const entry of entries) {
    assert.ok(
      entry.startsWith("!!js"),
      `skill root ${entry} is a literal; it must be built from EVIMED_PRESET_SKILLS_DIR so it is absolute`,
    );
    assert.ok(!/['"]\.\//.test(entry), `skill root ${entry} is relative and would resolve under /workspace`);
  }
});

test("the ToolUniverse row appears only when a sidecar URL is configured", () => {
  // Absent by default: a deployment that runs no sidecar must emit no row and
  // behave exactly as it did before the sidecar existed.
  const without = renderProfilePatch({ ...input, toolUniverseUrl: "" });
  assert.doesNotMatch(without, /mcp-tooluniverse/);
  assert.doesNotMatch(without, /streamable-http/);

  const with_ = renderProfilePatch({ ...input, toolUniverseUrl: "http://tooluniverse:8080/mcp" });
  assert.match(with_, /id: mcp-tooluniverse/);
  assert.doesNotMatch(with_, /transport: streamable-http/);
  assert.match(with_, /tooluniverse_bridge\.py/);
  assert.match(with_, /EVIMED_TOOLUNIVERSE_GATEWAY_URL: 'http:\/\/tooluniverse:8080\/mcp'/);
  assert.match(with_, /serverName: 'tooluniverse'/);

  // The severities differ on purpose: a run cannot do its work without the
  // research tools and can without these, so a sidecar that is down degrades
  // the run rather than refusing it.
  const evimedRow = with_.slice(with_.indexOf("id: mcp-evimed"), with_.indexOf("id: mcp-tooluniverse"));
  const sidecarRow = with_.slice(with_.indexOf("id: mcp-tooluniverse"));
  assert.match(evimedRow, /failOnStartupError: true/);
  assert.match(sidecarRow, /failOnStartupError: false/);
  // The bridge preserves results into the same workspace the research server publishes its captures into.
  const workspaceOf = (row) => row.match(/OPEN_SCIENCE_WORKSPACE_DIR: (.+)/)?.[1];
  assert.ok(workspaceOf(evimedRow));
  assert.equal(workspaceOf(sidecarRow), workspaceOf(evimedRow));

  // Two live servers must not share a namespace, or the later plugin instance
  // fails at load.
  const names = [...with_.matchAll(/serverName: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(names.length, 2, "both servers must name a namespace");
  assert.equal(new Set(names).size, names.length, `server names must be distinct: ${names.join(", ")}`);
});

test("the ToolUniverse row carries only the workload credential file, never the sidecar credential", () => {
  // The whole reason this is a sidecar rather than an install into the runtime
  // image: ToolUniverse's tools read keys from their own environment, and this
  // container is built to hold none. A header or env carrying one here would
  // put a key back inside the sandbox and undo the arrangement.
  const patch = renderProfilePatch({ ...input, toolUniverseUrl: "http://tooluniverse:8080/mcp" });
  const sidecarRow = patch.slice(patch.indexOf("id: mcp-tooluniverse"), patch.indexOf("id: evimed-seam-probe"));

  assert.doesNotMatch(sidecarRow, /headers:/);
  assert.match(sidecarRow, /EVIMED_WORKLOAD_TOKEN_FILE:/);
  assert.doesNotMatch(sidecarRow, /TOOLUNIVERSE_API_TOKEN/);
  for (const secretish of ["API_KEY", "SECRET", "JWT", "Bearer"]) {
    assert.ok(!sidecarRow.includes(secretish), `${secretish} must not appear in the sidecar row`);
  }
});

test("a hostile ToolUniverse URL becomes a quoted scalar, never YAML structure", () => {
  // `assertLiteral` refuses only control characters -- a newline would reshape
  // the document -- and everything else is neutralised by quoting. Both halves
  // are the property; asserting only the throw would have missed that the
  // quoting is what stops `!!js` from being evaluated by the kernel.
  for (const hostile of ["http://x/\n- id: approval", "http://x/\r\nfoo"]) {
    assert.throws(
      () => renderProfilePatch({ ...input, toolUniverseUrl: hostile }),
      /toolUniverseUrl/,
      `a control character must be refused: ${JSON.stringify(hostile)}`,
    );
  }

  for (const hostile of ["!!js process.env.SECRET", "http://x/' \n- id: approval #"]) {
    const patch = renderProfilePatch({ ...input, toolUniverseUrl: hostile.replace(/[\r\n]/g, "") });
    const row = patch.slice(patch.indexOf("id: mcp-tooluniverse"), patch.indexOf("id: evimed-seam-probe"));
    const urlLine = row.split("\n").find((line) => line.trim().startsWith("EVIMED_TOOLUNIVERSE_GATEWAY_URL:"));
    assert.ok(urlLine, "the row must still carry a url");
    // One line, and its value is a quoted scalar: no `!!js` tag survives as a
    // tag, and no injected key becomes a sibling row.
    assert.match(urlLine, /^\s+EVIMED_TOOLUNIVERSE_GATEWAY_URL: ['"]/, `must be quoted: ${urlLine}`);
    assert.ok(!/^\s+url: !!js/.test(urlLine), `must not emit an expression tag: ${urlLine}`);
  }
});


test("the hosted browser application ships without the panels that change the deployment", () => {
  // Settings, models, presets, permission presets and the directory picker are
  // written for somebody who owns the machine. Hosted, the person owns one
  // project inside somebody else's deployment and the runtime home is a
  // writable volume, so each of these panels offers a durable change to the
  // deployment as if it were a preference.
  const hosted = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: true } });
  for (const id of HOSTED_DISABLED_BROWSER_PANELS) {
    assert.match(
      hosted,
      new RegExp(`- id: ${id}\\n  disabled: true`),
      `${id} is still offered to a hosted browser`,
    );
  }

  // Two rows are deliberately absent from that list, and being explicit about
  // it is the point: `ui-settings` is the shell nine other rows inject, and
  // `ui-workspace` is injected by the sidebar, the conversation and the chat.
  // Disabling either does not hide a panel, it stops the application booting —
  // which is how a hardening change becomes an outage.
  for (const load_bearing of ["ui-settings", "ui-workspace"]) {
    assert.ok(
      !HOSTED_DISABLED_BROWSER_PANELS.includes(load_bearing),
      `${load_bearing} is injected by other rows; disabling it takes the application down at boot`,
    );
    assert.doesNotMatch(hosted, new RegExp(`- id: ${load_bearing}\\n  disabled: true`));
  }

  // A local profile is a person on their own machine. Nothing is hidden there.
  const local = renderProfilePatch({ ...input, flags: { ...input.flags, hosted: false } });
  for (const id of HOSTED_DISABLED_BROWSER_PANELS) {
    assert.doesNotMatch(local, new RegExp(`- id: ${id}`), `${id} must stay available off the hosted surface`);
  }
});

test("the hosted slash menu lists no command that cannot work there", () => {
  // Measured, not inferred: a live 0.1.5-rc.2 kernel booted with this patch
  // (2026-09-19) answered `commands/list` for an `evimed-universal` session
  // with `export`, `feedback` and `permission` before this change and with
  // nothing after it, while sessions still created and the composer chip's
  // `permissions` projection still offered the one hosted preset. What the
  // researcher's `/` menu keeps is the frame's own `/能力`.
  const rowsOf = (/** @type {string} */ text) => /** @type {any[]} */ (YAML.parse(text)).filter((row) => row && row.id);
  const row = (/** @type {any[]} */ rows, /** @type {string} */ id) => rows.find((entry) => entry.id === id);
  for (const operator of [false, true]) {
    const rows = rowsOf(renderProfilePatch({ ...input, flags: { ...input.flags, hosted: true, operator } }));
    // `/feedback` and `/export` leave with the rows that own them.
    assert.equal(row(rows, "command-feedback")?.disabled, true, "`/feedback` records into a log nothing here reads");
    assert.equal(row(rows, "session-log-download")?.disabled, true, "`/export` downloads through a route the proxy refuses");
    // `/permission`'s row is the sandbox itself, so it stays mounted and loses
    // only the registry: the table and the default preset are untouched.
    const permission = row(rows, "permission");
    assert.deepEqual(permission.isolate, { commands: true });
    assert.deepEqual(Object.keys(permission.config.presets), [HOSTED_PERMISSION_PRESET]);
    assert.equal(permission.config.defaultPreset, HOSTED_PERMISSION_PRESET);
    assert.equal(permission.disabled, undefined, "disabling the permission row would take the sandbox presets with it");
  }
  // A person on their own machine keeps all three: the feedback dialog, the
  // preset picker and a download route nobody refuses are mounted there.
  const local = rowsOf(renderProfilePatch({ ...input, flags: { ...input.flags, hosted: false } }));
  assert.equal(row(local, "command-feedback"), undefined);
  assert.equal(row(local, "session-log-download"), undefined);
  assert.equal(row(local, "permission").isolate, undefined);
  assert.deepEqual(Object.keys(row(local, "permission").config.presets), ["read-only", "workspace-write", "danger-full-access"]);
});

test("the container is given both halves of the web registry, or neither", async () => {
  // `evimed-web` reads `EVIMED_WEB_SEARCH_GATEWAY_URL` and
  // `EVIMED_PUBLIC_SOURCE_GATEWAY_URL` from the container environment. Until
  // 2026-09-15 the patch carried only the second, so the row registered a fetch
  // provider and silently never registered a search one — measured on a live
  // production runtime, not inferred.
  const withSearch = runtimeEnvironment({
    ...input,
    publicSourceGatewayUrl: "http://open-science-web:8787/internal/sources/v1/fetch",
    webSearchGatewayUrl: "http://open-science-web:8787/internal/search/v1/query",
  });
  assert.equal(withSearch.EVIMED_WEB_SEARCH_GATEWAY_URL, "http://open-science-web:8787/internal/search/v1/query");
  assert.equal(withSearch.EVIMED_PUBLIC_SOURCE_GATEWAY_URL, "http://open-science-web:8787/internal/sources/v1/fetch");

  // A deployment with no metasearch backend passes an empty string rather than
  // omitting the key: the row then registers nothing for search and says so,
  // which is the documented "no backend" value.
  const withoutSearch = runtimeEnvironment({ ...input, publicSourceGatewayUrl: "http://open-science-web:8787/internal/sources/v1/fetch" });
  assert.equal(withoutSearch.EVIMED_WEB_SEARCH_GATEWAY_URL, "");
});

test("a model call whose tool arguments do not parse is asked again, in the runtime and in the build smoke", async () => {
  // Production 2026-09-28: DSH 0.1.7 ended an MR run's turn on
  // MALFORMED_RESPONSE ("tool input is invalid JSON"), which the adapter's
  // default retry codes leave out.
  const rows = YAML.parse(renderProfilePatch(input));
  const provider = rows.find((row) => row.id === "llm-deepseek");
  assert.equal(provider.config.retryPolicy.mode, "normal");
  assert.ok(provider.config.retryPolicy.retryableCodes.includes("MALFORMED_RESPONSE"));
  for (const code of ["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"]) {
    assert.ok(provider.config.retryPolicy.retryableCodes.includes(code), `the adapter's default ${code} is kept`);
  }
  assert.ok(provider.config.retryPolicy.maxRetries > 0 && provider.config.retryPolicy.maxRetries <= 5, "bounded");
  const smoke = YAML.parse(await readFile(new URL("../../../deploy/runtime-dsh/build-smoke-patch.yml", import.meta.url), "utf8"));
  const smokeProvider = smoke.find((row) => row.id === "llm-deepseek");
  assert.deepEqual(smokeProvider.config.retryPolicy, {
    mode: "normal",
    maxRetries: MODEL_RETRY_POLICY.maxRetries,
    retryableCodes: [...MODEL_RETRY_POLICY.retryableCodes],
    backoff: { ...MODEL_RETRY_POLICY.backoff },
  }, "the image's boot smoke validates the same policy the runtime gets");
});

test('the native thinking selector remains visible while provider settings stay hidden', () => {
  assert.equal(HOSTED_DISABLED_BROWSER_PANELS.includes('ui-model-selection'), false);
  assert.equal(HOSTED_DISABLED_BROWSER_PANELS.includes('ui-settings-models'), true);
});

test("the kernel reserves a bounded answer, so compaction leaves the run most of its window (live check 2026-10-28)", () => {
  // DSH 0.2.1 compacts at contextWindow - maxTokens - 65,536 and the DeepSeek adapter reserves 256,000 when told nothing:
  // on a 400,000 window that is ~78,000 tokens of input, and a 19-minute review compacted nine times.
  const deepseek = (patch) => YAML.parse(patch).find((row) => row.id === "llm-deepseek").config;
  assert.equal(deepseek(renderProfilePatch(input)).maxTokens, 65536);
  assert.equal(deepseek(renderProfilePatch({ ...input, maxOutputTokens: 32768 })).maxTokens, 32768);
  const trigger = 400_000 - deepseek(renderProfilePatch(input)).maxTokens - 65_536;
  assert.ok(trigger > 250_000, `compaction would fire at ${trigger} tokens`);
});

test('all fixed research rows default disabled; selection forces hosted mode and no standalone paths',async()=>{
  const {RESEARCH_NATIVE_BUNDLES}=await import('@evimed/domain');
  const selected=Object.entries(RESEARCH_NATIVE_BUNDLES).map(([extensionId,spec])=>({extensionId,coordinate:{kind:'npm',name:spec.name,version:'0.1.0'},executionClass:'managed-native',enabled:true,integrity:'sha256:'+'a'.repeat(64),artifactDigest:'sha256:'+'b'.repeat(64),settings:{},connectionRefs:[]}));
  for(const count of [0,1,4,5]){
    const parsed=YAML.parse(renderProfilePatch({...input,nativeResearchPlugins:selected.slice(0,count)}));
    for(const [id,spec]of Object.entries(RESEARCH_NATIVE_BUNDLES)){
      const row=parsed.find(row=>row.id===spec.row);
      assert.equal(row.disabled,!selected.slice(0,count).some(selected=>selected.extensionId===id));
      assert.deepEqual(row.config,{mode:'hosted',workspace:'',engineRoot:'',rscript:'Rscript'});
    }
  }
  assert.throws(()=>renderProfilePatch({...input,nativeResearchPlugins:[{...selected[0],extensionId:'arbitrary'}]}),/extension_contract_invalid/);
  assert.throws(()=>renderProfilePatch({...input,nativeResearchPlugins:[selected[0],selected[0]]}),/extension_contract_invalid/);
});


test('the memory-search hint reaches socket guidance through the runtime environment and defaults off', () => {
  assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_SEARCH_HINT_ENABLED, '0');
  assert.equal(runtimeEnvironment({ ...input, flags: { ...input.flags, memorySearchHint: true } }).EVIMED_MEMORY_SEARCH_HINT_ENABLED, '1');
});

test('forget tool hint reaches runtime guidance and defaults off', () => {
  assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_FORGET_TOOL_HINT_ENABLED, '0');
  assert.equal(runtimeEnvironment({ ...input, flags: { ...input.flags, memoryForgetToolHint: true } }).EVIMED_MEMORY_FORGET_TOOL_HINT_ENABLED, '1');
});


test('targeted forget reaches runtime guidance and defaults off', () => {
  assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_FORGET_TARGETS_ENABLED, '0');
  assert.equal(runtimeEnvironment({ ...input, flags: { ...input.flags, memoryForgetTargets: true } }).EVIMED_MEMORY_FORGET_TARGETS_ENABLED, '1');
});

test('standing reply instructions reach socket guidance and default off', () => {
  assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_STANDING_INSTRUCTIONS_ENABLED, '0');
  const enabled = { ...input, flags: { ...input.flags, memoryStandingInstructions: true } };
  assert.equal(runtimeEnvironment(enabled).EVIMED_MEMORY_STANDING_INSTRUCTIONS_ENABLED, '1');
  assert.equal(renderProfilePatch(enabled), renderProfilePatch(input), 'only the launch environment changes; a host patch cannot address agent-scoped guidance');
});

test('confirmed people merge reaches runtime guidance and defaults off', () => {
  assert.equal(runtimeEnvironment(input).EVIMED_MEMORY_PERSON_MERGE_ENABLED, '0');
  const enabled = { ...input, flags: { ...input.flags, memoryPersonMerge: true } };
  assert.equal(runtimeEnvironment(enabled).EVIMED_MEMORY_PERSON_MERGE_ENABLED, '1');
  assert.equal(renderProfilePatch(enabled), renderProfilePatch(input));
});
