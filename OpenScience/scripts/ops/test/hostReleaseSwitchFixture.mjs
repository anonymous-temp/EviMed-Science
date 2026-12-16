// A host with one built release and a docker that is a script: the harness of apps/server/test/hostReleaseSwitch.test.mjs,
// kept here because that file does not export it. The switch is the real script; docker is the fake below.
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseManifestFixture } from "../../../apps/server/test/releaseFixture.mjs";
import { MaintenanceService } from "../../../apps/server/src/maintenanceService.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
// The release preparer refuses group-writable directories; the fixture must not depend on the caller's umask.
process.umask(0o022);

export const NEW = "1cf308956b6e";
export const PROJECT = "web";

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
export async function host({ restartDoesNotHelp = false, imageDigestMatches = true, walkExit = undefined, walkEnv = undefined, ready = undefined, managedBrowser = false, releaseId = `evimed-${NEW}-1`, productionState = "ok" } = {}) {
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

export function runSwitch(root, flags = [], target = NEW) {
  // The release's `.env` is the only source of the probe URLs: `node
  // --env-file` never overrides a variable the caller already has.
  const env = { ...process.env };
  delete env.OPEN_SCIENCE_PUBLIC_HEALTH_URL;
  delete env.OPEN_SCIENCE_GEO_PROBE_URL;
  delete env.OPEN_SCIENCE_GEO_SOCIAL_URL;
  delete env.OPEN_SCIENCE_MANAGED_BROWSER_ENABLED;
  return new Promise((resolve) => {
    execFile("bash", [path.join(repoRoot, "scripts/ops/host-release-switch.sh"), target, ...flags], {
      env: {
        ...env,
        PATH: `${path.join(root, "bin")}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
        EVIMED_ROOT: root,
        EVIMED_COMPOSE_PROJECT: PROJECT,
        FAKE_DOCKER_STATE: path.join(root, "docker-state.json"),
        FAKE_DOCKER_LOG: path.join(root, "docker.log"),
      },
      timeout: 60_000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

