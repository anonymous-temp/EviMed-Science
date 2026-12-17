// The two scripts that cut and switch a release on the serving host. They ran
// out of /tmp until 2026-09-17, unversioned, and the switch recreated four
// containers from the release directory: every other container kept naming, by
// absolute path, a release that a later cleanup removed. These hold the three
// properties that incident turned on. They read the scripts as text because
// what they do needs a docker host to run; `bash -n` is what proves they parse.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const opsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/ops");
const repoRoot = path.resolve(opsDir, "../..");
const scripts = ["host-delta-release.sh", "host-release-switch.sh", "host-engine-delta.sh"];

/** The script without its comments, so a sentence ABOUT `rm -rf` is not read as one. */
async function code(name) {
  const text = await readFile(path.join(opsDir, name), "utf8");
  return text.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
}

test("every host release script parses", async () => {
  for (const name of scripts) await run("bash", ["-n", path.join(opsDir, name)]);
});

test("gateway-enabled releases apply keyless mounts after the private override", async () => {
  const text = await code("host-release-switch.sh");
  const override = text.indexOf('COMPOSE+=(-f "$OVERRIDE")');
  const keyless = text.indexOf('COMPOSE+=(-f docker-compose.engine-keyless.yml)');
  assert.ok(override > 0 && keyless > override);
  assert.match(text.slice(override, keyless), /OPEN_SCIENCE_ENGINE_MODEL_GATEWAY_ENABLED/);
});

