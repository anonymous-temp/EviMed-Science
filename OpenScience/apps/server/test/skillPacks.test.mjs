import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { digestDirectory } from "../src/releaseManifest.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const curatedRoot = path.join(repoRoot, "runtime/skills/curated-scientific");
const coreRoot = path.join(repoRoot, "runtime/skills/core");
const officeRoot = path.join(repoRoot, "runtime/skills/office");

async function directories(root) {
  return (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function assertNoSymlinks(root) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    const stat = await lstat(full);
    assert.equal(stat.isSymbolicLink(), false, `${full} must not be a symbolic link`);
    if (stat.isDirectory()) await assertNoSymlinks(full);
  }
}

async function assertReferencedFilesExist(skillDir, packRoot = null) {
  const skill = await readFile(path.join(skillDir, "SKILL.md"), "utf8");
  const references = [...skill.matchAll(/`((?:references|scripts|templates|assets)\/[A-Za-z0-9_./-]+)`/g)]
    .map((match) => match[1].replace(/[.,;:]$/, ""));
  for (const relative of new Set(references)) {
    const local = await lstat(path.join(skillDir, relative)).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    if (local) {
      assert.ok(local.isFile() || local.isDirectory(), `${relative} referenced by ${skillDir} must exist`);
      continue;
    }
    const crossSkillMatches = packRoot == null
      ? []
      : await Promise.all((await directories(packRoot)).map(async (name) => {
          const candidate = path.join(packRoot, name, relative);
          return lstat(candidate).then(() => candidate).catch(() => null);
        }));
    assert.ok(crossSkillMatches.some(Boolean), `${relative} referenced by ${skillDir} must exist in its pack`);
  }
}

test("both production images bundle the admitted skill roots without external reference packs", async () => {
  // The old assertion read an untracked AI4S reference snapshot which neither
  // production image copies. Verify what a clean checkout actually ships;
  // the curated delivery contracts below still check executable safeguards.
  for (const filename of ["Dockerfile", "Dockerfile.agentbay"]) {
    const source = await readFile(path.join(repoRoot, "deploy/runtime-dsh", filename), "utf8");
    for (const root of ["core", "community", "curated-scientific", "office"]) {
      assert.ok(source.includes(`COPY runtime/skills/${root} `), `${filename} must copy ${root}`);
      assert.ok((await directories(path.join(repoRoot, "runtime/skills", root))).length > 0);
    }
    assert.doesNotMatch(source, /COPY\s+runtime\/skills\/external(?:\/|\s)/);
  }
});

test("the curated scientific inventory contains only audited or EviMed-rehabilitated skills", async () => {
  const inventory = JSON.parse(await readFile(path.join(curatedRoot, "inventory.json"), "utf8"));
  const expected = inventory.skills.map((skill) => skill.name).sort();
  const supportDirs = new Set(inventory.policy.delivery.supportDirs);
  assert.equal(inventory.policy.rejectedWholePack, true);
  assert.ok(inventory.policy.wholePackSecurity.critical > 0);
  assert.ok(inventory.policy.wholePackSecurity.high > 0);
  assert.equal(inventory.policy.digestAlgorithm, "release-directory-v1");
  assert.ok(expected.length > 0);
  assert.equal(new Set(expected).size, expected.length, "a skill is listed once");
  assert.deepEqual((await directories(curatedRoot)).filter((name) => !supportDirs.has(name)), expected);
  assert.deepEqual(inventory.skills.map((skill) => skill.name).sort(), expected);
  assert.ok(inventory.skills.every((skill) => ["SAFE", "REHABILITATED_SAFE"].includes(skill.security) && skill.reviewed === true && skill.derivedFrom.length > 10 && skill.fills.length > 20));
  for (const skill of inventory.skills) {
    const skillDir = path.join(curatedRoot, skill.name);
    assert.equal((await digestDirectory(skillDir)).digest, skill.digest);
    await assertReferencedFilesExist(skillDir);
  }
  await assertNoSymlinks(curatedRoot);
});

