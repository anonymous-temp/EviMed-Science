// Every awaited preparation between `capsule_methods` and `memory_gateway_plan` must be named in the startup log
// (2026-12-16: production starts stalled 104-122 s inside this unobserved gap and timed out at 120 s with no step name).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RuntimeManager } from "../src/runtimeManager.mjs";

const IMAGE = "sha256:" + "a".repeat(64);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeProject(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "runtime-startup-steps-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const rootDir = path.join(root, "project");
  const workspaceDir = path.join(rootDir, "workspace");
  const runtimeDir = path.join(rootDir, "runtime");
  const metaDir = path.join(rootDir, "meta");
  await Promise.all([workspaceDir, runtimeDir, metaDir].map((dir) => mkdir(dir, { recursive: true })));
  return { root, project: { id: "paper1", userId: "alice", rootDir, workspaceDir, runtimeDir, metaDir } };
}

async function readStartupSteps(project) {
  const raw = await readFile(path.join(project.metaDir, "runtime.jsonl"), "utf8");
  return raw.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.event === "startup_step");
}

async function captureStartupStderr(operation) {
  const lines = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    for (const line of text.split("\n")) {
      if (line.startsWith("runtime startup ")) lines.push(line);
    }
    return original(chunk, ...rest);
  };
  try { await operation(); return lines; }
  finally { process.stderr.write = original; }
}

function parseStderrEntries(lines, project) {
  const prefix = `runtime startup ${project.userId}/${project.id}: `;
  return lines.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)));
}

test("every preparation between capsule_methods and memory_gateway_plan reports its step name and elapsed time in order", async (t) => {
  const { root, project } = await makeProject(t);
  const manager = new RuntimeManager({ runtimeProvider: "docker", runtimeMode: "kernel", dataDir: root, memoryEngineEnabled: true });
  manager.syncCapsuleMethods = async () => ({ count: 0 });

  const preparedPersonal = {
    identity: { baseRuntimeImageDigest: IMAGE },
    reference: { ownerHash: "o1", projectId: project.id, generationHash: "g_new" },
    pins: [{ skillId: "review", revision: 2, digest: "sha256:" + "b".repeat(64) }],
  };
  const resolvedComposite = {
    identity: { baseRuntimeImageDigest: IMAGE },
    projection: {
      plugins: [{ extensionId: "installed-fixture" }],
      personal: { reference: { ownerHash: "o1", projectId: project.id, generationHash: "g_old" }, pins: [{ skillId: "review", revision: 1, digest: "sha256:" + "c".repeat(64) }] },
    },
  };
  const rebasedComposite = {
    identity: { baseRuntimeImageDigest: IMAGE },
    projection: {
      plugins: [{ extensionId: "installed-fixture" }],
      personal: { reference: preparedPersonal.reference, pins: preparedPersonal.pins },
    },
  };
  const verifiedPersonal = { ...preparedPersonal, verified: true };

  manager.personalSkillGenerations = {
    prepareForRuntime: async () => { await sleep(25); return preparedPersonal; },
  };
  manager.extensionGenerationResolver = async () => { await sleep(15); return resolvedComposite; };
  manager.prepareGeneration = async () => { await sleep(15); return { joined: true }; };
  manager.rebasePersonalComposite = async (_project, candidate, options) => {
    assert.equal(candidate, preparedPersonal);
    assert.deepEqual(options, { whenUnchanged: true });
    await sleep(25);
    return rebasedComposite;
  };
  manager.verifyPersonalSkillGeneration = async (_project, reference, expectedImage) => {
    assert.deepEqual(reference, preparedPersonal.reference);
    assert.equal(expectedImage, IMAGE);
    await sleep(25);
    return verifiedPersonal;
  };

  const boundary = new Error("Stop before container or kernel startup");
  let planInput = null;
  manager.provider = {
    preflight: async () => {},
    prepare: async (_project, input) => { planInput = input; throw boundary; },
  };

  const stderrLines = await captureStartupStderr(async () => {
    await assert.rejects(manager.startKernel(project), (error) => error === boundary);
  });

  const ledgerSteps = await readStartupSteps(project);
  const stderrSteps = parseStderrEntries(stderrLines, project);
  const expectedOrder = [
    "provider_preflight",
    "capsule_methods",
    "personal_skills",
    "extension_generation",
    "composite_rebase",
    "personal_skills_verify",
    "memory_gateway_plan",
    "provider_prepare",
  ];
  assert.deepEqual(ledgerSteps.map((row) => row.step), expectedOrder);
  assert.deepEqual(stderrSteps.map((row) => row.step), expectedOrder);

  const startupId = ledgerSteps[0].startupId;
  assert.ok(typeof startupId === "string" && startupId.startsWith("startup_"));
  for (const stepName of ["personal_skills", "extension_generation", "composite_rebase", "personal_skills_verify"]) {
    const row = ledgerSteps.find((entry) => entry.step === stepName);
    assert.ok(row, `missing step ${stepName}`);
    assert.equal(row.code, null, `${stepName} succeeded with code null`);
    assert.equal(row.startupId, startupId);
    assert.ok(row.elapsedMs >= 15, `${stepName} elapsedMs should reflect the slow preparation (got ${row.elapsedMs})`);
  }
  assert.equal(planInput.extensionGeneration, rebasedComposite);
  assert.equal(planInput.personalSkillGeneration, verifiedPersonal);
});

