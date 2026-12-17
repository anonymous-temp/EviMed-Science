// The context engine is a third-party server. Until v0.5.0 it held only derived
// copies of user memories; it now also extracts native memory, holds pushed
// documents and compiles them. What it may reach, and what may reach it, is the
// whole of its security story — it has no authentication of its own beyond a
// key this control plane holds, so the boundary is the network and the compose
// file.
//
// It moved out of an overlay and into the base stack on 2026-09-11, because
// both recall paths now rank through it: a deployment that forgot the overlay
// would have degraded to term matching and said nothing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdir, readFile, writeFile, mkdtemp, realpath, mkdir, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import YAML from "yaml";

import { MODEL_GATEWAY_PATH } from "../src/modelGateway.mjs";
import {
  OPENVIKING_MEMORY_TEMPLATES_DIR, OPENVIKING_MEMORY_TYPES, OPENVIKING_SKILL_NAMES, openVikingKnowledgeModelKey,
} from "../src/openVikingLayout.mjs";
import { OPENVIKING_MODEL_GATEWAY_URL, expectedOpenVikingConfiguration } from "../../../scripts/ops/openviking-configuration.mjs";
import { renderMemoryTemplates } from "../../../deploy/web/openviking/memory-templates-src/build.mjs";
import { readMountedCompileConfigurationDigest } from "../src/openVikingCompileExecution.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const baseFile = path.join(root, "deploy/web/docker-compose.yml");

const base = YAML.parse(await readFile(baseFile, "utf8"));
const versions = JSON.parse(await readFile(path.join(root, "deps-version.json"), "utf8"));
/** What `configure:production-state` renders, with stand-ins where the three credentials go. */
const rendered = expectedOpenVikingConfiguration({
  rootApiKey: "root-key-stand-in", embeddingApiKey: "embedding-key-stand-in", modelKey: "model-key-stand-in-0123456789", pin: versions.openviking,
});

// Compose accepts `networks:` as a list or as a mapping, and a membership walk
// that understands only one of them reports an empty result for the other —
// which reads exactly like "nobody else joined".
function networksOf(definition) {
  const networks = definition?.networks;
  if (Array.isArray(networks)) return networks.map((entry) => String(entry));
  if (networks && typeof networks === "object") return Object.keys(networks);
  return [];
}

/** The uid a service runs as. No `user:` means root, which is uid 0. */
function uidOf(service) {
  return Number.parseInt(String(service?.user ?? "0").split(":")[0], 10);
}

/** `volume:/target[:mode]` → the target path this service mounts it at. */
function mountTarget(service, volume) {
  const entry = (service?.volumes ?? [])
    .map((item) => String(item))
    .find((item) => item.startsWith(`${volume}:`));
  return entry ? entry.split(":")[1] : null;
}

test("the index is reachable from the control plane and from nowhere else", () => {
  const service = base.services["evimed-openviking"];
  assert.ok(networksOf(service).includes("memory-recall-internal"));
  assert.equal(base.networks["memory-recall-internal"].internal, true);
  // A published port would put a store of derived user memories on the host's
  // interfaces, behind nothing but a key that lives in the same stack.
  assert.ok(!("ports" in service), "the index must not publish a port");
  assert.ok(
    networksOf(base.services["open-science-web"]).includes("memory-recall-internal"),
    "the control plane is not on the index's network, so recall could never reach it",
  );
  // The runtime container's network is not the index's. A run must reach
  // memories through the capsule tools on the control plane, never directly.
  assert.ok(!networksOf(service).includes("runtime-internal"));
  // Nor the default network: everything on that one would reach the index.
  assert.ok(!networksOf(service).includes("default"));
});

