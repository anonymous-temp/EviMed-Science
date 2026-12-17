// host-release-switch.sh run end to end against a docker that is a script.
//
// hostReleaseScripts.test.mjs reads the release scripts as text; this runs
// the switch, because what it is for is an order of docker operations and a
// verdict on what docker reports back, and both are behaviour. The fake keeps
// a small state file — containers, their compose hashes, start times and bind
// mounts — answers the handful of commands the switch issues, and logs every
// call. A bind "through current" of a container that started before the move
// reads as link count 0 (the release it resolved was deleted, as on
// 2026-09-26) until the container is restarted.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { fixture as researchFixture } from "../../../scripts/ops/test/researchQualificationFixture.mjs";
import { register as registerResearchRelease } from "../../../scripts/ops/research-release.mjs";
import { releaseManifestFixture } from "./releaseFixture.mjs";
import { MaintenanceService } from "../src/maintenanceService.mjs";

// The switch's host-ops preparer refuses group-writable release source (a release tree is built 755/644, `tar.umask=0022` in
// make-delta-archive.sh), so the release this file writes must not take its modes from the caller's umask: under 0002 every
// switch here stopped at host_ops_dependency_invalid (2026-12-11), as scripts/ops/test/hostReleaseSwitchFixture.mjs already knew.
process.umask(0o022);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const NEW = "1cf308956b6e";
const PROJECT = "web";

// These are actual public API payloads, not the service's internal cached state.
async function maintenanceResponse(requestId, activeTasks = 0) {
  const lease = {
    request_id: requestId,
    requested_at: new Date(),
    expires_at: new Date(Date.now() + 3_600_000),
  };
  const database = {
    async query(sql) {
      if (sql.includes("FROM evimed_product.maintenance_lease")) return { rows: [lease] };
      if (sql.includes("FROM evimed_product.jobs")) return { rows: [{ running_jobs: 0, pending_prompts: 0, active_sessions: 0 }] };
      throw new Error(`Unexpected maintenance fixture query: ${sql}`);
    },
    async transaction(operation) { return operation(database); },
  };
  const service = new MaintenanceService(database, {
    migrate: async () => {},
    inspectActivity: async () => ({
      activeCommands: 0, activeTasks, backgroundOperations: 0, runningAgentRuns: 0,
      runtimes: { busy: 0, idle: 0, unknown: 0 },
    }),
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {},
  });
  return { data: { ...await service.status(), activity: await service.activity() } };
}

const FAKE_DOCKER = String.raw`#!/usr/bin/env node
const fs = require("fs");
const file = process.env.FAKE_DOCKER_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_DOCKER_LOG, args.join(" ") + "\n");
const save = () => {
  // A background inspect must see a whole snapshot while restart updates it.
  const next = file + "." + process.pid + ".next";
  fs.writeFileSync(next, JSON.stringify(state));
  fs.renameSync(next, file);
};
const now = () => new Date().toISOString();
const byService = (service) => Object.entries(state.containers).find(([, c]) => c.service === service);
const flag = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const out = (text) => process.stdout.write(text);
const [command] = args;
if (command === "image" && args[1] === "inspect") {
  const image = state.images[args.at(-1)];
  if (!image) { process.stderr.write("No such image"); process.exit(1); }
  out(JSON.stringify(image)); process.exit(0);
}
if (command === "compose") {
  if (args.includes("config") && state.planError) process.exit(1);
  if (args.includes("config")) { out(Object.entries(state.compose).map(([s, h]) => s + " " + h).join("\n") + "\n"); process.exit(0); }
  const up = args.indexOf("--no-deps");
  if (args.includes("up") && up >= 0) {
    for (const service of args.slice(up + 1)) {
      const [name, c] = byService(service);
      Object.assign(c, { hash: state.compose[service], startedAt: now(), stale: false });
      state.containers[name] = c;
    }
    save(); process.exit(0);
  }
  process.exit(0);
}
if (command === "ps") {
  const filters = args.flatMap((a, i) => (a === "--filter" ? [args[i + 1]] : []));
  const service = filters.map((f) => f.match(/^label=com\.docker\.compose\.service=(.+)$/)?.[1]).find(Boolean);
  const all = args.includes("-a");
  const names = Object.entries(state.containers)
    .filter(([, c]) => (all || c.running) && (!service || c.service === service))
    .map(([n]) => n);
  out(names.map((n) => n + "\n").join("")); process.exit(0);
}
if (command === "inspect") {
  const format = flag("-f"); const c = state.containers[args[args.length - 1]];
  if (!c) process.exit(1);
  if (format.includes("config-hash")) out(c.hash + "\n");
  else if (format.includes("project.working_dir")) out(c.workingDir + "\n");
  else if (format.includes(".State.StartedAt")) out(c.startedAt + "\n");
  else if (format.includes(".Destination")) out(c.binds.map((b) => b.destination + "\n").join(""));
  else if (format.includes(".Source")) out(c.binds.map((b) => b.source + "\n").join(""));
  process.exit(0);
}
if (command === "restart") {
  const c = state.containers[args[1]];
  c.startedAt = now();
  if (!state.restartDoesNotHelp) c.stale = false;
  save(); process.exit(0);
}
if (command === "exec" && args.includes("--check-research-services")) {
  if (Array.isArray(state.researchServices)) {
    out(JSON.stringify(state.researchServices) + "\n");
    process.exit(state.researchServices.every((s) => s.status === "ready") ? 0 : 1);
  }
  process.exit(state.researchServicesUnavailable ? 1 : 0);
}
if (command === "exec") {
  const [, name, ...rest] = args;
  if (rest[0] === "stat") {
    const c = state.containers[name];
    const bind = c.binds.find((b) => b.destination === rest[3]);
    out((c.stale && bind.source.startsWith(state.current + "/") ? "0" : "1") + "\n"); process.exit(0);
  }
  if (rest[0] === "printenv") { out(state.runtimeImage + "\n"); process.exit(0); }
  const script = rest.join(" ");
  if (script.includes("/api/ready")) { out((state.ready ?? "ok 27 - backup=ok") + "\n"); process.exit(0); }
  if (script.includes("/api/ops/maintenance?activity=1") && state.activity !== undefined) { out(state.activity + "\n"); process.exit(0); }
  if (script.includes("/api/ops/maintenance")) {
    // Execute the switch's actual Node validation, replacing only the HTTP boundary.
    // A canned "0 0 0" would never catch a public-status contract mismatch.
    const payload = script.includes("?activity=1") ? state.maintenanceStatus : (state.releaseMaintenanceStatus ?? state.maintenanceStatus);
    const bootstrap = "global.fetch = " + (async (_url, options = {}) => {
        const fs = require("node:fs");
        const state = JSON.parse(fs.readFileSync(process.env.FAKE_DOCKER_STATE, "utf8"));
        if (options.method !== "POST") return { ok: true, json: async () => JSON.parse(process.env.FAKE_MAINTENANCE_RESPONSE) };
        const body = JSON.parse(options.body);
        if (state.maintenanceReleaseFails || body.requestId !== JSON.parse(process.env.FAKE_MAINTENANCE_RESPONSE).data.lease?.requestId)
          return { ok: false, json: async () => ({}) };
        state.releasedMaintenance = body.requestId;
        fs.writeFileSync(process.env.FAKE_DOCKER_STATE, JSON.stringify(state));
        return { ok: true, json: async () => ({ data: { state: "open", lease: null } }) };
      }).toString() + ";";
    const result = require("node:child_process").spawnSync(process.execPath, ["-e", bootstrap + rest[2], ...rest.slice(3)], {
      encoding: "utf8",
      env: { ...process.env, FAKE_MAINTENANCE_RESPONSE: JSON.stringify(payload),
        OPEN_SCIENCE_OPERATOR_METRICS_TOKEN: "fixture-only", OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE: "",
        OPEN_SCIENCE_RELEASE_MANIFEST_FILE: state.manifestFile, OPEN_SCIENCE_SOURCE_REVISION: state.revision },
    });
    out(result.stdout ?? ""); process.stderr.write(result.stderr ?? ""); process.exit(result.status ?? 1);
  }
  if (script.includes("/api/health")) {
    if (state.healthExit) process.exit(state.healthExit);
    const bootstrap = "global.fetch=async()=>({ok:true,json:async()=>({data:{releaseId:" + JSON.stringify(state.releaseId) + "}})});";
    const result=require("node:child_process").spawnSync(process.execPath,["-e",bootstrap+rest[2],...rest.slice(3)]);
    process.exit(result.status ?? 1);
  }
  process.exit(1);
}
if (command === "run" && flag("--entrypoint") === "sh") {
  // The post-release walk, in the runtime image.
  state.walks = (state.walks ?? 0) + 1; save();
  if (state.walkExit === 1) out("FAIL files@desktop: 9 kinds of control (budget 8)\n");
  process.exit(state.walkExit ?? 0);
}
if (command === "run") {
  // The skill-digest check: the image's node over the roots it names.
  const roots = args.slice(args.indexOf("-") + 1);
  for (const root of roots) out(JSON.stringify({ path: root, ...(state.imageDigests[root] ?? { missing: true }) }) + "\n");
  process.exit(0);
}
if (command === "logs") process.exit(0);
process.stderr.write("fake docker: unhandled " + args.join(" ") + "\n");
process.exit(2);
`;