test("counterexample: a failing preparation still falls back and records its step with its error code", async (t) => {
  const cases = [
    {
      label: "personal_skills throws",
      step: "personal_skills",
      code: "personal_ledger_timeout",
      setup(manager) {
        manager.personalSkillGenerations = {
          prepareForRuntime: async () => { throw Object.assign(new Error("ledger stalled"), { code: "personal_ledger_timeout" }); },
        };
      },
      assertOutcome(planInput) {
        assert.equal(planInput.personalSkillGeneration, null);
        assert.equal(planInput.extensionGeneration, null);
      },
    },
    {
      label: "extension_generation resolver throws",
      step: "extension_generation",
      code: "extension_resolver_timeout",
      setup(manager) {
        manager.extensionGenerationResolver = async () => { throw Object.assign(new Error("resolver stalled"), { code: "extension_resolver_timeout" }); };
      },
      assertOutcome(planInput) {
        assert.equal(planInput.extensionGeneration, null);
      },
    },
    {
      label: "extension_generation prepareGeneration throws",
      step: "extension_generation",
      code: "extension_prepare_failed",
      setup(manager) {
        manager.extensionGenerationResolver = async () => ({ identity: { baseRuntimeImageDigest: IMAGE }, projection: { plugins: [], personal: { reference: null, pins: [] } } });
        manager.prepareGeneration = async () => { throw Object.assign(new Error("prepare failed"), { code: "extension_prepare_failed" }); };
      },
      assertOutcome(planInput) {
        assert.equal(planInput.extensionGeneration, null);
      },
    },
    {
      label: "composite_rebase throws",
      step: "composite_rebase",
      code: "composite_rebase_conflict",
      setup(manager) {
        const personal = { identity: { baseRuntimeImageDigest: IMAGE }, reference: null, pins: [{ skillId: "review", revision: 1, digest: "sha256:" + "d".repeat(64) }] };
        manager.personalSkillGenerations = { prepareForRuntime: async () => personal };
        manager.extensionGenerationResolver = async () => null;
        manager.rebasePersonalComposite = async () => { throw Object.assign(new Error("rebase conflict"), { code: "composite_rebase_conflict" }); };
      },
      assertOutcome(planInput, manager, project) {
        assert.equal(planInput.extensionGeneration, null);
        assert.notEqual(planInput.personalSkillGeneration, null);
        assert.equal(manager.lastStartFindings.get(manager.key(project))?.code, "extension_composite_rebase_failed");
      },
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.label, async (sub) => {
      const { root, project } = await makeProject(sub);
      const manager = new RuntimeManager({ runtimeProvider: "docker", runtimeMode: "kernel", dataDir: root, memoryEngineEnabled: true });
      manager.syncCapsuleMethods = async () => ({ count: 0 });
      scenario.setup(manager);

      const boundary = new Error("Stop before container or kernel startup");
      let planInput = null;
      manager.provider = {
        preflight: async () => {},
        prepare: async (_project, input) => { planInput = input; throw boundary; },
      };

      const stderrLines = await captureStartupStderr(async () => {
        await assert.rejects(manager.startKernel(project), (error) => error === boundary);
      });

      assert.ok(planInput, "start must proceed through its fallback to provider_prepare");
      scenario.assertOutcome(planInput, manager, project);

      const steps = await readStartupSteps(project);
      const failed = steps.find((row) => row.step === scenario.step);
      assert.ok(failed, `expected recorded step ${scenario.step}`);
      assert.equal(failed.code, scenario.code);
      assert.ok(steps.findIndex((row) => row.step === "capsule_methods") < steps.findIndex((row) => row.step === scenario.step));
      assert.ok(steps.findIndex((row) => row.step === scenario.step) < steps.findIndex((row) => row.step === "memory_gateway_plan"));

      const stderrEntries = parseStderrEntries(stderrLines, project);
      assert.equal(stderrEntries.find((entry) => entry.step === scenario.step)?.code, scenario.code);
    });
  }

  await t.test("personal_skills_verify failure still fails closed and records its error code", async (sub) => {
    const { root, project } = await makeProject(sub);
    const manager = new RuntimeManager({ runtimeProvider: "docker", runtimeMode: "kernel", dataDir: root, memoryEngineEnabled: true });
    manager.syncCapsuleMethods = async () => ({ count: 0 });
    manager.extensionGenerationOverrides.set(manager.key(project), {
      identity: { baseRuntimeImageDigest: IMAGE },
      projection: { plugins: [], personal: { reference: { ownerHash: "o1", projectId: project.id, generationHash: "g_bad" }, pins: [] } },
    });
    manager.verifyPersonalSkillGeneration = async () => {
      throw Object.assign(new Error("manifest tampered"), { code: "extension_contract_invalid" });
    };
    let prepared = false;
    manager.provider = {
      preflight: async () => {},
      prepare: async () => { prepared = true; },
    };
    await assert.rejects(manager.startKernel(project), { code: "extension_contract_invalid" });
    assert.equal(prepared, false);
    const steps = await readStartupSteps(project);
    assert.deepEqual(steps.map((row) => row.step), ["provider_preflight", "capsule_methods", "personal_skills_verify"]);
    assert.equal(steps.at(-1).code, "extension_contract_invalid");
  });
});