test("the index has egress, on a network nothing else joins", () => {
  // It had none while the embedder was a container beside it. Embeddings are
  // computed by DashScope now, so the one thing it must reach is the public
  // internet — and the network that lets it is dedicated, because a second
  // member would inherit the index along with the egress.
  const service = base.services["evimed-openviking"];
  assert.ok(service.networks.includes("memory-index-egress"));
  assert.ok(Object.hasOwn(base.networks, "memory-index-egress"));
  assert.notEqual(base.networks["memory-index-egress"]?.internal, true, "an internal network cannot reach the embedding API");
  const members = Object.entries(base.services)
    .filter(([, definition]) => networksOf(definition).includes("memory-index-egress"))
    .map(([name]) => name);
  assert.deepEqual(members, ["evimed-openviking"]);
  // The walk itself: a filter that matched nothing would pass every assertion
  // above, so it has to be shown reading the form the file is written in.
  assert.ok(networksOf(base.services["evimed-openviking"]).length >= 2, "the network walk read nothing");
});

test("the image is the pinned one, by tag and by digest", () => {
  const expected = `${versions.openviking.image}:${versions.openviking.imageTag}@${versions.openviking.imageDigest}`;
  for (const name of ["evimed-openviking", "evimed-openviking-init"]) {
    assert.equal(
      base.services[name].image,
      `\${OPEN_SCIENCE_OPENVIKING_IMAGE:-${expected}}`,
      `${name} does not default to the pinned image`,
    );
  }
  assert.equal(versions.openviking.imageTag, `v${versions.openviking.version}`);
  assert.match(versions.openviking.imageDigest, /^sha256:[a-f0-9]{64}$/);
});

test("the bot is on as Compile's runtime, and nothing it can do reaches beyond the task it was given", () => {
  // It was off until v0.5.0 — "a second agent runtime with shell and web tools". It is the runtime of the official
  // Compile skills now, and what made it acceptable is asserted here rather than remembered: command execution in a
  // compile is off, its ten-minute heartbeat is off, the server reaches it through its own local endpoint (no
  // `compile_api` section: since v0.5.1 the server forwards the caller's identity itself, which the identity shim of the
  // v0.5.0 pin did), and the container still publishes nothing and joins no new network.
  const service = base.services["evimed-openviking"];
  assert.equal(service.environment.OPENVIKING_WITH_BOT, "1");
  assert.equal(rendered.bot.sandbox.backends.direct.allow_compile_exec, false);
  assert.equal(rendered.bot.heartbeat.enabled, false);
  assert.ok(!("compile_api" in rendered), "a `compile_api` section is the wiring of the identity shim, which is gone");
  assert.ok(!("entrypoint" in service), "the image's own entrypoint is PID 1: nothing wraps it any more");
  assert.ok(!("SHIM_ACCOUNT" in service.environment));
  assert.ok(!("ports" in service));
  assert.deepEqual(networksOf(service).sort(), ["memory-index-egress", "memory-recall-internal"], "the engine joined a network it did not have");
  // The account the control plane asserts on every request is the one the engine is told it is serving.
  assert.match(base.services["open-science-web"].environment.OPEN_SCIENCE_OPENVIKING_ACCOUNT, /^\$\{OPEN_SCIENCE_OPENVIKING_ACCOUNT:-evimed\}$/);
});

test("the memory templates are a release directory mounted read-only where the layout says", async () => {
  // Four places name these paths and cannot import each other: this file, the rendered ov.conf, the control plane's
  // self-check and the modules built on the engine. A template directory mounted where the server does not look is
  // silent — it falls back to its built-in types — so the paths are held to the one definition.
  const service = base.services["evimed-openviking"];
  const mounts = new Map(service.volumes.map((entry) => String(entry).replace("${OPEN_SCIENCE_MEMORY_TEMPLATES_DIR:-memory-templates}", "memory-templates").split(":")).filter((parts) => parts[0].startsWith("./")).map((parts) => [parts[1], parts]));
  assert.deepEqual([...mounts.keys()].sort(), [OPENVIKING_MEMORY_TEMPLATES_DIR, `${OPENVIKING_MEMORY_TEMPLATES_DIR}-safety`], "a release file other than the templates is mounted into the engine");
  for (const [target, [source, , mode]] of mounts) {
    assert.equal(mode, "ro", `${target} is mounted writable`);
    assert.ok(source.startsWith("./openviking/"), `${target} is not bound from the release directory`);
  }
  assert.equal(rendered.memory.custom_templates_dir, OPENVIKING_MEMORY_TEMPLATES_DIR);
  const release = await readdir(path.join(root, "deploy/web/openviking"));
  assert.ok(!release.includes("identity_shim.py") && !release.includes("entrypoint.sh"), "the identity shim and its wrapper are deleted, not left beside the release");
});