/** A host with one built release, a live stack and a docker that is a script. */
async function host({ restartDoesNotHelp = false, imageDigestMatches = true, walkExit = undefined, walkEnv = undefined, ready = undefined, managedBrowser = false, releaseId = `evimed-${NEW}-1`, productionState = "ok" } = {}) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "release-switch-"));
  const rel = path.join(root, "releases", NEW, "OpenScience");
  const web = path.join(rel, "deploy/web");
  await mkdir(path.join(web, "monitoring"), { recursive: true });
  await mkdir(path.join(rel, "scripts/ops"), { recursive: true });
  for (const script of ["verify-release-images.mjs", "configure-monitoring.mjs", "check-runtime-skill-digests.mjs", "result-replay-deployment.mjs", "prepare-host-ops-dependencies.mjs"]) {
    await copyFile(path.join(repoRoot, "scripts/ops", script), path.join(rel, "scripts/ops", script));
  }
  // The production-state check (configure-production-state.mjs --check) reads the host's secrets; here it is a stand-in that answers
  // as the real one does when the stored engine configuration follows the release, or not.
  await writeFile(path.join(rel, "scripts/ops/configure-production-state.mjs"), productionState === "ok"
    ? "process.stdout.write('production state check ok\\n');\n"
    : "process.stderr.write('production_state_openviking_conf_mismatch: OpenViking configuration does not match what this deployment renders\\n'); process.exit(1);\n");
  await mkdir(path.join(rel, "packages/domain"), { recursive: true });
  await writeFile(path.join(rel, "packages/domain/package.json"), JSON.stringify({
    name: "@evimed/domain", type: "module", exports: { ".": "./index.mjs" },
  }));
  await writeFile(path.join(rel, "packages/domain/index.mjs"), "export {};\n");
  await mkdir(path.join(rel, "apps/server/src"), { recursive: true });
  for (const name of ["internalProjects.mjs", "security.mjs"]) {
    await writeFile(path.join(rel, "apps/server/src", name), "import '@evimed/domain';\n");
  }
  await copyFile(path.join(repoRoot, "apps/server/src/releaseManifest.mjs"), path.join(rel, "apps/server/src/releaseManifest.mjs"));
  const skill = { ...releaseManifestFixture.skills[0], files: 25 };
  const manifest = {
    ...releaseManifestFixture,
    app: { ...releaseManifestFixture.app, releaseId },
    runtime: { ...releaseManifestFixture.runtime, image: `open-science-runtime:x-${NEW}` },
    skills: [skill],
  };
  await writeFile(path.join(web, "release-manifest.json"), JSON.stringify(manifest));
  await writeFile(path.join(web, ".env"), `OPEN_SCIENCE_RELEASE_ID=${releaseId}\nOPEN_SCIENCE_PUBLIC_HEALTH_URL=https://evimed.example.org/api/health\nOPEN_SCIENCE_MANAGED_BROWSER_ENABLED=${managedBrowser}\n`
    + "OPEN_SCIENCE_GEO_PROBE_URL=http://203.0.113.9:9999\nOPEN_SCIENCE_GEO_SOCIAL_URL=http://203.0.113.9:9966\n");
  await writeFile(path.join(web, "monitoring/open-science.rules.json"), "{}\n");
  await mkdir(path.join(root, "shared", `ops-source-${NEW}`), { recursive: true });
  await writeFile(path.join(root, "shared", `ops-source-${NEW}`, "compose.builtin.override.yml"), "services: {}\n");
  await mkdir(path.join(root, "shared/secrets"), { recursive: true });
  await writeFile(path.join(root, "shared/secrets/postgres-password.txt"), "x\n");

  const current = path.join(root, "current");
  const through = `${current}/OpenScience/deploy/web`;
  const old = "2026-09-24T07:05:00.123456789Z";
  const container = (service, hash, binds, extra = {}) => ({ service, hash, running: true, startedAt: old, workingDir: through, binds, stale: false, ...extra });
  const state = {
    current,
    maintenanceStatus: await maintenanceResponse("release-content-1"),
    manifestFile: path.join(web, "release-manifest.json"),
    revision: manifest.source.revision,
    images: Object.fromEntries([manifest.web, manifest.runtime, manifest.proxy, ...manifest.services]
      .map(({ image, imageId }) => [image, { Id: imageId, RepoDigests: image.includes("@") ? [image] : [] }])),
    runtimeImage: `open-science-runtime:x-${NEW}`,
    releaseId,
    restartDoesNotHelp,
    walkExit,
    // The readiness line the switch's probe prints (`<ok|notok> <checks> <failing but backup> backup=<code>`).
    ready,
    compose: { "open-science-web": "new", prometheus: "same", "evimed-postgres": "same", "open-science-release-receipt": "same" },
    containers: {
      [`${PROJECT}-open-science-web-1`]: container("open-science-web", "old", [{ source: `${through}/release-manifest.json`, destination: "/run/open-science/release-manifest.json" }], { stale: true }),
      // Resolved `current` on 09-24; the release it resolved is gone.
      [`${PROJECT}-prometheus-1`]: container("prometheus", "same", [{ source: `${through}/monitoring/open-science.rules.json`, destination: "/etc/prometheus/rules/open-science.rules.json" }], { stale: true }),
      [`${PROJECT}-evimed-postgres-1`]: container("evimed-postgres", "same", [{ source: `${root}/shared/secrets/postgres-password.txt`, destination: "/run/secrets/postgres-password" }]),
      [`${PROJECT}-open-science-release-receipt-1`]: container("open-science-release-receipt", "same", [{ source: `${through}/release-manifest.json`, destination: "/run/open-science/release-manifest.json" }], { stale: true }),
    },
    imageDigests: {
      "/opt/evimed/socket/presets/evimed-universal/skills/core": imageDigestMatches ? { files: 25, digest: skill.digest } : { files: 25, digest: "sha256:the-base-image-copy" },
    },
  };
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await writeFile(path.join(bin, "docker"), FAKE_DOCKER);
  await chmod(path.join(bin, "docker"), 0o755);
  // The switch polls with `sleep`; a readiness that never turns ok would
  // otherwise hold a test for the switch's full eight minutes.
  await writeFile(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n");
  await chmod(path.join(bin, "sleep"), 0o755);
  await writeFile(path.join(root, "docker-state.json"), JSON.stringify(state));
  if (walkExit !== undefined) {
    // The file as it is kept since 2026-10-25: the address and the switches, and no account or password (the walk makes its own).
    await writeFile(path.join(root, "shared/ui-walk.env"), (walkEnv ?? ["OPEN_SCIENCE_WALK_BASE_URL=https://evimed.example.org", "OPEN_SCIENCE_WALK_CHAT=1"]).concat("").join("\n"));
  }
  return { root, rel };
}