test("the switch moves `current` first and runs compose through it", async () => {
  const text = await code("host-release-switch.sh");
  const moved = text.indexOf('require("node:fs").renameSync(process.argv[1], process.argv[2])');
  const entered = text.indexOf('cd "${ROOT}/current/OpenScience/deploy/web"');
  const composed = text.indexOf('"${COMPOSE[@]}" config --hash');
  assert.ok(moved > 0 && entered > moved && composed > entered, "current is moved, then entered, then compose runs");
  assert.doesNotMatch(text, /cd "\$\{?REL\}?/, "compose must never run from the release directory");
});

test("the switch refuses a release whose production state (the engine's rendered configuration) does not follow it, before current moves", async () => {
  const text = await code("host-release-switch.sh");
  const checked = text.indexOf('configure-production-state.mjs" --check');
  const moved = text.indexOf('require("node:fs").renameSync(process.argv[1], process.argv[2])');
  assert.ok(checked > 0 && moved > checked, "the check runs while the old release is still in front");
  assert.match(text.slice(checked, checked + 600), /exit 1/);
});

test("old releases leave through release-retention, which refuses what a container still names", async () => {
  const text = await code("host-release-switch.sh");
  assert.match(text, /release-retention\.mjs prune "\$\{ROOT\}\/releases" --keep 2 --images --apply/);
  assert.doesNotMatch(text, /rm -rf[^\n]*releases/, "a release directory is never removed by hand");
  // And only after the switch has proved itself.
  assert.ok(text.indexOf("bind source(s) do not exist") < text.indexOf("release-retention.mjs"));
  assert.ok(text.indexOf("readiness is not ok") < text.indexOf("release-retention.mjs"));
});

test("the delta build applies the deletions an overlay cannot", async () => {
  const text = await code("host-delta-release.sh");
  assert.match(text, /\[ -f "\$BUILD\/src\/DELETED" \]/);
  assert.match(text, /apply-release-deletions\.sh" "\$DST" "\$BUILD\/src\/DELETED"/);
  // The guard that refuses an absolute or traversing path lives in the script it calls, and is tested there.
  const applier = await code("apply-release-deletions.sh");
  assert.match(applier, /absolute path[^\n]*refusing/);
  assert.match(applier, /leaves or doubles back in the tree; refusing/);
});

test("a release whose kernel profile changed builds the runtime in full, through the host's mirrors", async () => {
  const text = await code("host-delta-release.sh");
  const full = text.slice(text.indexOf('if [ "${EVIMED_RUNTIME_BUILD:-delta}" = "full" ]'), text.indexOf("Dockerfile.delta \\"));
  assert.match(full, /-f deploy\/runtime-dsh\/Dockerfile \\/, "the full build uses the full Dockerfile");
  for (const arg of ["APT_MIRROR", "DEBIAN_SECURITY_MIRROR", "NODE_DIST_BASE", "NPM_REGISTRY", "GITHUB_DOWNLOAD_PREFIX", "PIP_INDEX_URL", "RELEASE_ID", "SOURCE_REVISION", "BUILD_CREATED"]) {
    assert.match(full, new RegExp(`--build-arg ${arg}=`), `the full build passes ${arg}`);
  }
});

test("a release that moves the kernel pin carries it from its own source, and only as a full build", async () => {
  // 2026-09-28, the 0.1.7-rc.2 move: the runtime tag's pin prefix was read off
  // the live image, and the copied .env kept OPEN_SCIENCE_DSH_VERSION at the old
  // pin -- which the control plane prefers over the release manifest, so
  // readiness would have refused the release it had just built.
  const text = await code("host-delta-release.sh");
  assert.match(text, /NEW_DSH=\$\(sed -n 's\/\^ARG DSH_VERSION=\/\/p' "\$SRC_DOCKERFILE"\)/);
  assert.match(text, /s\|\^OPEN_SCIENCE_DSH_VERSION=\.\*\|OPEN_SCIENCE_DSH_VERSION=\$\{NEW_DSH\}\|/);
  assert.match(text, /s\|\^OPEN_SCIENCE_DSH_CORDIS_VERSION=\.\*\|OPEN_SCIENCE_DSH_CORDIS_VERSION=\$\{NEW_CORDIS\}\|/);
  const move = text.slice(text.indexOf('if [ "$NEW_TAG_PREFIX" != "$RUNTIME_TAG_PREFIX" ]'), text.indexOf("cp -a \"$ENVF\""));
  assert.match(move, /EVIMED_RUNTIME_BUILD:-delta\}" = "full" \] \|\| \{ echo "[^"]*refusing"; exit 1; \}/, "a delta across a pin move is refused");
  assert.match(move, /RUNTIME_TAG_PREFIX="\$NEW_TAG_PREFIX"/);
  // Read before the .env is rewritten, which is where the prefix is used.
  assert.ok(text.indexOf("NEW_TAG_PREFIX=") < text.indexOf('sed -i \\'));
  // The ARG names it reads are the ones the Dockerfile declares.
  const dockerfile = await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile"), "utf8");
  for (const name of ["DSH_VERSION", "DSH_CORDIS_VERSION", "UV_VERSION"]) assert.match(dockerfile, new RegExp(`^ARG ${name}=\\S+$`, "m"));
});

test("an engine delta re-pins the adapter manifest for the package it ships", async () => {
  // 2026-09-27: the MR engine compares the adapter package with the manifest
  // the full build pinned at /adapter/adapter-evidence.json before it admits a
  // job. A delta that copied a changed package over the base image's manifest
  // left every MR start refused with audit_adapter_manifest_changed.
  const text = await code("host-engine-delta.sh");
  const packageCopy = text.indexOf("COPY OpenScience/deploy/specialist-adapter/evimed_specialist_adapter /adapter/evimed_specialist_adapter");
  const inputsCopy = text.indexOf("COPY OpenScience/deploy/specialist-adapter/Dockerfile OpenScience/deploy/specialist-adapter/Dockerfile.evidence OpenScience/deploy/specialist-adapter/requirements.txt /adapter/");
  const repin = text.indexOf("RUN rm -f /adapter/adapter-evidence.json && python -m evimed_specialist_adapter.audit_receipt --write-adapter-manifest /adapter/adapter-evidence.json");
  assert.ok(packageCopy > 0, "the delta copies the adapter package");
  assert.ok(inputsCopy > packageCopy, "the deployment inputs the manifest names are copied with it");
  assert.ok(repin > inputsCopy, "the manifest is written after both, from what the image now holds");
  // The same command the full build pins it with.
  const full = await readFile(path.join(repoRoot, "deploy/specialist-adapter/Dockerfile"), "utf8");
  assert.match(full, /^RUN python -m evimed_specialist_adapter\.audit_receipt --write-adapter-manifest \/adapter\/adapter-evidence\.json$/m);
});

test("the delta build replaces every skill tree the preset mounts from the source it is built from", async () => {
  // 2026-09-26 (platform audit I2-4): Dockerfile.delta copied the curated
  // skills and the GEO pack but not core, community or office, so the preset
  // re-copied the base image's trees and a changed mplstyle in core never
  // reached production while the release manifest recorded it.
  const install = await readFile(path.join(repoRoot, "deploy/runtime-dsh/install-runtime.sh"), "utf8");
  const delta = await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile.delta"), "utf8");
  const presetRoots = [...install.matchAll(/^\s*cp -a \S+ \/opt\/evimed\/socket\/presets\/evimed-universal\/skills\/([a-z-]+)$/gm)].map((match) => match[1]);
  assert.ok(presetRoots.length >= 6, `read the preset's skill roots from install-runtime.sh (${presetRoots.join(", ")})`);
  for (const tree of presetRoots) {
    // `evimed` is the tree the image takes one agent package out of; the delta
    // copies that package file by file (open-domain-answer).
    const source = tree === "evimed" ? "runtime/skills/evimed/open-domain-answer" : `runtime/skills/${tree}`;
    assert.match(delta, new RegExp(`^COPY ${source} \\S+$`, "m"), `Dockerfile.delta does not copy ${source}`);
  }
});

test("a delta may move the community skills but not a bundle pin the profile seed was installed at", async () => {
  const delta = await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile.delta"), "utf8");
  const script = delta.match(/node -e '([^']+)' \\\n\s+\/opt\/evimed\/skills\/community\/plugin-support\.json/)?.[1];
  assert.ok(script, "the pin guard is in Dockerfile.delta");
  const dir = await mkdtemp(path.join(tmpdir(), "delta-pins-"));
  try {
    const record = JSON.parse(await readFile(path.join(repoRoot, "runtime/skills/community/plugin-support.json"), "utf8"));
    const write = async (name, value) => { const file = path.join(dir, name); await writeFile(file, JSON.stringify(value)); return file; };
    const base = await write("base.json", record);
    const guard = async (file) => run(process.execPath, ["-e", script, base, file]);
    // Prose and the native-plugin list move freely.
    await guard(await write("prose.json", { ...record, nativePlugins: [...record.nativePlugins, "evimed-example"],
      communityToolBundles: record.communityToolBundles.map((bundle) => ({ ...bundle, testedOn: "2099-01-01" })) }));
    // A version the seed was installed at does not, nor the kernel.
    const moved = structuredClone(record);
    moved.communityClientBundles[0].version = "9.9.9";
    await assert.rejects(guard(await write("moved.json", moved)), /moved the kernel or a bundle pin/);
    await assert.rejects(guard(await write("kernel.json", { ...record, kernel: "@deepseek-ai/dsh@9.9.9" })), /moved the kernel or a bundle pin/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a delta may move the curated inventory but not stop declaring a library the base lacks", async () => {
  // The inventory's methodDependencies lists the Python packages a skill's method needs that the image does not carry, and
  // the skill's availability label is read from it. Taking a package off the list says the image has it; a base built before
  // the python-methods phase (2026-10-12) does not, and a delta would otherwise ship that claim over it.
  const delta = await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile.delta"), "utf8");
  const script = delta.match(/node -e '([^']+)' "\$\{live\}\/inventory\.json" "\$\{source\}\/inventory\.json"/)?.[1];
  assert.ok(script, "the inventory guard is in Dockerfile.delta");
  assert.match(delta, /for name in \$\{settled\}; do python3 -c 'import importlib\.metadata, sys; importlib\.metadata\.version\(sys\.argv\[1\]\)' "\$\{name\}" \|\| \{ .*build the full Dockerfile.*exit 1; \}; done/);
  const dir = await mkdtemp(path.join(tmpdir(), "delta-inventory-"));
  try {
    /** @param {string} name @param {Record<string, unknown>} methodDependencies */
    const inventory = async (name, methodDependencies) => {
      const file = path.join(dir, name);
      await writeFile(file, JSON.stringify({ policy: { delivery: { methodDependencies } } }));
      return file;
    };
    const entry = (kind, name) => ({ kind, name, mention: name, evidence: "SKILL.md: a quotation long enough" });
    const base = await inventory("base.json", { $comment: "x", cheminformatics: [entry("python-package", "rdkit")], "pathway-enrichment": [entry("python-package", "gseapy")], "x-ray": [entry("system-tool", "samtools")] });
    const settled = async (/** @type {string} */ next) => (await run(process.execPath, ["-e", script, base, next])).stdout.trim();
    assert.equal(await settled(base), "", "nothing taken off the list, nothing to check");
    assert.equal(await settled(await inventory("one.json", { $comment: "y", "pathway-enrichment": [entry("python-package", "gseapy")], "x-ray": [entry("system-tool", "samtools")] })), "rdkit");
    assert.equal(await settled(await inventory("none.json", { $comment: "y" })), "rdkit gseapy", "a system tool is not a Python package and is not checked");
    assert.equal(await settled(await inventory("empty.json", {})), "rdkit gseapy");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("MR full and delta images install the same pinned PLINK executable", async () => {
  const full = await readFile(path.join(repoRoot, "deploy/specialist-adapter/Dockerfile"), "utf8");
  const pin = full.match(/^ARG MR_PLINK_VERSION=(\S+)$/m)?.[1];
  assert.ok(pin, "the image declares one exact Debian PLINK package version");
  assert.match(full, /"plink1\.9=\$\{MR_PLINK_VERSION\}"/);
  assert.match(full, /plink1\.9 --version/);
  const delta = await code("host-engine-delta.sh");
  assert.match(delta, /if \[ "\$service" = "evimed-mr-agent" \]/);
  assert.match(delta, /sed -n 's\/\^ARG MR_PLINK_VERSION=\/\/p'/);
  assert.match(delta, /apt-get install -y --no-install-recommends plink1\.9=%s/);
  assert.match(delta, /plink1\.9 --version/);
});

test("a release's configured profiles are honored while an explicit operator override wins", async () => {
  // the raw file: the block is delimited by comments, which `code()` strips
  const source = await readFile(path.join(opsDir, "host-release-switch.sh"), "utf8");
  const start = source.indexOf("# --- compose profiles ---");
  const block = source.slice(start, source.indexOf("# --- end compose profiles ---"));
  assert.ok(start > 0 && block.includes("export COMPOSE_PROFILES"));
  const directory = await mkdtemp(path.join(tmpdir(), "release-profiles-"));
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.join(directory, "OpenScience/deploy/web"), { recursive: true });
  const envFile = path.join(directory, "OpenScience/deploy/web/.env");
  try {
    await writeFile(envFile, "COMPOSE_PROFILES=backup,monitoring,receipt,tooluniverse\n");
    const probe = async (profiles = "") => (await run("bash", ["-c", `${block}\nprintf '%s' "$COMPOSE_PROFILES"`],
      { env: { ...process.env, REL: directory, COMPOSE_PROFILES: profiles } })).stdout;
    assert.equal(await probe(), "backup,monitoring,receipt,tooluniverse");
    assert.equal(await probe("tooluniverse"), "tooluniverse");
    await writeFile(envFile, "UNRELATED_SETTING=1\n");
    assert.equal(await probe(), "backup,monitoring,receipt");

    // The virtual-research engine is composed whenever the module is on: it joins the default list and the one `.env` names, once, and
    // the module off (the default) starts no R image. A list the operator exports in the shell is used as it stands.
    await writeFile(envFile, "OPEN_SCIENCE_VCR_ENABLED=true\n");
    assert.equal(await probe(), "backup,monitoring,receipt,vcr");
    await writeFile(envFile, "OPEN_SCIENCE_VCR_ENABLED=true\nCOMPOSE_PROFILES=backup,tooluniverse\n");
    assert.equal(await probe(), "backup,tooluniverse,vcr");
    await writeFile(envFile, "OPEN_SCIENCE_VCR_ENABLED=true\nCOMPOSE_PROFILES=backup,vcr,tooluniverse\n");
    assert.equal(await probe(), "backup,vcr,tooluniverse", "already there: not added twice");
    assert.equal(await probe("tooluniverse"), "tooluniverse", "the operator's own list wins");
    for (const off of ["false", "0", "", "no"]) {
      await writeFile(envFile, `OPEN_SCIENCE_VCR_ENABLED=${off}\n`);
      assert.equal(await probe(), "backup,monitoring,receipt", `module off (${off || "unset"}): no engine`);
    }
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});


test("configured replay delta uses repository context and release labels without credentials in build arguments", async () => {
  const text = await code("host-delta-release.sh");
  const start = text.indexOf('if [ "$RESULT_REPLAY" = enabled ]; then');
  const replay = text.slice(start, text.indexOf('if [ "${EVIMED_RUNTIME_BUILD', start));
  assert.match(replay, /-f deploy\/specialist-adapter\/Dockerfile.result-replay/);
  assert.match(replay, /-t "evimed-result-replay:\$\{NEW\}" \.\./);
  for (const arg of ["RELEASE_ID", "SOURCE_REVISION", "BUILD_CREATED"]) assert.match(replay, new RegExp(`--build-arg ${arg}=`));
  assert.match(replay, /OPEN_SCIENCE_RESULT_REPLAY_IMAGE_ID=.*d'/);
  assert.doesNotMatch(replay, /--build-arg[^\n]*(?:SECRET|TOKEN|KEY)/);
  const file = await readFile(path.join(repoRoot, "deploy/specialist-adapter/Dockerfile.result-replay"), "utf8");
  for (const label of ["version", "revision", "created"]) assert.match(file, new RegExp(`org.opencontainers.image.${label}=`));
});

test("host dependency preparation precedes release CLI module imports and moving current", async () => {
  const source = await code('host-release-switch.sh');
  const prepared = source.indexOf('prepare-host-ops-dependencies.mjs');
  const imported = source.indexOf('result-replay-deployment.mjs');
  const moved = source.indexOf('require("node:fs").renameSync(process.argv[1], process.argv[2])');
  assert.ok(prepared > 0 && prepared < imported && prepared < moved);
  assert.match(source, /prepare-host-ops-dependencies\.mjs" --source-root "\$\{REL\}\/OpenScience"/);
});

test("a delta whose office scripts changed replaces the tree and runs the full build's office smoke on it, never the base's copy", async () => {
  // 2026-10-25: the GEO v3 exports changed office/shared/render_document.py; the delta stopped and asked for a full build the host
  // had no room for. It now does what the full build does for that tree, with the source's own install-runtime.sh.
  const delta = await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile.delta"), "utf8");
  const install = await readFile(path.join(repoRoot, "deploy/runtime-dsh/install-runtime.sh"), "utf8");
  assert.match(delta, /^COPY deploy\/runtime-dsh\/install-runtime\.sh \/tmp\/evimed-install-runtime\.sh$/m);
  assert.match(delta, /bash \/tmp\/evimed-install-runtime\.sh office-smoke/);
  assert.match(delta, /cp -a --no-preserve=links "\$\{source\}" "\$\{live\}"/, "the replaced tree holds single-link files");
  assert.match(install, /install -m 0644 \/usr\/local\/share\/evimed\/skills\/office\/shared\/render_document\.py \/opt\/evimed\/export\/render_document\.py/,
    "the office smoke installs the export renderer where the document renderer runs it");
});

test("a delta whose curated scripts or assets changed replaces the tree and runs the full build's curated and office smokes on it", async () => {
  // 2026-10-25: the skills and plugin centre adopted three pinned upstream methods with scripts, references and assets under
  // curated-scientific; the delta stopped and asked for a full build. It now replaces the tree and smokes it as the full build does.
  const delta = await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile.delta"), "utf8");
  const curated = delta.slice(delta.indexOf("COPY runtime/skills/curated-scientific /tmp/evimed-curated-source"), delta.indexOf("COPY runtime/skills/office /tmp/evimed-office-source"));
  assert.ok(curated.length > 0);
  assert.match(curated, /^COPY deploy\/runtime-dsh\/install-runtime\.sh \/tmp\/evimed-install-runtime\.sh$/m, "the source's own phases run, never the base's");
  assert.match(curated, /cp -a --no-preserve=links "\$\{source\}" "\$\{live\}"/);
  assert.match(curated, /bash \/tmp\/evimed-install-runtime\.sh curated-smoke/);
  assert.doesNotMatch(curated, /changed beyond their prose; build the full Dockerfile/);
  assert.match(curated, /build the full Dockerfile/, "a package the base lacks still stops the delta");
  assert.match(delta, /if \[ -e \/tmp\/evimed-curated-moved \]; then bash \/tmp\/evimed-install-runtime\.sh office-smoke/,
    "the curated skills with entrypoints of their own are smoked by the office phase");
  assert.equal((delta.match(/^COPY deploy\/runtime-dsh\/install-runtime\.sh /gm) ?? []).length, 1);
});
