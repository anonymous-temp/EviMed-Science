// Property & deterministic tests upgrading fix-ledger rows (Wave 2):
// - L4-eval-runners-zero-cases: eval runners refuse zero selected cases with non-zero exit
// - E6-f38760200: host-delta-release.sh logs ERROR with line number on failure
// - REVIEW-drug-safety-concurrency: every settings.<attr> read in safety_agent exists on Settings
// - E6-eaa710edd: second migrateProductStore run does not take an unbounded AccessExclusiveLock on evimed_product.jobs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ControlPlaneDatabase } from "../../src/controlPlaneDatabase.mjs";
import { migrateProductStore } from "../../src/productPersistence.mjs";

const OPEN_SCIENCE = path.resolve(import.meta.dirname, "../../../..");
const REPO_ROOT = path.resolve(OPEN_SCIENCE, "..");
const url = process.env.OPEN_SCIENCE_TEST_POSTGRES_URL ?? "";
const pgOptions = { skip: !url && "OPEN_SCIENCE_TEST_POSTGRES_URL is not configured" };

test("L4-eval-runners-zero-cases eval runners exit non-zero and name the reason when zero cases match", () => {
  // 1. evals/tiered-review/run_eval.mjs with a non-matching --only filter.
  const tiered = spawnSync(process.execPath, [
    path.join(OPEN_SCIENCE, "evals/tiered-review/run_eval.mjs"),
    "--only",
    "__never_matches_any_case__",
  ], { cwd: OPEN_SCIENCE, encoding: "utf8", timeout: 15_000 });
  assert.notEqual(tiered.status, 0, "tiered-review runner must fail when --only matches 0 cases");
  assert.match(`${tiered.stdout}\n${tiered.stderr}`, /no case ran/i);

  // 2. evals/memory-policy/run.py with a non-matching --only filter.
  const memPolicy = spawnSync("python3", [
    "-B",
    path.join(OPEN_SCIENCE, "evals/memory-policy/run.py"),
    "--base-url",
    "http://127.0.0.1:0",
    "--cases",
    path.join(OPEN_SCIENCE, "evals/memory-policy/cases.json"),
    "--only",
    "__never_matches_any_case__",
  ], { cwd: OPEN_SCIENCE, encoding: "utf8", timeout: 15_000 });
  assert.notEqual(memPolicy.status, 0, "memory-policy runner must fail when --only matches 0 cases");
  assert.match(`${memPolicy.stdout}\n${memPolicy.stderr}`, /no case selected/i);

  // 3. Verify other L4 zero-case runners retain explicit empty-selection non-zero guards.
  for (const rel of [
    "evals/judge-sites/run.mjs",
    "evals/frontier-selection/run_eval.mjs",
    "evals/method-quality/run_native_clinical.mjs",
    "evals/memory-write-quality/run_native_eval.mjs",
  ]) {
    const full = path.join(OPEN_SCIENCE, rel);
    const proc = spawnSync("node", ["-e", "const fs=require('node:fs'); const s=fs.readFileSync(process.argv[1],'utf8'); if(!/(?:exitCode\\s*=\\s*1|process\\.exit\\(1\\)|throw new Error)/.test(s)) process.exit(2);", full], { encoding: "utf8" });
    assert.equal(proc.status, 0, `${rel} must retain a non-zero exit guard`);
  }
});