function runSwitch(root, flags = [], target = NEW, extraEnv = {}) {
  // The release's `.env` is the only source of the probe URLs: `node
  // --env-file` never overrides a variable the caller already has.
  const env = { ...process.env };
  delete env.OPEN_SCIENCE_PUBLIC_HEALTH_URL;
  delete env.OPEN_SCIENCE_GEO_PROBE_URL;
  delete env.OPEN_SCIENCE_GEO_SOCIAL_URL;
  delete env.OPEN_SCIENCE_MANAGED_BROWSER_ENABLED;
  delete env.EVIMED_SWITCH_WALK_IMAGE;
  return new Promise((resolve) => {
    execFile("bash", [path.join(repoRoot, "scripts/ops/host-release-switch.sh"), target, ...flags], {
      env: {
        ...env,
        PATH: `${path.join(root, "bin")}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
        EVIMED_ROOT: root,
        EVIMED_COMPOSE_PROJECT: PROJECT,
        FAKE_DOCKER_STATE: path.join(root, "docker-state.json"),
        FAKE_DOCKER_LOG: path.join(root, "docker.log"),
        ...extraEnv,
      },
      timeout: 60_000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

const skip = process.platform === "win32";

test("the switch restarts what still reads the previous release through current, and proves it from inside", { skip }, async () => {
  const { root, rel } = await host();
  try {
    const result = await runSwitch(root, ["--no-prune"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /restarted: web-prometheus-1/);
    // Nothing that binds only outside `current`, and not the receipt, which
    // the mint restarts after web answers as the new release.
    assert.doesNotMatch(result.stdout, /restarted: web-evimed-postgres-1/);
    assert.doesNotMatch(result.stdout, /restarted: web-open-science-release-receipt-1/);
    assert.match(result.stdout, /(\d+) bind\(s\) verified live inside their containers, 0 unverified/);
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    const up = calls.findIndex((line) => line.includes(" up -d --no-build --pull never --no-deps open-science-web"));
    const restart = calls.indexOf(`restart ${PROJECT}-prometheus-1`);
    assert.ok(up >= 0 && restart > up, "prometheus is restarted after the changed services are recreated");
    assert.ok(calls.some((line) => line.startsWith(`exec ${PROJECT}-prometheus-1 stat -c %h /etc/prometheus/rules/open-science.rules.json`)));
    // The probe targets were written from the release's `.env` before the move.
    const tls = JSON.parse(await readFile(path.join(rel, "deploy/web/monitoring/targets/tls.json"), "utf8"));
    assert.deepEqual(tls[0], { targets: ["https://evimed.example.org/api/health"], labels: { probe: "public-tls" } });
    const external = JSON.parse(await readFile(path.join(rel, "deploy/web/monitoring/targets/external.json"), "utf8"));
    assert.deepEqual(external.map((group) => group.targets), [["http://203.0.113.9:9999/providers"], ["http://203.0.113.9:9966/health/ready"]]);
    // ...and Alertmanager's route to the control plane's alert receiver, the
    // one delivery every alert has (until 2026-09-28 they were all dropped).
    assert.match(result.stdout, /=== alert receiver follows the release ===/);
    const alertmanager = JSON.parse(await readFile(path.join(rel, "deploy/web/secrets/alertmanager.json"), "utf8"));
    assert.equal(alertmanager.receivers[0].webhook_configs[0].url, "http://open-science-web:8787/api/ops/alerts");
    assert.match(result.stdout, /every skill tree the manifest records is in open-science-runtime:x-1cf308956b6e/);
    assert.match(result.stdout, /UI WALK NOT RUN: .*ui-walk\.env is missing/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an unhealthy backup is reported loudly but holds nothing: the switch finishes and walks", { skip }, async () => {
  // 2026-09-26 and 09-27: the backup failed its start-up cycle over a run's
  // symlink, and web — then waiting on the backup's health — never started.
  // Web no longer waits on it; neither may the switch.
  const { root } = await host({ walkExit: 0, ready: "ok 27 - backup=backup_scheduler_unhealthy" });
  try {
    const result = await runSwitch(root, ["--no-prune"]);
    assert.equal(result.code, 1, "the switch must not read as clean while backups are failing");
    assert.match(result.stdout, /=== BACKUP IS UNHEALTHY \(backup_scheduler_unhealthy\): the site is served regardless/);
    // Past the readiness gate that guards retention, to the digest check.
    assert.doesNotMatch(result.stdout, /readiness is not ok/);
    assert.match(result.stdout, /every skill tree the manifest records is in/);
    assert.match(result.stdout, /=== switched to evimed-1cf308956b6e-1 ===/);
    assert.match(result.stdout, /UI walk passed/);
    const lines = result.stdout.trim().split("\n");
    assert.match(lines.at(-1), /^=== RELEASE evimed-1cf308956b6e-1 IS LIVE, BUT THE BACKUP IS UNHEALTHY \(backup_scheduler_unhealthy\)/,
      "and it is the switch's last word");
    // It waited for the backup's own retry before saying so, and minted once:
    // a failing backup is not something a second mint can change.
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    assert.equal(calls.filter((line) => line.includes("/api/ready")).length, 80);
    assert.equal(calls.filter((line) => line === `restart ${PROJECT}-open-science-release-receipt-1`).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("any other failing check still stops the switch before retention, backup healthy or not", { skip }, async () => {
  for (const ready of ["notok 27 runtime backup=ok", "notok 27 runtime backup=backup_scheduler_unhealthy"]) {
    const { root } = await host({ ready });
    try {
      const result = await runSwitch(root);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /readiness is not ok; leaving old releases in place/);
      assert.doesNotMatch(result.stdout, /=== retention ===/);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("a receipt that did not mint is minted once more even while the backup is failing", { skip }, async () => {
  const { root } = await host({ ready: "notok 27 modelGateway backup=backup_scheduler_unhealthy" });
  try {
    const result = await runSwitch(root);
    assert.match(result.stdout, /receipt did not mint \(notok 27 modelGateway backup=backup_scheduler_unhealthy\); minting once more/);
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    assert.equal(calls.filter((line) => line === `restart ${PROJECT}-open-science-release-receipt-1`).length, 2);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a container that still reads a deleted file after the restarts fails the switch before retention", { skip }, async () => {
  const { root } = await host({ restartDoesNotHelp: true });
  try {
    const result = await runSwitch(root);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /DELETED web-prometheus-1: \/etc\/prometheus\/rules\/open-science\.rules\.json \(link count 0/);
    assert.match(result.stdout, /bind\(s\) read a deleted file; the switch is not done/);
    assert.doesNotMatch(result.stdout, /=== retention ===/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a runtime image that does not carry the manifest's skill trees fails the switch before retention", { skip }, async () => {
  const { root } = await host({ imageDigestMatches: false });
  try {
    const result = await runSwitch(root);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /DIFFERS runtime\/skills\/core/);
    assert.match(result.stdout, /does not match this release's manifest; leaving old releases in place/);
    assert.doesNotMatch(result.stdout, /=== retention ===/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the live pages are walked after the switch, and a failed walk says the release is live and fails", { skip }, async () => {
  // Fusion audit F-G2: the walk was red against production on five counts and
  // ran in no release step, so nobody saw it.
  for (const [walkExit, code, said] of [
    [0, 0, /UI walk passed; report in .*shared\/ui-walk\/1cf308956b6e/],
    [1, 1, /RELEASE evimed-1cf308956b6e-1 IS LIVE, BUT THE UI WALK FAILED/],
    [2, 1, /RELEASE evimed-1cf308956b6e-1 IS LIVE, BUT THE UI WALK COULD NOT RUN \(exit 2\)/],
  ]) {
    const { root } = await host({ walkExit });
    try {
      const result = await runSwitch(root, ["--no-prune"]);
      assert.equal(result.code, code, result.stdout + result.stderr);
      assert.match(result.stdout, said, result.stdout + result.stderr);
      assert.match(result.stdout, /=== switched to evimed-1cf308956b6e-1 ===/);
      const calls = await readFile(path.join(root, "docker.log"), "utf8");
      const walk = calls.split("\n").find((line) => line.startsWith("run ") && line.includes("--entrypoint sh"));
      assert.ok(walk, "the walk ran in a container");
      assert.match(walk, /open-science-runtime:x-1cf308956b6e/, "in the release's own runtime image");
      assert.doesNotMatch(walk, /walk\/password|WALK_PASSWORD_HOST_FILE/, "the walk is given no password: it registers an account of its own");
      assert.match(walk, /-e OPEN_SCIENCE_WALK_ONLY= /, "always the whole walk: a partial walk named in ui-walk.env is emptied");
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("the operator can name the image the walk runs in; without it the walk uses the release's runtime image (2026-12-16)", { skip }, async () => {
  // Release 748a: the walk could not register inside the DSH 0.3 runtime image, so it was run by hand from the previous
  // image. EVIMED_SWITCH_WALK_IMAGE names that image for the switch; the release itself is unchanged.
  const { root } = await host({ walkExit: 0 });
  try {
    const result = await runSwitch(root, ["--no-prune"], NEW, { EVIMED_SWITCH_WALK_IMAGE: "open-science-runtime:walk-pinned" });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const calls = await readFile(path.join(root, "docker.log"), "utf8");
    const walk = calls.split("\n").find((line) => line.startsWith("run ") && line.includes("--entrypoint sh"));
    assert.ok(walk, "the walk ran in a container");
    assert.match(walk, /open-science-runtime:walk-pinned/);
    assert.doesNotMatch(walk, /open-science-runtime:x-1cf308956b6e/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the walk is mounted with every file it imports, and an old ui-walk.env cannot decide whom it signs in as", { skip }, async () => {
  // The walk is the one file the container is given; each relative import it makes (the throwaway-account helper) is mounted beside it,
  // or the first release after an import is added would end 「UI WALK COULD NOT RUN」 for a missing module.
  // Followed transitively: 2026-12-13 the helper itself gained an import (connectRetry.mjs), which a direct-only check let through.
  const importsOf = async (/** @type {string} */ file) => [...(await readFile(path.join(repoRoot, "scripts/ops", file), "utf8")).matchAll(/^import [^;]*? from "\.\/([\w-]+\.mjs)";$/gm)].map((match) => match[1]);
  /** @type {string[]} */ const imports = [];
  for (const pending = await importsOf("ui-walk.mjs"); pending.length;) {
    const next = /** @type {string} */ (pending.shift());
    if (imports.includes(next)) continue;
    imports.push(next);
    pending.push(...await importsOf(next));
  }
  assert.ok(imports.includes("throwaway-account.mjs"), "the walk imports the helper that registers and deletes its account");
  assert.ok(imports.includes("connectRetry.mjs"), "and, through it, the connect retry: the closure is followed past the first level");
  // The file an operator wrote before 2026-10-25 still names the owner's account and a password file; neither reaches the walk.
  const { root } = await host({ walkExit: 0, walkEnv: ["OPEN_SCIENCE_WALK_BASE_URL=https://evimed.example.org", "OPEN_SCIENCE_WALK_USER=an-old-account", "OPEN_SCIENCE_WALK_PASSWORD_HOST_FILE=/nowhere/password"] });
  try {
    const result = await runSwitch(root, ["--no-prune"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const walk = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n").find((line) => line.startsWith("run ") && line.includes("--entrypoint sh"));
    for (const file of ["ui-walk.mjs", ...imports]) {
      assert.match(walk, new RegExp(`-v \\S+/current/OpenScience/scripts/ops/${file.replace(".", "\\.")}:/walk/${file.replace(".", "\\.")}:ro`), `${file} is mounted into /walk`);
    }
    assert.match(walk, /-e OPEN_SCIENCE_WALK_USER= -e OPEN_SCIENCE_WALK_PASSWORD_FILE= /, "the settings that name an account are emptied, so the production walk registers its own");
    assert.ok(walk.indexOf("--env-file") < walk.indexOf("-e OPEN_SCIENCE_WALK_USER="), "after the file, which they override");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a stored engine configuration that does not follow the release stops the switch before anything moves (2026-11-08)", { skip }, async () => {
  const { root } = await host({ productionState: "mismatch" });
  try {
    const refused = await runSwitch(root, ["--no-prune"]);
    assert.notEqual(refused.code, 0, refused.stdout + refused.stderr);
    assert.match(refused.stdout, /production state does not follow/);
    assert.doesNotMatch(refused.stdout, /=== current -> /, "current did not move");
    const calls = (await readFile(path.join(root, "docker.log"), "utf8").catch(() => "")).split("\n");
    assert.equal(calls.some((line) => line.includes(" up -d ")), false, "nothing was recreated");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("runs in flight stop the switch before anything moves, unless it is told to reap them", { skip }, async () => {
  const { root } = await host();
  try {
    const stateFile = path.join(root, "docker-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    await writeFile(stateFile, JSON.stringify({ ...state, activity: "2 0 1" }));
    const refused = await runSwitch(root, ["--no-prune"]);
    assert.equal(refused.code, 3, refused.stdout + refused.stderr);
    assert.match(refused.stdout, /REFUSED: 2 agent run\(s\), 0 product job\(s\), 1 busy runtime\(s\) in flight/);
    assert.doesNotMatch(refused.stdout, /=== current -> /, "current did not move");
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    assert.equal(calls.some((line) => line.includes(" up -d ")), false, "nothing was recreated");
    const forced = await runSwitch(root, ["--no-prune", "--allow-active"]);
    assert.equal(forced.code, 0, forced.stdout + forced.stderr);
    assert.match(forced.stdout, /--allow-active: switching anyway/);
    assert.match(forced.stdout, /=== current -> /);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// 2026-10-05: four switches at 05:00 were refused while the platform's own learning jobs ran. A switch reaps runtimes, so what
// it must ask about is work a researcher started; a leased product job is re-claimed after the switch, and the platform's own
// background projects are scratch (the live release says which with `interactive`; one that does not is asked about everything).
test("background work does not hold a release, work a researcher started still does, and a release that cannot say is asked about everything", { skip }, async () => {
  const { root } = await host();
  try {
    const stateFile = path.join(root, "docker-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    const switchWith = async (activity, args = ["--no-prune"]) => {
      await writeFile(stateFile, JSON.stringify({ ...state, activity }));
      return runSwitch(root, args);
    };
    const background = await switchWith("0 3 0 interactive");
    assert.equal(background.code, 0, background.stdout + background.stderr);
    assert.match(background.stdout, /3 product job\(s\) in flight: they are leased, and resume after the switch/);
    assert.match(background.stdout, /=== current -> /);

    const researcher = await switchWith("1 0 0 interactive");
    assert.equal(researcher.code, 3, researcher.stdout + researcher.stderr);
    assert.match(researcher.stdout, /REFUSED: 1 agent run\(s\), 0 product job\(s\), 0 busy runtime\(s\) in flight/);
    const busy = await switchWith("0 0 2 interactive");
    assert.equal(busy.code, 3);
    assert.match(busy.stdout, /2 busy runtime\(s\)/);

    // An older release prints three numbers, and a failed inspection says `all`: product jobs refuse as they always did.
    for (const older of ["0 3 0", "0 3 0 all"]) {
      const refused = await switchWith(older);
      assert.equal(refused.code, 3, `${older}: ${refused.stdout}`);
      assert.match(refused.stdout, /REFUSED: 0 agent run\(s\), 3 product job\(s\), 0 busy runtime\(s\) in flight/);
    }
    const idle = await switchWith("0 0 0 interactive");
    assert.equal(idle.code, 0);
    assert.match(idle.stdout, /nothing in flight/);
    const forced = await switchWith("1 0 0 interactive", ["--no-prune", "--allow-active"]);
    assert.equal(forced.code, 0, forced.stdout + forced.stderr);
    assert.match(forced.stdout, /--allow-active: switching anyway/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an idle release switches, and an unreadable one warns rather than stops", { skip }, async () => {
  const { root } = await host();
  try {
    const idle = await runSwitch(root, ["--no-prune"]);
    assert.equal(idle.code, 0, idle.stdout + idle.stderr);
    assert.match(idle.stdout, /nothing in flight/);
    const stateFile = path.join(root, "docker-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    await writeFile(stateFile, JSON.stringify({ ...state, activity: "unknown HTTP 404" }));
    const unknown = await runSwitch(root, ["--no-prune"]);
    assert.equal(unknown.code, 0, unknown.stdout + unknown.stderr);
    assert.match(unknown.stdout, /WARNING: could not read the live release's activity \(HTTP 404\)/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the switch names the release it replaces `previous`, a plan leaves `previous` alone, and a repeat switch keeps it (2026-12-11)", { skip }, async () => {
  const { root } = await host();
  try {
    const before = "2d0ce012d547";
    await mkdir(path.join(root, "releases", before), { recursive: true });
    await symlink(path.join(root, "releases", before), path.join(root, "current"));
    const liveWeb = path.join(root, "releases", before, "OpenScience/deploy/web");
    const proof = path.join(root, "shared", "ops-source-" + NEW, "qualification");
    await mkdir(liveWeb, { recursive: true });
    const { live, plan, report } = researchFixture(JSON.parse(await readFile(path.join(root, "releases", NEW,
      "OpenScience/deploy/web/release-manifest.json"), "utf8")));
    await writeFile(path.join(liveWeb, "release-manifest.json"), JSON.stringify(live));
    // Owner 2026-12-16: no paired proof is a label, not a refusal; a plan still only looks, a rollback still needs `previous`.
    const unproven = await runSwitch(root, ["--plan"]);
    assert.equal(unproven.code, 0, unproven.stdout + unproven.stderr);
    assert.match(unproven.stdout, /research qualification: no paired proof for \S+ \(label only; the switch continues\)/);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);
    const rollback = await runSwitch(root, ["--rollback"]);
    assert.notEqual(rollback.code, 0);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);
    await mkdir(proof);
    await writeFile(path.join(proof, "plan.json"), JSON.stringify(plan));
    const badReport = structuredClone(report);
    badReport.candidate[0].failures.push("engine-incomplete");
    await writeFile(path.join(proof, "report.json"), JSON.stringify({ ...badReport, result: { decision: "eligible" } }));
    assert.notEqual((await runSwitch(root, ["--no-prune"])).code, 0);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);
    await writeFile(path.join(proof, "report.json"), JSON.stringify(report));
    const planned = await runSwitch(root, ["--plan"]);
    assert.equal(planned.code, 0, planned.stdout + planned.stderr);
    await assert.rejects(() => readlink(path.join(root, "previous")), { code: "ENOENT" }, "a plan only looks");
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);
    const stateFile = path.join(root, "docker-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    await writeFile(stateFile, JSON.stringify({ ...state, planError: true }));
    assert.notEqual((await runSwitch(root, ["--no-prune", "--plan"])).code, 0);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);
    await writeFile(stateFile, JSON.stringify(state));
    const withoutDrain = await runSwitch(root, ["--no-prune"]);
    assert.notEqual(withoutDrain.code, 0);
    assert.match(withoutDrain.stdout, /requires a named maintenance lease \(--maintenance-request-id=ID\) or --allow-active/);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);

    const conflictingFlags = await runSwitch(root, ["--no-prune", "--allow-active", "--maintenance-request-id=release-content-1"]);
    assert.notEqual(conflictingFlags.code, 0);
    assert.match(conflictingFlags.stdout, /--maintenance-request-id requires a drained release and cannot be combined with --allow-active/);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);

    const plannedLease = await runSwitch(root, ["--plan", "--maintenance-request-id=release-content-1"]);
    assert.equal(plannedLease.code, 0, plannedLease.stdout + plannedLease.stderr);
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).releasedMaintenance, undefined, "a plan never releases the lease");
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);
    const switched = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
    assert.equal(switched.code, 0, switched.stdout + switched.stderr);
    assert.match(await readFile(path.join(root, "docker.log"), "utf8"), /--check-research-services gwas_catalog\+opengwas/);
    assert.match(switched.stdout, new RegExp(`=== previous -> ${before} ===[\\s\\S]*=== current -> ${NEW} ===`));
    assert.equal(path.basename(await readlink(path.join(root, "previous"))), before);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), NEW);
    // Switching to the release already in front names nothing new: `previous` stays the rollback target.
    const again = await runSwitch(root, ["--no-prune"]);
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /=== previous -> /);
    assert.equal(path.basename(await readlink(path.join(root, "previous"))), before);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the plan names the containers the switch would restart, and restarts none", { skip }, async () => {
  const { root } = await host();
  try {
    const result = await runSwitch(root, ["--plan"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const listed = result.stdout.slice(result.stdout.indexOf("bind through current"));
    assert.match(listed, /web-prometheus-1/);
    assert.doesNotMatch(listed, /web-evimed-postgres-1|release-receipt/);
    const calls = await readFile(path.join(root, "docker.log"), "utf8");
    assert.doesNotMatch(calls, /^restart /m);
    assert.doesNotMatch(calls, / up -d /);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a drained switch releases only its named maintenance lease after health and before the receipt", { skip }, async () => {
  const { root } = await host();
  try {
    const result = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const state = JSON.parse(await readFile(path.join(root, "docker-state.json"), "utf8"));
    assert.equal(state.releasedMaintenance, "release-content-1");
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    const release = calls.findIndex((line) => line.includes('action: "release"'));
    const research = calls.findIndex(line => line.includes("--check-research-services"));
    assert.ok(research > calls.findIndex((line) => line.includes("/api/health")));
    assert.ok(release > research);
    assert.ok(release < calls.indexOf(`restart ${PROJECT}-open-science-release-receipt-1`));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("a changed receipt scheduler starts after the maintenance lease is released", { skip }, async () => {
  const { root } = await host();
  try {
    const stateFile = path.join(root, "docker-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    state.compose["open-science-release-receipt"] = "new";
    await writeFile(stateFile, JSON.stringify(state));
    const result = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    const release = calls.findIndex((line) => line.includes('action: "release"'));
    const receipt = calls.findIndex((line) => line.includes(" up -d ") && line.includes("--no-deps open-science-release-receipt"));
    assert.ok(receipt > release, "the startup mint requires normal admission");
    assert.ok(!calls.some((line) => line.includes("--no-deps open-science-web open-science-release-receipt")));
    assert.ok(!calls.includes(`restart ${PROJECT}-open-science-release-receipt-1`), "the recreated scheduler already mints once");
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test("a maintenance switch refuses unknown activity and preserves the lease when health or release fails", { skip }, async () => {
  for (const scenario of [{ activity: "unknown HTTP 503" }, { healthExit: 1 }, { researchServicesUnavailable: true }, { maintenanceReleaseFails: true }]) {
    const { root } = await host();
    try {
      const stateFile = path.join(root, "docker-state.json");
      const state = JSON.parse(await readFile(stateFile, "utf8"));
      await writeFile(stateFile, JSON.stringify({ ...state, ...scenario }));
      const result = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
      assert.notEqual(result.code, 0, result.stdout + result.stderr);
      const after = JSON.parse(await readFile(stateFile, "utf8"));
      assert.equal(after.releasedMaintenance, undefined);
      const calls = await readFile(path.join(root, "docker.log"), "utf8");
      assert.ok(!calls.includes(`restart ${PROJECT}-open-science-release-receipt-1`));
      if (scenario.activity) assert.doesNotMatch(result.stdout, /=== current -> /);
      // 2026-12-16: two production refusals printed no cause; the refusal names what the live release answered.
      if (scenario.activity) assert.match(result.stdout, /REFUSED: maintenance activity is unknown \(HTTP 503\); current has not moved/);
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  }
});

test("the public MaintenanceService idle/draining contract governs both phases of the switch", { skip }, async () => {
  const idle = await maintenanceResponse("release-content-1");
  const draining = await maintenanceResponse("release-content-1", 1);
  assert.equal(idle.data.state, "idle");
  assert.equal(draining.data.state, "draining");
  assert.equal(draining.data.blockers.activeTasks, 1);
  for (const [before, after, expected] of [[draining, idle, 3], [idle, draining, 0]]) {
    const { root } = await host();
    try {
      const stateFile = path.join(root, "docker-state.json");
      const state = JSON.parse(await readFile(stateFile, "utf8"));
      await writeFile(stateFile, JSON.stringify({ ...state, maintenanceStatus: before, releaseMaintenanceStatus: after }));
      const result = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
      assert.equal(result.code, expected, result.stdout + result.stderr);
      const final = JSON.parse(await readFile(stateFile, "utf8"));
      if (expected === 3) {
        assert.doesNotMatch(result.stdout, /=== current -> /);
        assert.equal(final.releasedMaintenance, undefined);
      } else {
        assert.equal(final.releasedMaintenance, "release-content-1", "new-instance activity does not prevent the owned lease from being resumed");
      }
    } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  }
});

test("a leased switch fails closed on another owner, expired or invalid expiry, and incomplete or nonzero counts", { skip }, async () => {
  const idle = await maintenanceResponse("release-content-1");
  const corrupt = (edit) => {
    const value = structuredClone(idle);
    edit(value.data);
    return value;
  };
  const expired = new Date(Date.now() - 60_000).toISOString();
  const invalidLeases = [
    corrupt((data) => { data.lease.requestId = "another-deployment"; }),
    corrupt((data) => { data.lease.expiresAt = expired; }),
    corrupt((data) => { delete data.lease.expiresAt; }),
    corrupt((data) => { data.state = "maintenance"; }),
  ];
  const invalidCounts = [
    corrupt((data) => { delete data.activity.activeDatabaseSessions; }),
    corrupt((data) => { delete data.blockers.activeDatabaseSessions; }),
    corrupt((data) => { data.activity = {}; }),
    corrupt((data) => { data.blockers.activeCommands = 1; }),
    corrupt((data) => { data.activity.unknown = 1; }),
    corrupt((data) => { data.activity.activeTasks = "0"; }),
  ];
  for (const phase of ["before", "after"]) {
    for (const payload of phase === "before" ? [...invalidLeases, ...invalidCounts] : invalidLeases) {
      const { root } = await host();
      try {
        const stateFile = path.join(root, "docker-state.json");
        const state = JSON.parse(await readFile(stateFile, "utf8"));
        const field = phase === "before" ? "maintenanceStatus" : "releaseMaintenanceStatus";
        await writeFile(stateFile, JSON.stringify({ ...state, [field]: payload }));
        const result = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
        assert.equal(result.code, phase === "before" ? 3 : 1, `${phase}: ${JSON.stringify(payload)}\n${result.stdout}${result.stderr}`);
        assert.equal(JSON.parse(await readFile(stateFile, "utf8")).releasedMaintenance, undefined);
        const calls = await readFile(path.join(root, "docker.log"), "utf8");
        assert.ok(!calls.includes(`restart ${PROJECT}-open-science-release-receipt-1`), "a rejected lease is never followed by a mint");
        if (phase === "before") assert.doesNotMatch(result.stdout, /=== current -> /);
      } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
    }
  }
});


test("release switch includes the isolated replay overlay only for a configured executor", async (t) => {
  const { root, rel } = await host();
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const env = path.join(rel, "deploy/web/.env");
  await writeFile(env, `OPEN_SCIENCE_RELEASE_ID=evimed-${NEW}-1\n` + "OPEN_SCIENCE_PUBLIC_HEALTH_URL=https://evimed.example.org/api/health\nOPEN_SCIENCE_RESULT_ENGINE_URL=http://result-replay:8031\nOPEN_SCIENCE_RESULT_REPLAY_IMAGE=evimed-result-replay:revision\n");
  const result = await runSwitch(root, ["--no-prune"]);
  assert.equal(result.code, 0, result.stderr);
  const log = await readFile(path.join(root, "docker.log"), "utf8");
  assert.match(log, /-f docker-compose.result-replay.yml/);
});

test("release switch composes the RSI serving overlay only where the deployment names its records directory, after the private override", async (t) => {
  for (const configured of [false, true]) {
    const { root, rel } = await host();
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
    await writeFile(path.join(rel, "deploy/web/.env"), `OPEN_SCIENCE_RELEASE_ID=evimed-${NEW}-1\n` + "OPEN_SCIENCE_PUBLIC_HEALTH_URL=https://evimed.example.org/api/health\n"
      + (configured ? "OPEN_SCIENCE_RSI_CONFIG_HOST_DIR=/srv/evimed/rsi\n" : "OPEN_SCIENCE_RSI_CONFIG_HOST_DIR=\n"));
    const result = await runSwitch(root, ["--no-prune"]);
    assert.equal(result.code, 0, result.stderr);
    const compose = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n").find((line) => line.startsWith("compose ") && line.includes(" config --hash"));
    assert(compose);
    if (configured) assert(compose.indexOf("-f docker-compose.rsi.yml") > compose.indexOf("compose.builtin.override.yml"), compose);
    else assert.doesNotMatch(compose, /docker-compose\.rsi\.yml/);
  }
});

test("release switch rejects a replay URL outside its internal network before moving current", async (t) => {
  const { root, rel } = await host();
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await writeFile(path.join(rel, "deploy/web/.env"), `OPEN_SCIENCE_RELEASE_ID=evimed-${NEW}-1\n` + "OPEN_SCIENCE_RESULT_ENGINE_URL=http://outside:8031\nOPEN_SCIENCE_RESULT_REPLAY_IMAGE=replay:revision\n");
  const result = await runSwitch(root, ["--no-prune"]);
  assert.notEqual(result.code, 0);
  await assert.rejects(realpath(path.join(root, "current")));
});

test("the enabled managed browser overlay follows private overrides in the actual release composition", { skip }, async () => {
  const { root } = await host({ managedBrowser: true });
  try {
    const result = await runSwitch(root, ["--plan"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    const compose = calls.find(line => line.startsWith("compose ") && line.includes(" config --hash"));
    assert(compose);
    assert(compose.indexOf("docker-compose.browser.yml") > compose.indexOf("compose.builtin.override.yml"));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});


test("custom immutable manifest identity governs health and owned maintenance release",{skip},async()=>{
 const releaseId="evimed-0d936480f496-assessment",{root}=await host({releaseId});try{
 const file=path.join(root,"docker-state.json"),state=JSON.parse(await readFile(file,"utf8"));state.maintenanceStatus=await maintenanceResponse("custom-source-release");await writeFile(file,JSON.stringify(state));
 const result=await runSwitch(root,["--no-prune","--maintenance-request-id=custom-source-release"]);assert.equal(result.code,0,result.stdout+result.stderr);assert.match(result.stdout,/web serves evimed-0d936480f496-assessment/);assert.equal(JSON.parse(await readFile(file,"utf8")).releasedMaintenance,"custom-source-release");
 }finally{await rm(root,{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 });}
});

test("manifest versus env identity mismatch refuses before current or shared configuration changes",{skip},async()=>{
 const {root,rel}=await host();try{const env=path.join(rel,"deploy/web/.env");await writeFile(env,(await readFile(env,"utf8")).replace(`OPEN_SCIENCE_RELEASE_ID=evimed-${NEW}-1`,`OPEN_SCIENCE_RELEASE_ID=foreign-release`));const result=await runSwitch(root,["--no-prune"]);assert.notEqual(result.code,0);await assert.rejects(realpath(path.join(root,"current")));assert.doesNotMatch(result.stdout,/probe targets follow|current ->/);}finally{await rm(root,{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 });}
});


test("an invalid host dependency shadow refuses the switch before Docker or current changes", { skip }, async t => {
  const { root, rel } = await host();
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await mkdir(path.join(rel, "apps/server/node_modules/@evimed/domain"), { recursive: true });
  const result = await runSwitch(root, ["--no-prune"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /host_ops_dependency_invalid/);
  await assert.rejects(readFile(path.join(root, "docker.log"), "utf8"), { code: "ENOENT" });
  await assert.rejects(realpath(path.join(root, "current")), { code: "ENOENT" });
});

test("a pruned Caddy fails before shared configuration or current moves", { skip }, async (t) => {
  const { root } = await host();
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const file = path.join(root, "docker-state.json");
  const state = JSON.parse(await readFile(file, "utf8"));
  delete state.images[releaseManifestFixture.proxy.image];
  await writeFile(file, JSON.stringify(state));
  const result = await runSwitch(root);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /release_image_missing.*caddy:2\.11\.4-alpine/);
  assert.doesNotMatch(result.stdout, /production state follows|current ->/);
  await assert.rejects(realpath(path.join(root, "current")));
});

test("recovery to the exact retained release needs no new experiment and cannot turn the failed target into a rollback", { skip }, async () => {
  const { root, rel } = await host();
  try {
    const failed = path.join(root, "releases", "bad");
    await mkdir(path.join(failed, "OpenScience/deploy/web"), { recursive: true });
    await writeFile(path.join(failed, "OpenScience/deploy/web/release-manifest.json"), "{}");
    await symlink(failed, path.join(root, "current"));
    await symlink(path.dirname(rel), path.join(root, "previous"));
    const run = await runSwitch(root, ["--rollback"]);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    for (const name of ["previous", "current"]) assert.equal(await realpath(path.join(root, name)), path.dirname(rel));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("rollback after a failed drained switch needs no broken manifest or live answer, releases the leftover lease, and prints the exact command if release fails", { skip }, async () => {
  const { root, rel } = await host();
  try {
    // Broken outgoing release: no release-manifest.json and unreachable live activity endpoint.
    const failed = path.join(root, "releases", "broken-cutover");
    await mkdir(failed, { recursive: true });
    await symlink(failed, path.join(root, "current"));
    await symlink(path.dirname(rel), path.join(root, "previous"));
    const stateFile = path.join(root, "docker-state.json");
    const baseState = JSON.parse(await readFile(stateFile, "utf8"));

    // 1. If the restored container cannot release the lease, rollback exits 1, withholds the receipt, and prints the exact release command.
    await writeFile(stateFile, JSON.stringify({
      ...baseState,
      activity: "unknown connection refused",
      maintenanceReleaseFails: true,
    }));
    const stuck = await runSwitch(root, ["--rollback"]);
    assert.equal(stuck.code, 1, stuck.stdout + stuck.stderr);
    assert.match(stuck.stdout, /maintenance lease release failed after rollback; receipt was not minted\. Release the lease with:/);
    const cmdLine = stuck.stdout.split("\n").map((l) => l.trim()).find((l) => l.startsWith("docker exec "));
    assert.ok(cmdLine, `expected exact docker exec command in stdout:\n${stuck.stdout}`);
    assert.doesNotMatch(await readFile(path.join(root, "docker.log"), "utf8"), new RegExp(`restart ${PROJECT}-open-science-release-receipt-1`));

    // Execute the exact printed command once the endpoint recovers and verify it releases the lease.
    await writeFile(stateFile, JSON.stringify({ ...baseState, maintenanceReleaseFails: false }));
    const manual = await new Promise((resolve) => {
      execFile("bash", ["-c", cmdLine], {
        env: {
          ...process.env,
          PATH: `${path.join(root, "bin")}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          FAKE_DOCKER_LOG: path.join(root, "docker.log"),
        },
        timeout: 15_000,
      }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    });
    assert.equal(manual.code, 0, manual.stdout + manual.stderr);
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).releasedMaintenance, "release-content-1");

    // 2. Normal rollback after a failed drained switch: releases the leftover lease through the restored release, then mints the receipt.
    await rm(path.join(root, "current"));
    await symlink(failed, path.join(root, "current"));
    await writeFile(path.join(root, "docker.log"), "");
    await writeFile(stateFile, JSON.stringify({ ...baseState, activity: "unknown connection refused" }));
    const recovered = await runSwitch(root, ["--rollback"]);
    assert.equal(recovered.code, 0, recovered.stdout + recovered.stderr);
    assert.match(recovered.stdout, /released leftover maintenance lease \(release-content-1\) after rollback/);
    assert.equal(JSON.parse(await readFile(stateFile, "utf8")).releasedMaintenance, "release-content-1");
    for (const name of ["previous", "current"]) assert.equal(await realpath(path.join(root, name)), path.dirname(rel));
    const calls = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n");
    const releaseIdx = calls.findIndex((line) => line.includes("/api/ops/maintenance"));
    const receiptIdx = calls.indexOf(`restart ${PROJECT}-open-science-release-receipt-1`);
    assert.ok(releaseIdx >= 0 && receiptIdx > releaseIdx, "receipt mints after rollback clears the leftover lease");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("same-release restart reports a down research service without failing, while an upgrade holds", { skip }, async () => {
  const { root, rel } = await host();
  try {
    const servicesWithOneDown = [
      { service: "meta-agent", status: "ready" },
      { service: "mr-agent", status: "ready" },
      { service: "bibliometric-agent", status: "ready" },
      { service: "peer-review-agent", status: "ready" },
      { service: "research-topic-agent", status: "ready" },
      { service: "drug-safety-agent", status: "unavailable" },
      { service: "drug-evidence-adapter", status: "ready" },
    ];
    const stateFile = path.join(root, "docker-state.json");
    const baseState = JSON.parse(await readFile(stateFile, "utf8"));
    await writeFile(stateFile, JSON.stringify({ ...baseState, researchServices: servicesWithOneDown }));

    // Same-release restart (LIVE_TREE == TARGET_TREE): no qualification required, non-ready service is printed as a warning and restart succeeds.
    await symlink(path.dirname(rel), path.join(root, "current"));
    const restart = await runSwitch(root, ["--no-prune"]);
    assert.equal(restart.code, 0, restart.stdout + restart.stderr);
    assert.match(restart.stdout, /WARNING: research services not ready: drug-safety-agent \(unavailable\) \(same-release restart continues\)/);

    // Positive control: an upgrade with the same service down fails closed before releasing the lease.
    const before = "2d0ce012d547";
    const liveWeb = path.join(root, "releases", before, "OpenScience/deploy/web");
    await mkdir(liveWeb, { recursive: true });
    const targetManifest = JSON.parse(await readFile(path.join(rel, "deploy/web/release-manifest.json"), "utf8"));
    const { live, plan, report } = researchFixture(targetManifest);
    await writeFile(path.join(liveWeb, "release-manifest.json"), JSON.stringify(live));
    const proof = path.join(root, "shared", "ops-source-" + NEW, "qualification");
    await mkdir(proof, { recursive: true });
    await writeFile(path.join(proof, "plan.json"), JSON.stringify(plan));
    await writeFile(path.join(proof, "report.json"), JSON.stringify(report));
    await rm(path.join(root, "current"));
    await symlink(path.join(root, "releases", before), path.join(root, "current"));
    const upgrade = await runSwitch(root, ["--no-prune", "--maintenance-request-id=release-content-1"]);
    assert.equal(upgrade.code, 1, upgrade.stdout + upgrade.stderr);
    assert.match(upgrade.stdout, /research services unavailable; maintenance has not been released/);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an upgrade qualified under maintenance (with sub-118 non-regressing scores) passes --plan and --allow-active, and holds on a two-check tool regression", { skip }, async () => {
  const { root, rel } = await host();
  try {
    const before = "2d0ce012d547";
    const liveWeb = path.join(root, "releases", before, "OpenScience/deploy/web");
    await mkdir(liveWeb, { recursive: true });
    await symlink(path.join(root, "releases", before), path.join(root, "current"));
    const targetManifest = JSON.parse(await readFile(path.join(rel, "deploy/web/release-manifest.json"), "utf8"));
    const fx = researchFixture(targetManifest);
    await writeFile(path.join(liveWeb, "release-manifest.json"), JSON.stringify(fx.live));

    // Sub-118 scores (110/118 -> 110/118, zero gain) under maintenance with a reason.
    const plan = registerResearchRelease(
      fx.live,
      fx.target,
      { primary: "maintenance", reason: "fix prose-only specialist follow-up completion" },
      Date.parse(fx.plan.registeredAt),
    );
    const report = structuredClone(fx.report);
    report.review.registration = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    report.baseline[0].failures = [];
    report.review.rows[0].before = Array(report.review.rows[0].before.length).fill(true);
    for (let i = 0; i < 8; i += 1) {
      report.review.rows[i].before[0] = false;
      report.review.rows[i].after[0] = false;
    }
    const proof = path.join(root, "shared", "ops-source-" + NEW, "qualification");
    await mkdir(proof, { recursive: true });
    await writeFile(path.join(proof, "plan.json"), JSON.stringify(plan));

    // Counterexample: a 2-check drop on one tool holds the upgrade before current moves.
    const regressed = structuredClone(report);
    regressed.review.rows[0].after[1] = false;
    regressed.review.rows[0].after[2] = false;
    await writeFile(path.join(proof, "report.json"), JSON.stringify(regressed));
    const held = await runSwitch(root, ["--no-prune", "--allow-active"]);
    assert.notEqual(held.code, 0);
    assert.match(held.stdout, /research qualification failed; current has not moved/);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);

    // Positive control: non-regressing maintenance report passes --plan (even with active runs) and --allow-active upgrade.
    await writeFile(path.join(proof, "report.json"), JSON.stringify(report));
    const stateFile = path.join(root, "docker-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    await writeFile(stateFile, JSON.stringify({ ...state, activity: "2 0 1 interactive" }));

    const planned = await runSwitch(root, ["--plan"]);
    assert.equal(planned.code, 0, planned.stdout + planned.stderr);
    assert.match(planned.stdout, /--plan: nothing will be reaped/);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), before);

    const switched = await runSwitch(root, ["--no-prune", "--allow-active"]);
    assert.equal(switched.code, 0, switched.stdout + switched.stderr);
    assert.match(switched.stdout, /--allow-active: switching anyway/);
    assert.equal(path.basename(await readlink(path.join(root, "previous"))), before);
    assert.equal(path.basename(await realpath(path.join(root, "current"))), NEW);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