test("positive control: an ordinary start with no personal skills or extensions lists the steps in order", async (t) => {
  for (const [label, wired, expectedSteps] of [
    ["no preparation hooks wired", false, ["provider_preflight", "capsule_methods", "memory_gateway_plan", "provider_prepare"]],
    ["hooks wired and returning null", true, ["provider_preflight", "capsule_methods", "personal_skills", "extension_generation", "memory_gateway_plan", "provider_prepare"]],
  ]) {
    await t.test(label, async (sub) => {
      const { root, project } = await makeProject(sub);
      const manager = new RuntimeManager({ runtimeProvider: "docker", runtimeMode: "kernel", dataDir: root, memoryEngineEnabled: true });
      manager.syncCapsuleMethods = async () => ({ count: 0 });
      if (wired) {
        manager.personalSkillGenerations = { prepareForRuntime: async () => null };
        manager.extensionGenerationResolver = async () => null;
        manager.rebasePersonalComposite = async () => null;
      }
      const boundary = new Error("Stop before container or kernel startup");
      let planInput = null;
      manager.provider = {
        preflight: async () => {},
        prepare: async (_project, input) => { planInput = input; throw boundary; },
      };
      await assert.rejects(manager.startKernel(project), (error) => error === boundary);
      const steps = await readStartupSteps(project);
      assert.deepEqual(steps.map((row) => row.step), expectedSteps);
      for (const row of steps.slice(0, -1)) {
        assert.equal(row.code, null, `${row.step} should succeed cleanly`);
      }
      assert.equal(planInput.personalSkillGeneration, null);
      assert.equal(planInput.extensionGeneration, null);
    });
  }
});