test("the memory templates are the registered types, rendered from their one source, and the allowlist names exactly them", async () => {
  const directory = path.join(root, "deploy/web/openviking/memory-templates");
  const files = (await readdir(directory)).sort();
  assert.deepEqual(files, OPENVIKING_MEMORY_TYPES.map((type) => `${type}.yaml`).sort());
  // The never-kept block has one source; a rendered file edited by hand would diverge from it on the next build.
  const fromSource = renderMemoryTemplates();
  assert.deepEqual(Object.keys(fromSource).sort(), files);
  for (const name of files) {
    const text = await readFile(path.join(directory, name), "utf8");
    assert.equal(text, fromSource[name], `${name} is not what memory-templates-src renders; run its build.mjs`);
    assert.equal(YAML.parse(text).memory_type, name.replace(/\.yaml$/, ""));
    assert.ok(!text.includes("__NEVER_KEEP__"));
    assert.ok(text.includes("Never keep passwords, API keys"), `${name} does not carry the never-kept rules`);
    // The examples and section labels are partly Chinese; without this block the model copied them into an English
    // user's memories (2 of 3 live runs). `{{ language }}` is the language the engine detected in the user's messages.
    assert.ok(!text.includes("__LANGUAGE__"));
    assert.ok(text.includes("Write every memory in {{ language }}, the language of the user's own messages"), `${name} does not carry the language rule`);
  }
  assert.deepEqual(rendered.server.user_config_defaults.memory_policy.memory_types, [...OPENVIKING_MEMORY_TYPES]);
  // `events` copies quoted messages verbatim into a memory file; it is off the list on purpose.
  assert.ok(!OPENVIKING_MEMORY_TYPES.includes("events"));
  assert.equal(rendered.memory.extraction_enabled, true);
  // A session created before a policy exists is never scanned, so the default policy is part of the configuration.
  assert.ok(rendered.server.user_config_defaults.auto_commit_policy.idle_timeout_seconds > 0);
  assert.equal(rendered.memory.session_auto_commit.enabled, true);
});

test("the engine's model path is the control plane's gateway, with a service bearer and no provider key", () => {
  // Its extraction, summaries and Compile reach a model through the web service on the internal network both are
  // already on. Nothing in ov.conf is a provider key except the embedder's, and the engine got no new way out.
  const web = base.services["open-science-web"];
  const address = new URL(OPENVIKING_MODEL_GATEWAY_URL);
  assert.equal(address.hostname, "open-science-web");
  assert.equal(address.port, String(web.environment.OPEN_SCIENCE_PORT));
  assert.equal(`${address.pathname}/chat/completions`, MODEL_GATEWAY_PATH, "the engine would post to a path the gateway does not serve");
  assert.ok(networksOf(web).includes("memory-recall-internal") && networksOf(base.services["evimed-openviking"]).includes("memory-recall-internal"));
  assert.equal(rendered.vlm.api_base, OPENVIKING_MODEL_GATEWAY_URL);
  assert.equal(rendered.bot.agents.api_base, OPENVIKING_MODEL_GATEWAY_URL);
  assert.equal(rendered.vlm.api_key, "model-key-stand-in-0123456789");
  // The Compile agent carries the derived bearer: the only thing in a request that can say what it is for.
  assert.equal(rendered.bot.agents.api_key, openVikingKnowledgeModelKey("model-key-stand-in-0123456789"));
  assert.notEqual(rendered.bot.agents.api_key, rendered.vlm.api_key);
  // Thinking off on both, and an output cap large enough for a compile round where the bot reads it.
  assert.deepEqual(rendered.vlm.extra_request_body, { thinking: { type: "disabled" } });
  assert.equal(rendered.bot.agents.thinking, false);
  assert.equal(rendered.bot.agents.max_tokens, 32_768);
  assert.ok(rendered.vlm.max_tokens <= 32_768);
  assert.ok(!JSON.stringify(rendered).includes("api.deepseek.com"), "the engine was pointed at the provider");
  // A general platform keeps a user's memories in the user's language: the override that forced Chinese is gone.
  assert.ok(!("output_language_override" in rendered));
  assert.equal(rendered.retrieval.enable_intent, false);
  assert.equal(rendered.allow_private_networks, false);
  // The control plane reads the same bearer from the secrets volume.
  assert.equal(web.environment.OPEN_SCIENCE_OPENVIKING_MODEL_KEY_FILE, "/run/openviking-secrets/model-key");
  assert.match(web.environment.OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY, /^\$\{OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY:-50\}$/);
});