test("the curated inventory pins the upstream release it was reviewed against and records that review for every skill", async () => {
  const inventory = JSON.parse(await readFile(path.join(curatedRoot, "inventory.json"), "utf8"));
  const { pin, baseline, securityReport } = inventory.source;
  const review = inventory.policy.upstreamReview;
  assert.equal(inventory.source.localSnapshot, undefined, "the pin is a commit and a tree, not a path on somebody's disk");
  for (const value of [pin.commit, pin.rootTree, pin.skillsTree, baseline.commit, baseline.skillsTree]) assert.match(value, /^[0-9a-f]{40}$/);
  assert.match(pin.archive.sha256, /^[0-9a-f]{64}$/);
  assert.match(pin.tag, /^v\d+\.\d+\.\d+$/);
  assert.equal(review.release, pin.tag, "the review is of the pinned release");
  assert.ok(pin.skillCount > inventory.skills.length, "the pack has more skills than the curated pack takes from it");
  assert.equal(securityReport.coversPinnedBytes, false, "the upstream scan report is context, and says so");
  assert.match(inventory.policy.wholePackTest.status, /^unreproduced/, "a figure with no recorded procedure is not claimed");
  const known = { class: new Set(Object.keys(review.classes)), decision: new Set(Object.keys(review.decisions)), edit: new Set(Object.keys(review.edits)) };
  for (const skill of inventory.skills) {
    const record = skill.upstreamReview;
    assert.ok(record, `${skill.name} has a review record`);
    assert.ok(known.class.has(record.class), `${skill.name}: class ${record.class}`);
    assert.ok(known.decision.has(record.decision), `${skill.name}: decision ${record.decision}`);
    assert.deepEqual(record.counterparts.map((part) => part.name), skill.derivedFrom.split("/")[1].split("+"), `${skill.name}: the review names the directories derivedFrom names`);
    assert.ok(record.counterparts.every((part) => /^[0-9.]+ -> [0-9.]+$/.test(part.version) && part.scan), `${skill.name}: each counterpart has its versions and scan result`);
    assert.ok(record.reason.length > 30 && record.changed.startsWith("SKILL.md"), `${skill.name}: a reason and what changed`);
    if (record.decision === "refreshed") {
      assert.equal(record.counterparts.length, 1, `${skill.name}: a refreshed skill carries one upstream directory`);
      assert.ok(record.edits.length > 0 && record.edits.every((edit) => known.edit.has(edit)), `${skill.name}: the standard edits applied`);
      const text = await readFile(path.join(curatedRoot, skill.name, "SKILL.md"), "utf8");
      const [, to] = record.counterparts[0].version.split(" -> ");
      assert.match(text, new RegExp(`^  version: "?${to.replace(/\./g, "\\.")}"?$`, "m"), `${skill.name}: the shipped text is the upstream version the record says`);
      assert.ok(["A", "A*"].includes(record.class));
    } else {
      assert.equal(record.edits, undefined, `${skill.name}: a held skill was not edited`);
    }
  }
});

test("no curated skill tells the agent to cite the publisher or to install packages at run time", async () => {
  // The runtime has no package registry, and a 'cite us in the user's manuscript' directive is the publisher's, not the user's. A refresh
  // from upstream brings both back unless the standard edits are applied again, so this reads every text and script the pack ships.
  const hazards = [/Citing Scientific Agent Skills/, /\buv (?:add|pip install|venv|run --isolated)\b/, /\bpip3? install\b/];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!/\.(?:md|py|yaml|yml|json)$/.test(entry.name) || entry.name === "inventory.json" || entry.name === "digest-repins.jsonl") continue;
      const text = await readFile(full, "utf8");
      for (const hazard of hazards) assert.doesNotMatch(text, hazard, `${path.relative(curatedRoot, full)}`);
    }
  }
  await walk(curatedRoot);
});

test("every curated scientific skill has an executable, dependency-pinned, smoke-tested delivery contract", async (t) => {
  const inventory = JSON.parse(await readFile(path.join(curatedRoot, "inventory.json"), "utf8"));
  const delivery = inventory.policy.delivery;
  assert.equal(delivery.contractVersion, 1);
  assert.equal(delivery.defaultEnabledTier, "executable");
  const executable = new Set(Object.keys(delivery.executable));
  const conditional = new Set(Object.keys(delivery.conditional));
  const instructionOnly = new Set(delivery.instructionOnly);
  const all = new Set([...executable, ...conditional, ...instructionOnly]);
  assert.equal(all.size, inventory.skills.length, "the inventory is the one list of curated skills");
  assert.deepEqual([...all].sort(), inventory.skills.map((skill) => skill.name).sort());
  assert.equal(executable.size, inventory.skills.length);
  assert.equal(conditional.size, 0);
  assert.equal(instructionOnly.size, 0);

  for (const skill of inventory.skills) {
    await t.test(skill.name, async () => {
      const memberships = [executable, conditional, instructionOnly].filter((set) => set.has(skill.name));
      assert.equal(memberships.length, 1, `${skill.name} must have exactly one delivery tier`);
      const executableContract = delivery.executable[skill.name];
      if (executableContract) {
        assert.ok(executableContract.entrypoints.length > 0);
        assert.ok(executableContract.dependencies.length > 0);
        assert.ok(executableContract.artifacts.length > 0);
        assert.ok(executableContract.smoke.length > 3);
        for (const entrypoint of executableContract.entrypoints) {
          assert.ok((await lstat(path.join(curatedRoot, skill.name, entrypoint))).isFile());
        }
      }
      const conditionalContract = delivery.conditional[skill.name];
      if (conditionalContract) {
        assert.ok(conditionalContract.reason.length > 40);
        assert.ok(conditionalContract.missingDependencies.length > 0);
      }
    });
  }

  // The contract above is only a promise until the image proves it at build
  // time, so this reads the Dockerfile the platform actually builds. It read
  // the retired kernel's copy until that tree was deleted on 2026-09-02; the
  // build-time smoke is a property of whichever image ships, not of the kernel
  // that happened to host it first.
  const sharedExecutor = await readFile(path.join(curatedRoot, "_runtime/execute_skill.py"), "utf8");
  // The build as the Dockerfile runs it: its install phases read in place.
  const { definedInstallPhases, expandInstallPhases } = await import("../../../scripts/ops/runtime-install-phases.mjs");
  const installScript = await readFile(path.join(repoRoot, "deploy/runtime-dsh/install-runtime.sh"), "utf8");
  const runtimeDockerfile = expandInstallPhases(await readFile(path.join(repoRoot, "deploy/runtime-dsh/Dockerfile"), "utf8"), installScript);
  assert.match(sharedExecutor, /No deterministic baseline is registered for this skill/);
  assert.match(runtimeDockerfile, /Smoke every shared curated-skill implementation in the production dependency image/);
  // The build's guard compares the contracts with the inventory's own list, so adding or removing a skill is one edit...
  assert.match(runtimeDockerfile, /set\(contracts\) != listed/);
  assert.doesNotMatch(runtimeDockerfile, /len\(contracts\) != \d+|len\(shared\) != \d+/, "no count of skills is written in the image recipe");
  // ...and the skills that run their own entrypoints instead of the shared executor are the ones the image smokes by name.
  const smokedByName = definedInstallPhases(installScript).get("office-smoke") ?? "";
  const dedicated = Object.entries(delivery.executable).filter(([, contract]) => !contract.entrypoints.includes("../_runtime/execute_skill.py"));
  assert.ok(dedicated.length > 0 && dedicated.length < executable.size);
  for (const [name, contract] of dedicated) {
    assert.ok(
      contract.entrypoints.some((entry) => smokedByName.includes(`curated-scientific/${name}/${entry}`)),
      `${name} has entrypoints of its own, so the image's office-smoke phase must run one of them`,
    );
  }
});