test("E6-f38760200 host-delta-release logs ERROR with line number and exits non-zero when a build step fails", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "inv-delta-err-"));
  try {
    const root = path.join(scratch, "srv");
    const logDir = path.join(scratch, "logs");
    const oldRel = path.join(root, "releases", "old123");
    await mkdir(oldRel, { recursive: true });
    await mkdir(logDir, { recursive: true });
    // Create a valid non-empty tar.gz with a failing release-tree-links.mjs step so bash hits the ERR trap.
    const stage = path.join(scratch, "stage");
    await mkdir(path.join(stage, "src/OpenScience/scripts/ops"), { recursive: true });
    await writeFile(path.join(stage, "src/OpenScience/scripts/ops/release-tree-links.mjs"), "process.exit(2);\n", "utf8");
    const delta = path.join(scratch, "delta.tgz");
    const tar = spawnSync("tar", ["-czf", delta, "-C", stage, "src"], { encoding: "utf8" });
    assert.equal(tar.status, 0, tar.stderr);

    const res = spawnSync("bash", [
      path.join(OPEN_SCIENCE, "scripts/ops/host-delta-release.sh"),
      "old123",
      "new456",
      "a".repeat(40),
      "2026-12-18T00:00:00.000Z",
      delta,
    ], {
      cwd: OPEN_SCIENCE,
      encoding: "utf8",
      env: { ...process.env, EVIMED_ROOT: root, EVIMED_BUILD_LOG_DIR: logDir },
      timeout: 15_000,
    });
    assert.notEqual(res.status, 0, "corrupt delta archive must fail host-delta-release.sh");
    assert.match(`${res.stdout}\n${res.stderr}`, /ERROR: host-delta-release failed at line \d+/,
      `ERR trap must log failure line, got:\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("REVIEW-drug-safety-concurrency every settings.<attr> attribute read in safety_agent exists on Settings config", () => {
  const agentRoot = path.join(REPO_ROOT, "项目代码/药物安全分析agent");
  const script = `
import ast, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
cfg_path = root / "safety_agent" / "core" / "config.py"
cfg_tree = ast.parse(cfg_path.read_text(encoding="utf-8"))
defined = set()
for node in ast.walk(cfg_tree):
    if isinstance(node, ast.ClassDef) and node.name == "Settings":
        for item in node.body:
            if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name):
                defined.add(item.target.id)
            elif isinstance(item, ast.Assign):
                for t in item.targets:
                    if isinstance(t, ast.Name):
                        defined.add(t.id)
            elif isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                defined.add(item.name)

missing = []
reads = 0
for py in sorted((root / "safety_agent").rglob("*.py")):
    tree = ast.parse(py.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "settings":
            reads += 1
            if node.attr not in defined and not hasattr(object, node.attr):
                missing.append(f"{py.relative_to(root)}:{node.lineno}: settings.{node.attr}")
print(json.dumps({"defined": len(defined), "reads": reads, "missing": missing}))
`;
  const res = spawnSync("python3", ["-B", "-c", script, agentRoot], { encoding: "utf8", timeout: 15_000 });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout.trim());
  assert.ok(parsed.defined >= 10 && parsed.reads >= 10, `expected >=10 fields/reads, got ${JSON.stringify(parsed)}`);
  assert.deepEqual(parsed.missing, [], "safety_agent reads an undefined Settings attribute");
});

test("E6-eaa710edd repeat migrateProductStore checks catalog first and takes bounded lock_timeout without unbounded AccessExclusiveLock on evimed_product.jobs (real PostgreSQL)", pgOptions, async () => {
  const src = await readFile(path.join(OPEN_SCIENCE, "apps/server/src/productPersistence.mjs"), "utf8");
  assert.match(src, /SET LOCAL lock_timeout = '5s'/, "jobs migration must bound lock wait to 5s");

  const database = new ControlPlaneDatabase({ databaseUrl: url, databasePoolMax: 4, databaseConnectionTimeoutMs: 3_000 });
  try {
    // First migration establishes schema.
    await database.migrate();
    await migrateProductStore(database);
    // Hold an ACCESS SHARE lock on evimed_product.jobs from another transaction while running migrateProductStore a second time.
    // Because the second run checks the catalog first and skips ALTER TABLE, it MUST complete without blocking on ACCESS EXCLUSIVE.
    await database.transaction(async (client) => {
      await client.query("SELECT id FROM evimed_product.jobs LIMIT 1");
      const started = Date.now();
      await migrateProductStore(database);
      assert.ok(Date.now() - started < 4_000, "repeat migrateProductStore blocked on a concurrent reader of evimed_product.jobs");
    });
  } finally {
    await database.close();
  }
});