test("the two official skills ship at the pinned upstream bytes", async () => {
  // The control plane installs a missing skill from these files and compares what the server stored with the second
  // digest; a shipped file that drifted from the pin would install instructions nobody reviewed.
  assert.deepEqual(Object.keys(versions.openviking.skills).sort(), [...OPENVIKING_SKILL_NAMES].sort());
  for (const name of OPENVIKING_SKILL_NAMES) {
    const bytes = await readFile(path.join(root, `apps/server/src/openVikingSkills/${name}.skill.md`));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), versions.openviking.skills[name].upstreamSha256, `${name} is not the file at the pinned tag`);
    assert.match(versions.openviking.skills[name].installedSha256, /^[0-9a-f]{64}$/);
    assert.notEqual(versions.openviking.skills[name].installedSha256, versions.openviking.skills[name].upstreamSha256,
      "the server rewrites what it stores; the installed digest is its own measurement");
  }
  assert.equal(versions.openviking.plugin.name, versions.openviking.npmPackage);
  assert.match(versions.openviking.plugin.sha256, /^[0-9a-f]{64}$/);
  assert.ok(versions.openviking.plugin.url.endsWith(`${versions.openviking.plugin.filename}`));
});

test("the configuration carrying the model credential is a mounted file, not an environment value", () => {
  const service = base.services["evimed-openviking"];
  assert.equal(service.environment.OPENVIKING_CONFIG_FILE, "/run/openviking-secrets/ov.conf");
  // The image accepts OPENVIKING_CONF_CONTENT, which would put the whole
  // configuration — credentials included — into `docker inspect` output.
  assert.ok(!("OPENVIKING_CONF_CONTENT" in service.environment));
  assert.ok(service.volumes.some((entry) => String(entry).includes("evimed-openviking-secrets:/run/openviking-secrets:ro")));
});