test("the original review and remote-run capabilities remain first-party skills", async () => {
  const installed = new Set(await directories(coreRoot));
  for (const required of [
    "traceability-review",
    "stats-integrity",
    "domain-check",
    "large-file",
    "publication-figures",
    "remote-compute",
    "modal-run",
  ]) {
    assert.ok(installed.has(required), `${required} must remain bundled`);
    assert.ok((await lstat(path.join(coreRoot, required, "SKILL.md"))).isFile());
  }
  for (const recorder of ["remote-compute/record_run.py", "modal-run/record_run.py"]) {
    const source = await readFile(path.join(coreRoot, recorder), "utf8");
    assert.match(source, /remote-runs\.jsonl/);
    assert.match(source, /output path was already recorded/);
  }
  await assertNoSymlinks(coreRoot);
});

test("the four first-party Office skills execute independent artifact smoke tests", async (t) => {
  const inventory = JSON.parse(await readFile(path.join(officeRoot, "inventory.json"), "utf8"));
  assert.equal(inventory.license, "MIT");
  assert.equal(inventory.provenance, "EviMed first-party clean-room implementation");
  assert.deepEqual(Object.keys(inventory.policy.delivery.executable).sort(), ["docx", "pdf", "pptx", "xlsx"]);
  const tmp = await mkdtemp(path.join(os.tmpdir(), "evimed-office-skills-"));
  try {
    const csv = path.join(tmp, "input.csv");
    await writeFile(csv, "name,value\ncontrol,1\ntreatment,2\n");
    const cases = [
      { name: "docx", script: "create_docx.py", output: "document.docx", args: ["--text", "Evidence report", "--output"] },
      { name: "pdf", script: "create_pdf.py", output: "document.pdf", args: ["--text", "Evidence report", "--output"] },
      { name: "pptx", script: "create_pptx.py", output: "presentation.pptx", args: ["--title", "Evidence", "--body", "Auditable result", "--output"] },
      { name: "xlsx", script: "create_xlsx.py", output: "workbook.xlsx", args: ["--input", csv, "--output"] },
    ];
    for (const item of cases) {
      await t.test(item.name, async () => {
        const output = path.join(tmp, item.output);
        const result = spawnSync("python3", [path.join(officeRoot, item.name, "scripts", item.script), ...item.args, output], { encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr || result.stdout);
        const data = await readFile(output);
        assert.ok(data.length > 100);
        if (item.name === "pdf") {
          assert.equal(data.subarray(0, 5).toString(), "%PDF-");
          assert.match(data.subarray(-32).toString(), /%%EOF/);
        } else {
          assert.equal(data.subarray(0, 2).toString(), "PK");
          const validation = spawnSync("python3", ["-c", "import sys,zipfile,xml.etree.ElementTree as E; z=zipfile.ZipFile(sys.argv[1]); [E.fromstring(z.read(n)) for n in z.namelist() if n.endswith('.xml')]", output], { encoding: "utf8" });
          assert.equal(validation.status, 0, validation.stderr || validation.stdout);
        }
      });
    }
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
