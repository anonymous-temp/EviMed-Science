import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";
import { canonicalJson } from "@evimed/domain";
import { parsePersonalSkill } from "@evimed/harness-port";
import { HttpError } from "../src/security.mjs";
import { SkillLibraryArtifacts } from "../src/skillLibraryArtifacts.mjs";
import { createSkillValidationController, skillValidationRoot } from "../src/skillValidationController.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const imageId = `sha256:${"a".repeat(64)}`;
const validOutput = {
  name: "imported-review",
  description: "Review the evidence",
  instructions: "# Review\nUse evidence.",
  invocation: { userInvocable: true, modelInvocable: true },
  metadata: { title: "Review" },
};

/**
 * Fake Docker binary that reproduces every container/infrastructure failure mode
 * plus genuine validator verdicts and the valid-skill positive control.
 * @param {import("node:test").TestContext} t
 * @param {{ availableMemory?: () => Promise<number>, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [hooks]
 */
async function controllerFixture(t, hooks = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skill-err-map-")));
  const state = path.join(root, "docker-state.json");
  const mode = path.join(root, "mode");
  const binary = path.join(root, "docker.mjs");
  await fs.writeFile(mode, "ok");
  await fs.writeFile(binary, `#!/usr/bin/env node
import fs from 'node:fs';
const state=${JSON.stringify(state)}, mode=${JSON.stringify(mode)};
const args=process.argv.slice(2), behavior=fs.readFileSync(mode,'utf8').trim();
if (args[0]==='image') {
  if (behavior==='image-missing') { console.error('Error: No such image: /private/host/path'); process.exit(1); }
  console.log(${JSON.stringify(imageId)}); process.exit(0);
}
if (args[0]==='inspect') {
  if (!fs.existsSync(state)) { console.error('No such container'); process.exit(1); }
  const current=JSON.parse(fs.readFileSync(state,'utf8'));
  if (/^[a-f0-9]{64}$/.test(args.at(-1)) && args.at(-1)!==current.Id) { console.error('No such container'); process.exit(1); }
  console.log(fs.readFileSync(state,'utf8')); process.exit(0);
}
if (args[0]==='create') {
  if (behavior==='create-error') { console.error('Error response from daemon: create failed /var/lib/docker'); process.exit(125); }
  const labels=Object.fromEntries(args.filter((x,i)=>args[i-1]==='--label').map(x=>{const n=x.indexOf('=');return[x.slice(0,n),x.slice(n+1)];}));
  const mount=args[args.indexOf('--mount')+1];
  const source=mount.split(',').find(part=>part.startsWith('src=')).slice(4);
  fs.writeFileSync(state, JSON.stringify({
    Id: 'd'.repeat(64),
    Config: { Labels: labels, User: '10001:10001' },
    Image: ${JSON.stringify(imageId)},
    State: { Running: false },
    HostConfig: {
      Tmpfs: { '/workspace': 'ro,noexec,nosuid,nodev,size=1m', '/runtime': 'ro,noexec,nosuid,nodev,size=1m' },
      ReadonlyRootfs: true, NetworkMode: 'none', Memory: 268435456, MemorySwap: 268435456,
      NanoCpus: 500000000, PidsLimit: 32, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'],
      Mounts: [{ Type: 'bind', Source: source, Target: '/input', ReadOnly: true }],
    },
    Mounts: [{ Destination: '/input', RW: false }],
  }));
  console.log('d'.repeat(64));
  if (behavior==='spawn-error') fs.chmodSync(process.argv[1], 0o000);
  process.exit(0);
}
if (args[0]==='rm') { fs.rmSync(state, { force: true }); process.exit(0); }
if (args[0]==='start') {
  if (behavior==='ok') { process.stdout.write(${JSON.stringify(JSON.stringify(validOutput))}); process.exit(0); }
  if (behavior==='genuine-verdict') { process.stderr.write('Native skill validation failed.\\n'); process.exit(1); }
  if (behavior==='wrong-name') { process.stdout.write(JSON.stringify({ ...${JSON.stringify(validOutput)}, name: 'other-skill' })); process.exit(0); }
  if (behavior==='docker-exit-125') { process.stderr.write('Error response from daemon: container start failed\\n'); process.exit(125); }
  if (behavior==='oom-exit-137') { process.exit(137); }
  if (behavior==='signal-kill') { process.kill(process.pid, 'SIGKILL'); }
  if (behavior==='exit-1-without-verdict') { process.stderr.write('Error [ERR_MODULE_NOT_FOUND]: /opt/evimed/secret\\n'); process.exit(1); }
  if (behavior==='exit-1-empty-stderr') { process.exit(1); }
  if (behavior==='exit-2-unavailable') { process.stderr.write('Native skill validation is unavailable.\\n'); process.exit(2); }
  if (behavior==='oversize-stdout') { process.stdout.write('x'.repeat(524289)); process.exit(0); }
  if (behavior==='oversize-stderr') { process.stderr.write('e'.repeat(8193)); process.exit(1); }
  if (behavior==='unparseable-stdout') { process.stdout.write('{"name":"truncated'); process.exit(0); }
  if (behavior==='unexpected-shape') { process.stdout.write(JSON.stringify({ ...${JSON.stringify(validOutput)}, resourceBase: { path: '/input' } })); process.exit(0); }
  if (behavior==='hang') { setInterval(() => { if (!fs.existsSync(state)) process.exit(1); }, 20); }
}
`, { mode: 0o700 });
  const config = { dataDir: root, runtimeContainerBin: binary, runtimeContainerImage: "trusted:fixture", runtimeContainerUser: "1000:1000" };
  const reference = { ownerHash: sha("alice"), kind: "imports", contentId: sha("skill-map"), expectedName: null };
  const directory = skillValidationRoot(config, reference);
  await fs.mkdir(path.join(directory, "bundle"), { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(directory, "bundle/SKILL.md"), "---\nname: imported-review\ndescription: Review the evidence\n---\n# Review\nUse evidence.\n", { mode: 0o400 });
  const controller = createSkillValidationController(config, { availableMemory: async () => 2 * 1024 ** 3, ...hooks });
  const libraryRoot = path.join(root, ".openscience", "skill-library");
  const artifacts = new SkillLibraryArtifacts({
    root: libraryRoot,
    minFreeBytes: 0,
    parseSkill: async (absolute, options) => {
      const parts = path.relative(libraryRoot, absolute).split(path.sep);
      return controller.validate({ ownerHash: parts[0], kind: parts[1], contentId: parts[2], expectedName: options?.expectedName ?? null }, options?.signal);
    },
  });
  t.after(async () => {
    await fs.chmod(binary, 0o700).catch(() => {});
    await fs.rm(state, { force: true }).catch(() => {});
    await controller.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { root, config, reference, directory, state, mode, binary, controller, artifacts };
}

test("every skill validator infrastructure failure kind maps to 503 product_state_unavailable while genuine invalid-format verdicts map to 400 and valid skills pass", async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "skill-artifacts-prop-")));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const infraKinds = [
    "validator_missing",
    "spawn_enoent",
    "spawn_eacces",
    "docker_daemon_error",
    "timeout_http_504",
    "timeout_etimedout",
    "non_zero_exit_137",
    "non_zero_exit_without_verdict",
    "oversize_output",
    "unparseable_json",
    "null_result",
    "missing_name_result",
    "image_missing",
    "memory_probe_failed",
    "controller_unavailable",
    "controller_payload_invalid_400",
    "controller_request_too_large_413",
    "controller_content_type_415",
    "controller_cancelled_tombstone_409",
    "abort_error",
    "discovery_incomplete",
    "unknown_error",
  ];

  const genuineKinds = [
    "http_400_contract_invalid",
    "personal_skill_bundle_invalid",
    "personal_skill_identity_invalid",
    "personal_skill_resource_limit",
    "personal_skill_resource_type",
    "personal_skill_root_invalid",
    "personal_skill_root_link",
  ];

  /** @param {string} kind @param {string} secret */
  const buildInfraFailure = (kind, secret) => {
    switch (kind) {
      case "spawn_enoent": return Object.assign(new Error(`spawn docker ENOENT ${secret}`), { code: "ENOENT" });
      case "spawn_eacces": return Object.assign(new Error(`spawn docker EACCES ${secret}`), { code: "EACCES" });
      case "docker_daemon_error": return new Error(`Error response from daemon: ${secret}`);
      case "timeout_http_504": return new HttpError(504, "runtime_controller_timeout", `Timed out: ${secret}`);
      case "timeout_etimedout": return Object.assign(new Error(`spawnSync docker ETIMEDOUT ${secret}`), { code: "ETIMEDOUT" });
      case "non_zero_exit_137": return Object.assign(new Error(`Command failed exit 137 ${secret}`), { status: 137 });
      case "non_zero_exit_without_verdict": return new Error(`process exited 1: ${secret}`);
      case "oversize_output": return new HttpError(503, "runtime_controller_response_too_large", `Too large: ${secret}`);
      case "unparseable_json": return new SyntaxError(`Unexpected token in ${secret}`);
      case "image_missing": return new HttpError(503, "product_state_unavailable", `Missing image ${secret}`);
      case "memory_probe_failed": return new Error(`availableMemory failed: ${secret}`);
      case "controller_unavailable": return new HttpError(503, "runtime_controller_unavailable", `Socket missing ${secret}`);
      case "controller_payload_invalid_400": return new HttpError(400, "runtime_controller_payload_invalid", `Bad controller payload ${secret}`);
      case "controller_request_too_large_413": return new HttpError(413, "runtime_controller_request_too_large", `Payload large ${secret}`);
      case "controller_content_type_415": return new HttpError(415, "runtime_controller_content_type_invalid", `Wrong header ${secret}`);
      case "controller_cancelled_tombstone_409": return new HttpError(409, "product_state_unavailable", `Cancelled tombstone ${secret}`);
      case "abort_error": return new DOMException(`Aborted ${secret}`, "AbortError");
      case "discovery_incomplete": return new Error("personal_skill_discovery_incomplete");
      default: return new Error(`Unexpected validator failure: ${secret}`);
    }
  };

  let infraChecked = 0;
  await fc.assert(fc.asyncProperty(
    fc.constantFrom(...infraKinds),
    fc.string({ minLength: 8, maxLength: 40 }).map(s => `/private/secret/${s.replaceAll(/\s+/g, "_")}`),
    async (kind, secret) => {
      infraChecked += 1;
      const parseSkill = kind === "validator_missing"
        ? null
        : kind === "null_result"
          ? async () => null
          : kind === "missing_name_result"
            ? async () => ({ description: secret })
            : async () => { throw buildInfraFailure(kind, secret); };
      const artifacts = new SkillLibraryArtifacts({ root, parseSkill, minFreeBytes: 0 });
      await assert.rejects(artifacts.parse(root, {}), error => {
        assert.ok(error instanceof HttpError, `${kind}: expected HttpError`);
        assert.equal(error.status, 503, `${kind}: infrastructure failure must map to 503, never 400 (got ${error.status})`);
        assert.equal(error.code, "product_state_unavailable", `${kind}: expected product_state_unavailable`);
        assert.equal(error.message, "Native skill validation is unavailable.");
        assert.ok(!error.message.includes(secret), `${kind}: fixed public message must never leak private diagnostics`);
        return true;
      });
    },
  ), { numRuns: 100 });
  assert.ok(infraChecked >= 100);

  let genuineChecked = 0;
  await fc.assert(fc.asyncProperty(
    fc.constantFrom(...genuineKinds),
    fc.string({ minLength: 8, maxLength: 40 }).map(s => `/imported/user-text/${s.replaceAll(/\s+/g, "_")}`),
    async (kind, secret) => {
      genuineChecked += 1;
      const errorToThrow = kind === "http_400_contract_invalid"
        ? new HttpError(400, "extension_contract_invalid", `Malformed input: ${secret}`)
        : new Error(kind);
      const artifacts = new SkillLibraryArtifacts({ root, parseSkill: async () => { throw errorToThrow; }, minFreeBytes: 0 });
      await assert.rejects(artifacts.parse(root, {}), error => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.status, 400, `${kind}: genuine invalid format verdict must map to 400`);
        assert.equal(error.code, "extension_contract_invalid");
        assert.equal(error.message, "The native skill format is invalid.");
        assert.ok(!error.message.includes(secret), `${kind}: fixed public message must never leak imported text or paths`);
        return true;
      });
    },
  ), { numRuns: 50 });
  assert.ok(genuineChecked >= 50);

  // Real parsePersonalSkill control: genuine malformed YAML -> 400; valid SKILL.md -> passes.
  const realArtifacts = new SkillLibraryArtifacts({ root, parseSkill: parsePersonalSkill, minFreeBytes: 0 });
  const badDir = path.join(root, "bad-skill");
  await fs.mkdir(path.join(badDir, "bundle"), { recursive: true });
  await fs.writeFile(path.join(badDir, "bundle", "SKILL.md"), "---\nname: [broken-secret-token\ndescription: bad\n---\nbody\n");
  await assert.rejects(realArtifacts.parse(badDir, {}), error => {
    assert.equal(error.status, 400);
    assert.equal(error.code, "extension_contract_invalid");
    assert.equal(error.message, "The native skill format is invalid.");
    assert.ok(!error.message.includes("broken-secret-token"));
    return true;
  });

  const goodDir = path.join(root, "good-skill");
  const expectedName = `personal-${"1".repeat(16)}-${"2".repeat(32)}`;
  await fs.mkdir(path.join(goodDir, expectedName), { recursive: true });
  await fs.writeFile(path.join(goodDir, expectedName, "SKILL.md"), `---\nname: ${expectedName}\ndescription: Valid skill\n---\nFollow evidence.\n`);
  const parsed = await realArtifacts.parse(goodDir, { expectedName });
  assert.equal(parsed.name, expectedName);
  assert.equal(parsed.description, "Valid skill");
  assert.equal(parsed.instructions, "Follow evidence.");
});