test("the server runs unprivileged, which takes a data directory made for it first", async () => {
  const service = base.services["evimed-openviking"];
  assert.equal(service.user, "10001:10001");
  assert.deepEqual(service.cap_drop, ["ALL"]);
  assert.ok(service.security_opt.includes("no-new-privileges:true"));
  // The server mkdirs `storage.workspace` as that uid while loading its
  // configuration, and an empty named volume is re-populated from the image on
  // every mount — which resets its root to root:root. Chowning the volume
  // itself does not stick; creating the directory inside it does.
  //
  // Which directory that is, is not a literal here: the renderer decides the
  // workspace, the server mounts the volume at one path and the init at
  // another, and the two only meet if the path is derived from all three. They
  // disagreed silently once — the server would have written into its container
  // layer while both tests stayed green.
  const workspace = rendered.storage.workspace;
  assert.ok(workspace, "the rendered configuration names no storage.workspace");
  const serverMount = mountTarget(service, "evimed-openviking-data");
  assert.equal(serverMount, "/app/.openviking", "the index does not mount the data volume it stores into");
  assert.ok(workspace.startsWith(`${serverMount}/`), `the workspace ${workspace} is not inside the mounted volume`);

  const init = base.services["evimed-openviking-init"];
  const initMount = mountTarget(init, "evimed-openviking-data");
  assert.ok(initMount, "the init does not mount the data volume it prepares");
  const prepared = `${initMount}${workspace.slice(serverMount.length)}`;
  const script = init.command.join("\n");
  assert.ok(script.includes(`'${prepared}'`), `the init prepares no ${prepared}, which is where the server will write`);
  // The directory *and* what is already inside it. An upgrade from a release
  // that ran this image as root arrives with a volume of root-owned index
  // files; giving away only the directory leaves every one of them unreadable
  // to the uid that has to read them, and the index then starts, stays healthy
  // and answers nothing.
  assert.match(script, /os\.walk\(data, topdown=False/);
  assert.match(script, /os\.lchown\(path, 10001, 10001\)/);
  // Children first and the directory last, because this process cannot list a
  // directory it has already given away and a failed listing comes back empty
  // rather than raised. The order is what makes an interrupted run restartable.
  assert.ok(script.indexOf("for path in below + [str(data)]") > script.indexOf("os.walk(data, topdown=False"),
    "the listing must be taken before anything is given away");
  assert.match(script, /raise SystemExit\('cannot read the memory index data directory/,
    "an unreadable listing while the directory is still root-owned must fail loudly");
  assert.deepEqual(init.cap_drop, ["ALL"]);
  assert.deepEqual(init.cap_add, ["CHOWN"], "root without CAP_CHOWN cannot give the directory away");
});

test("the one-shot never changes a mode it can no longer change", () => {
  // It holds CAP_CHOWN and not CAP_FOWNER, so `chmod` succeeds only while the
  // path is still its own: after the chown, and on every later run, the kernel
  // answers EPERM and the one-shot exits non-zero — which stops the index by
  // `service_completed_successfully` and, through it, the whole stack. This is
  // an ordering property, and ordering is what the previous version got wrong.
  const init = base.services["evimed-openviking-init"];
  const script = init.command.join("\n");
  assert.ok(!init.cap_add.includes("FOWNER"), "the assertions below are the alternative to holding FOWNER");
  const chmodTargets = [...script.matchAll(/os\.chmod\(([A-Za-z_]+),/g)].map((match) => match[1]);
  assert.deepEqual(chmodTargets, ["temporary", "digest_temporary"], "only freshly created secret/digest paths may be chmod'ed before ownership changes");
  assert.ok(
    script.indexOf("os.chmod(temporary, 0o600)") < script.indexOf("os.chown(temporary, owner, owner)"),
    "the copied secret is chmod'ed after it is given away, which needs CAP_FOWNER",
  );
  // The directory carries its mode from `mkdir`, which is the creating call and
  // therefore needs nothing.
  assert.match(script, /data\.mkdir\(parents=True, exist_ok=True, mode=0o700\)/);
  assert.ok(script.indexOf("os.chmod(digest_temporary, 0o600)") < script.indexOf("os.chown(digest_temporary, 0, 0)"));
});

test("ordinary init writes only a root-readable configuration digest for offline historical verification", async t => {
  const directory = await realpath(await mkdtemp(path.join(process.env.TMPDIR || "/tmp", "ovreceipt-")));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const input = path.join(directory, "input"), output = path.join(directory, "output");
  await mkdir(input);
  const bytes = Buffer.from(JSON.stringify(rendered));
  await writeFile(path.join(input, "ov.conf"), bytes);
  await writeFile(path.join(input, "api-key"), "test-key-stand-in");
  await writeFile(path.join(input, "model-key"), "test-model-key-stand-in");
  const script = base.services["evimed-openviking-init"].command.at(-1);
  const prefix = script.slice(0, script.indexOf("# `storage.workspace`"))
    .replaceAll("/input/", `${input}/`).replace("pathlib.Path('/output')", `pathlib.Path(${JSON.stringify(output)})`);
  // Execute the actual copy/digest code. Ownership syscalls are recorded rather
  // than changing this local machine's users; existing capability assertions
  // above hold the production UID/mode relationship.
  const program = `import os,json,pathlib\nowners=[]\nos.chown=lambda p,u,g: owners.append([pathlib.Path(p).name,u,g])\nexec(${JSON.stringify(prefix)})\nprint(json.dumps(owners))`;
  const initialize = (safety, directory = 'memory-templates') => spawnSync("python3", ["-B", "-c", program], {
    encoding: "utf8", timeout: 5000, env: { ...process.env, OPEN_SCIENCE_MEMORY_SAFETY_NOTES_ENABLED: String(safety),
      OPEN_SCIENCE_MEMORY_TEMPLATES_DIR: directory } });
  const run = initialize(false);
  assert.equal(run.status, 0, run.stderr);
  const owners = JSON.parse(run.stdout);
  assert.ok(owners.some(([name, uid, gid]) => name === "ov.conf.sha256.tmp" && uid === 0 && gid === 0));
  assert.ok(owners.some(([name, uid]) => name === "ov.conf.tmp" && uid === 10001));
  assert.deepEqual(await readFile(path.join(output, 'ov.conf')), bytes);
  const enabled = initialize(true);
  assert.equal(enabled.status, 0, enabled.stderr);
  const actual = JSON.parse(await readFile(path.join(output, 'ov.conf'), 'utf8'));
  assert.equal(actual.memory.custom_templates_dir, '/app/memory-templates-safety');
  assert.deepEqual(actual.server.user_config_defaults.memory_policy.memory_types, [...OPENVIKING_MEMORY_TYPES, 'safety_notes']);
  for (const directory of ['memory-templates-next', 'memory-templates-extraction-v2']) {
    const refused = initialize(true, directory);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /standalone variants/);
  }
  assert.equal(initialize(false).status, 0);
  const receipt = path.join(output, "ov.conf.sha256"), expected = createHash("sha256").update(bytes).digest("hex");
  assert.equal(await readFile(receipt, "utf8"), `${expected}\n`);
  assert.equal((await stat(receipt)).mode & 0o777, 0o600);
  assert.equal(await readMountedCompileConfigurationDigest(receipt), expected);
  const alias = path.join(output, "alias"); await symlink(receipt, alias);
  assert.equal(await readMountedCompileConfigurationDigest(alias), null);
  await writeFile(receipt, "x".repeat(1024));
  assert.equal(await readMountedCompileConfigurationDigest(receipt), null);
});

test("every protected file is owned by the uid of the container that reads it", () => {
  // Both readers drop every capability, so neither has DAC_OVERRIDE: for them
  // a 0600 file owned by somebody else is not a warning, it is EACCES. The
  // index reads its configuration as 10001, the control plane reads the API
  // key as root, and the one-shot that copies them must give each away
  // accordingly — the wrong owner leaves a server that can never start and a
  // recall that can never authenticate.
  const index = base.services["evimed-openviking"];
  const web = base.services["open-science-web"];
  const init = base.services["evimed-openviking-init"];
  const script = init.command.join("\n");
  const owners = new Map(
    [...script.matchAll(/\('\/input\/[\w.-]+', '([\w.-]+)', (\d+)\)/g)].map((match) => [match[1], Number(match[2])]),
  );
  assert.equal(owners.size, 3, "the init copies files without naming an owner for each");
  assert.deepEqual(web.cap_drop, ["ALL"], "root here is subject to the mode bits, which is why the owner matters");

  const configFile = path.posix.basename(index.environment.OPENVIKING_CONFIG_FILE);
  assert.equal(owners.get(configFile), uidOf(index), `${configFile} is unreadable to the uid the index runs as`);
  const keyFile = path.posix.basename(web.environment.OPEN_SCIENCE_OPENVIKING_API_KEY_FILE);
  assert.equal(owners.get(keyFile), uidOf(web), `${keyFile} is unreadable to the uid the control plane runs as`);
  // The model key: the control plane's copy. The engine reads its own inside ov.conf and must not be able to read
  // the root key or this file beside it.
  const modelKeyFile = path.posix.basename(web.environment.OPEN_SCIENCE_OPENVIKING_MODEL_KEY_FILE);
  assert.equal(owners.get(modelKeyFile), uidOf(web), `${modelKeyFile} is unreadable to the uid the control plane runs as`);
  assert.equal(path.posix.dirname(web.environment.OPEN_SCIENCE_OPENVIKING_MODEL_KEY_FILE), mountTarget(web, "evimed-openviking-secrets"));
  assert.notEqual(uidOf(index), uidOf(web), "one owner would do if the two ran as the same uid; they do not");
  const sources = Object.fromEntries(init.volumes.filter((entry) => entry?.type === "bind").map((entry) => [entry.target, entry.source]));
  assert.match(sources["/input/model-key"], /^\$\{OPEN_SCIENCE_OPENVIKING_MODEL_KEY_HOST_FILE:\?/);
});

test("the init refuses to finish when a release file the engine needs cannot be read by it", () => {
  // The engine runs as 10001 with no capability, and the templates fail quietly when unreadable: they become upstream's
  // memory types.
  const init = base.services["evimed-openviking-init"];
  const script = init.command.join("\n");
  assert.ok(init.volumes.some((entry) => String(entry) === "./openviking:/input/openviking:ro"), "the init does not see the release files it verifies");
  for (const type of OPENVIKING_MEMORY_TYPES) assert.ok(script.includes(`'${type}'`), `the init does not verify ${type}.yaml`);
  assert.match(script, /needed = \[templates\]/, "the init names a release file other than the template directory");
  assert.ok(!script.includes("identity_shim"), "the init still names the identity shim");
  assert.match(script, /mode & 0o004/);
  assert.match(script, /raise SystemExit\('the release is missing/);
  assert.match(script, /is not readable by the engine \(uid 10001\)/);
});

test("the secrets init copies with a private mode and refuses a configuration that would crash-loop", () => {
  const init = base.services["evimed-openviking-init"];
  assert.equal(init.network_mode, "none", "the secret copier has no reason to reach a network");
  assert.equal(init.restart, "no");
  const script = init.command.join("\n");
  assert.match(script, /os\.chmod\(temporary, 0o600\)/);
  assert.match(script, /os\.replace\(temporary, target\)/, "a partially written secret must never be readable under its final name");
  // A malformed ov.conf makes the server exit before it is healthy, and the
  // only symptom is a container that keeps restarting.
  assert.match(script, /json\.loads/);
});

test("the control plane starts after the index, and not only if the index is well", () => {
  const web = base.services["open-science-web"];
  // Ranking is the index's job and recall degrades without it, so an index
  // that is up but unwell must not keep the product down. `service_healthy`
  // here would also put a third party's API — the embedder the health probe
  // could reach for — between an operator and `docker compose up`.
  assert.equal(web.depends_on["evimed-openviking"].condition, "service_started");
  assert.equal(web.environment.OPEN_SCIENCE_OPENVIKING_API_KEY_FILE, "/run/openviking-secrets/api-key");
  // The reranker runs here rather than in the index: `/search/find` never
  // reranks, and `/search/search`, which does, returns nothing for this
  // layout because it navigates by directory abstracts no model generates.
  assert.equal(web.environment.OPEN_SCIENCE_DASHSCOPE_API_KEY_FILE, "/run/secrets/dashscope-api-key");
  assert.ok(
    web.volumes.some((entry) => String(entry?.target ?? entry) === "/run/secrets/dashscope-api-key"),
    "the key file is named but never mounted, so the reranker would read nothing",
  );
});

test("the engine's health says whether its three processes answer, not whether DashScope does", () => {
  // `/health` is served by the process itself and needs no credential; it is
  // also the endpoint the recorded contract fixtures came off. `/ready` adds an
  // embedding probe, so a rate-limited or unpaid account would show here as a
  // broken index — and anything that then waits on this condition would be
  // waiting on a third party.
  const probe = base.services["evimed-openviking"].healthcheck.test.join(" ");
  assert.ok(probe.includes("/health"), "the health probe does not name the endpoint it reads");
  assert.ok(!probe.includes("/ready"), "the health probe reaches the embedding API");
  // `openviking-entrypoint --healthcheck` is what this was: a flag no upstream
  // source we read defines, on a script whose other job is starting a server.
  assert.ok(!probe.includes("--healthcheck"), "the probe relies on an unverified entrypoint flag");
  // The server and the bot. `GET /compile/capabilities` says a compile can be created from configuration alone, so
  // the bot's own port is probed.
  assert.ok(probe.includes("http://127.0.0.1:1933/health"));
  assert.ok(probe.includes("http://127.0.0.1:18790/health"), "the bot is not probed");
  assert.ok(!probe.includes("18791"), "the identity shim's port is still probed");
});

test("the provider a deployment gets by default is the one it starts", () => {
  // Compose passes environment item by item, so this lever is in the base file
  // together with the service it selects. It defaulted to `builtin` while the
  // index was an overlay; the index ships now, and a default naming something
  // the stack does not run is how an operator ends up measuring nothing.
  const web = base.services["open-science-web"].environment;
  for (const key of [
    "OPEN_SCIENCE_MEMORY_INDEX_PROVIDER",
    "OPEN_SCIENCE_MEMORY_INDEX_STRICT",
    "OPEN_SCIENCE_OPENVIKING_URL",
    "OPEN_SCIENCE_OPENVIKING_ACCOUNT",
    "OPEN_SCIENCE_OPENVIKING_REQUEST_TIMEOUT_MS",
  ]) {
    assert.ok(key in web, `${key} is not passed by the base stack`);
  }
  assert.match(web.OPEN_SCIENCE_MEMORY_INDEX_PROVIDER, /:-openviking\}$/);
  assert.match(web.OPEN_SCIENCE_OPENVIKING_URL, /:-http:\/\/evimed-openviking:1933\}$/);
});

test("the index image is in the release manifest, so a release records what it shipped", async () => {
  const generator = await readFile(path.join(root, "scripts/ops/generate-release-manifest.mjs"), "utf8");
  assert.match(generator, /name: "openviking"/, "a release would not record which index image it ran");
  assert.match(generator, /OPEN_SCIENCE_OPENVIKING_IMAGE_ID/);
  // The overlay is gone; a generator still hashing it would fail on a missing
  // path, and one still naming it would record a file nobody composes.
  assert.ok(!generator.includes("docker-compose.openviking.yml"));
});

test("the embedding the index runs is pinned, because every stored vector came from it", () => {
  // The ov.conf is rendered from these pins by configure-production-state, so
  // this file is where an embedding change is made — and making it here is what
  // forces a `pnpm rebuild:memory-index --all`: every stored vector was
  // produced by the model and dimension recorded here, and a mixture of two is
  // an index that ranks by nothing.
  const pin = versions.openviking;
  // The host only. This provider appends `/compatible-mode/v1` itself, and a
  // base that already carries it would request a path that does not exist.
  assert.equal(pin.embedding.apiBase, "https://dashscope.aliyuncs.com");
  assert.ok(pin.embedding.model.length > 0);
  assert.equal(typeof pin.embedding.dimension, "number");
  // The reranker's endpoint is a complete URL: it is posted to verbatim.
  assert.ok(pin.rerank.apiBase.startsWith("https://dashscope.aliyuncs.com/"));
  assert.ok(pin.rerank.timeoutMs > 0);
});

for (const name of ['extraction-v2', 'next']) test(`${name} keeps all registered schemas and a read-only selectable mount`, () => {
  const defaults = renderMemoryTemplates();
  const variant = renderMemoryTemplates({ variant: name });
  for (const [name, text] of Object.entries(variant)) {
    const current = YAML.parse(defaults[name]);
    const parsed = YAML.parse(text);
    assert.equal(parsed.memory_type, current.memory_type);
    assert.equal(parsed.directory, current.directory);
    assert.equal(parsed.filename_template, current.filename_template);
    assert.deepEqual(parsed.fields.map(field => [field.name, field.type, field.merge_op]), current.fields.map(field => [field.name, field.type, field.merge_op]));
  }
  assert.ok(base.services['evimed-openviking'].volumes.includes('./openviking/${OPEN_SCIENCE_MEMORY_TEMPLATES_DIR:-memory-templates}:/app/memory-templates:ro'));
  assert.equal(base.services['evimed-openviking-init'].environment.OPEN_SCIENCE_MEMORY_TEMPLATES_DIR, '${OPEN_SCIENCE_MEMORY_TEMPLATES_DIR:-memory-templates}');
  assert.match(base.services['evimed-openviking-init'].command.join('\n'), /templates = release \/ template_directory/);
  assert.ok(base.services['evimed-openviking-init'].command.join('\n').includes(`'memory-templates-${name}'`));
  assert.equal(base.services['open-science-web'].environment.OPEN_SCIENCE_MEMORY_TEMPLATES_DIR, '${OPEN_SCIENCE_MEMORY_TEMPLATES_DIR:-memory-templates}');
});