test("container controller maps every Docker, spawn, timeout, non-verdict exit, memory-probe and output failure to 503 while preserving 400 for genuine verdicts and passing valid skills", async t => {
  const f = await controllerFixture(t);

  // Positive control: valid skill passes through controller -> SkillLibraryArtifacts.parse.
  assert.deepEqual(await f.artifacts.parse(f.directory, {}), validOutput);

  // Every container/Docker infrastructure failure kind maps to 503 (never 400) through SkillLibraryArtifacts.parse.
  const containerInfraModes = [
    "image-missing",
    "create-error",
    "docker-exit-125",
    "oom-exit-137",
    "signal-kill",
    "exit-1-without-verdict",
    "exit-1-empty-stderr",
    "exit-2-unavailable",
    "oversize-stdout",
    "oversize-stderr",
    "unparseable-stdout",
    "unexpected-shape",
  ];
  for (const mode of containerInfraModes) {
    // image-missing exercises uncached imagePromise + recovery; create-error intentionally locks uncertain capacity.
    const current = mode === "image-missing" || mode === "create-error" ? await controllerFixture(t) : f;
    await fs.writeFile(current.mode, mode);
    await assert.rejects(current.artifacts.parse(current.directory, {}), error => {
      assert.equal(error.status, 503, `${mode}: expected 503, got ${error.status} (${error.code}: ${error.message})`);
      assert.equal(error.code, "product_state_unavailable", `${mode}: expected product_state_unavailable`);
      assert.equal(error.message, "Native skill validation is unavailable.");
      return true;
    });
    if (mode === "image-missing") {
      // Recovery control: once the image is inspectable again, the same controller succeeds.
      await fs.writeFile(current.mode, "ok");
      assert.deepEqual(await current.artifacts.parse(current.directory, {}), validOutput);
    }
  }

  // Spawn error when starting the created container maps to 503 (never 400).
  const spawnCase = await controllerFixture(t);
  await fs.writeFile(spawnCase.mode, "spawn-error");
  await assert.rejects(spawnCase.artifacts.parse(spawnCase.directory, {}), error => {
    assert.equal(error.status, 503);
    assert.equal(error.code, "product_state_unavailable");
    assert.equal(error.message, "Native skill validation is unavailable.");
    return true;
  });

  // Host memory probe failure (e.g. fixture docker run ETIMEDOUT) maps to 503 (never 400).
  const memFail = await controllerFixture(t, {
    availableMemory: async () => { throw Object.assign(new Error("spawnSync docker ETIMEDOUT"), { code: "ETIMEDOUT" }); },
  });
  await assert.rejects(memFail.controller.validate(memFail.reference), { status: 503, code: "product_state_unavailable" });
  await assert.rejects(memFail.artifacts.parse(memFail.directory, {}), { status: 503, code: "product_state_unavailable", message: "Native skill validation is unavailable." });

  // Timeout maps to 504 product_state_unavailable in controller and 503 product_state_unavailable in SkillLibraryArtifacts.parse.
  let expire;
  const timedOut = await controllerFixture(t, { setTimer: callback => { expire = callback; return /** @type {any} */ (1); }, clearTimer: () => {} });
  await fs.writeFile(timedOut.mode, "hang");
  const pendingController = timedOut.controller.validate(timedOut.reference).catch(error => error);
  for (let i = 0; i < 100 && !expire; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(expire, "validation deadline timer should be armed");
  expire();
  const controllerTimeout = await pendingController;
  assert.equal(controllerTimeout.status, 504);
  assert.equal(controllerTimeout.code, "product_state_unavailable");

  expire = null;
  const pendingArtifacts = timedOut.artifacts.parse(timedOut.directory, {}).catch(error => error);
  for (let i = 0; i < 100 && !expire; i++) await new Promise(resolve => setTimeout(resolve, 10));
  expire();
  const artifactsTimeout = await pendingArtifacts;
  assert.equal(artifactsTimeout.status, 503);
  assert.equal(artifactsTimeout.code, "product_state_unavailable");
  assert.equal(artifactsTimeout.message, "Native skill validation is unavailable.");

  // Genuine validator verdict (exit 1 + empty stdout + exact fixed stderr verdict) maps to 400 extension_contract_invalid.
  await fs.writeFile(f.mode, "genuine-verdict");
  await assert.rejects(f.controller.validate(f.reference), { status: 400, code: "extension_contract_invalid" });
  await assert.rejects(f.artifacts.parse(f.directory, {}), {
    status: 400,
    code: "extension_contract_invalid",
    message: "The native skill format is invalid.",
  });

  // Genuine expectedName mismatch on a prepared package maps to 400 extension_contract_invalid.
  const nativeName = `personal-${"b".repeat(16)}-${"c".repeat(32)}`;
  const skillText = `---\nname: ${nativeName}\ndescription: review\n---\nbody`;
  const contentId = sha(canonicalJson({ file: skillText, resources: [] }));
  const pkgRef = { ...f.reference, kind: "packages", contentId, expectedName: nativeName };
  const pkgDir = skillValidationRoot(f.config, pkgRef);
  await fs.mkdir(path.join(pkgDir, nativeName), { recursive: true });
  await fs.writeFile(path.join(pkgDir, nativeName, "SKILL.md"), skillText);
  await fs.writeFile(path.join(pkgDir, "manifest.json"), `${canonicalJson({ schemaVersion: 1, nativeName, digest: `sha256:${contentId}`, resources: [] })}\n`);
  await fs.writeFile(f.mode, "wrong-name");
  await assert.rejects(f.artifacts.parse(pkgDir, { expectedName: nativeName }), {
    status: 400,
    code: "extension_contract_invalid",
    message: "The native skill format is invalid.",
  });

  // Final positive control after all failure modes: valid skill still passes cleanly.
  await fs.writeFile(f.mode, "ok");
  assert.deepEqual(await f.artifacts.parse(f.directory, {}), validOutput);
});

test("validate-personal-skill.mjs distinguishes invalid reference verdict (exit 1) from missing runtime seed infrastructure failure (exit 2)", () => {
  const script = new URL("../../../scripts/runtime/validate-personal-skill.mjs", import.meta.url).pathname;
  const badRef = spawnSync(process.execPath, [script, "not-a-valid-native-name"], { encoding: "utf8", timeout: 5000 });
  assert.equal(badRef.status, 1);
  assert.equal(badRef.stdout, "");
  assert.equal(badRef.stderr, "Native skill validation failed.\n");

  const missingSeed = spawnSync(process.execPath, [script, ""], { encoding: "utf8", timeout: 5000 });
  // On a host without the sealed runtime image seed, bootstrap fails as unavailable (exit 2), never a malformed skill (exit 1).
  assert.equal(missingSeed.status, 2);
  assert.equal(missingSeed.stdout, "");
  assert.equal(missingSeed.stderr, "Native skill validation is unavailable.\n");
});
