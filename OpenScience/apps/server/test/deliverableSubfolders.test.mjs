// 2026-12-13 release battery: a bibliometric report linked 49 files under its package's figures/ and tables/ folders and the
// run registered 3 of them, because the deliverable scan read only the top level of deliverables/<id>/. The downloaded package
// (and both arms of the battery) carried a report whose figures and tables were missing.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { writtenDeliverableFiles } from "../src/agentRuns.mjs";

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), "os-deliverable-depth-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const workspaceDir = path.join(root, "workspace");
  await mkdir(workspaceDir, { recursive: true });
  return { root, project: { workspaceDir } };
}

async function put(dir, relative, bytes = "x") {
  const file = path.join(dir, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return file;
}

test("a package's figures and tables folders are part of what the run wrote (the 2026-12-13 counterexample)", async t => {
  const { root, project } = await workspace(t);
  const w = project.workspaceDir;
  await put(w, "deliverables/bibliometric-report/bibliometric-analysis-report.md", "# report");
  await put(w, "deliverables/bibliometric-report/engine-report.md");
  for (let i = 1; i <= 14; i += 1) await put(w, `deliverables/bibliometric-report/figures/fig${String(i).padStart(2, "0")}.png`);
  for (let i = 1; i <= 8; i += 1) await put(w, `deliverables/bibliometric-report/tables/table${i}.csv`);
  for (let i = 1; i <= 8; i += 1) await put(w, `deliverables/bibliometric-report/tables/table${i}.json`);
  await put(w, "deliverables/bibliometric-report/scripts/derived_stats.py");
  // Not deliverables: scratch folders, a link out of the workspace, and anything deeper than the bound.
  await put(w, "deliverables/bibliometric-report/scripts/__pycache__/derived_stats.cpython-312.pyc");
  await put(w, "deliverables/bibliometric-report/.cache/state.json");
  await put(root, "outside/secret.txt");
  await symlink(path.join(root, "outside"), path.join(w, "deliverables/bibliometric-report/escape"));
  await symlink(path.join(root, "outside/secret.txt"), path.join(w, "deliverables/bibliometric-report/figures/linked.png"));
  await put(w, "deliverables/bibliometric-report/a/b/c/too-deep.txt");
  await put(w, "deliverables/bibliometric-report/a/b/within.txt");

  const found = await writtenDeliverableFiles(project);
  const base = "deliverables/bibliometric-report/";
  assert.deepEqual(found.slice(0, 2), [`${base}bibliometric-analysis-report.md`, `${base}engine-report.md`], "the package's own files come first");
  for (let i = 1; i <= 14; i += 1) assert.ok(found.includes(`${base}figures/fig${String(i).padStart(2, "0")}.png`), `figure ${i}`);
  for (let i = 1; i <= 8; i += 1) {
    assert.ok(found.includes(`${base}tables/table${i}.csv`) && found.includes(`${base}tables/table${i}.json`), `table ${i}`);
  }
  assert.ok(found.includes(`${base}scripts/derived_stats.py`));
  assert.ok(found.includes(`${base}a/b/within.txt`), "two levels below the package are read");
  for (const absent of ["__pycache__", ".cache", "escape", "linked.png", "too-deep.txt", "secret.txt"]) {
    assert.ok(!found.some(file => file.includes(absent)), `${absent} is not a deliverable`);
  }
});

test("control: a flat package is read exactly as before, and the time window still applies to nested files", async t => {
  const { project } = await workspace(t);
  const w = project.workspaceDir;
  const report = await put(w, "deliverables/study/report.md");
  const fresh = await put(w, "deliverables/study/figures/new.png");
  const stale = await put(w, "deliverables/study/figures/old.png");
  const now = Date.now();
  const old = new Date(now - 3_600_000);
  await utimes(stale, old, old);
  await utimes(report, new Date(now), new Date(now));
  await utimes(fresh, new Date(now), new Date(now));
  assert.deepEqual(await writtenDeliverableFiles(project, now - 60_000, now + 60_000),
    ["deliverables/study/report.md", "deliverables/study/figures/new.png"]);
  assert.deepEqual((await writtenDeliverableFiles(project)).sort(),
    ["deliverables/study/figures/new.png", "deliverables/study/figures/old.png", "deliverables/study/report.md"]);
});

test("property: over generated packages the cap holds, top-level files are never displaced by nested ones, and excluded ids stay out", async t => {
  let seed = 1213;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let round = 0; round < 12; round += 1) {
    const { project } = await workspace(t);
    const w = project.workspaceDir;
    const top = 1 + Math.floor(random() * 20);
    const nested = Math.floor(random() * 90);
    for (let i = 0; i < top; i += 1) await put(w, `deliverables/pkg/top-${String(i).padStart(3, "0")}.md`);
    for (let i = 0; i < nested; i += 1) await put(w, `deliverables/pkg/${random() < 0.5 ? "figures" : "tables/x"}/n-${String(i).padStart(3, "0")}.bin`);
    await put(w, "deliverables/other-run/report.md");
    const found = await writtenDeliverableFiles(project, null, null, new Set(["other-run"]));
    assert.ok(found.length <= 64, `round ${round}: ${found.length} files`);
    assert.equal(found.length, Math.min(64, top + nested), `round ${round}: every file up to the cap`);
    const tops = found.filter(file => /\/top-\d+\.md$/.test(file));
    assert.equal(tops.length, Math.min(top, 64), `round ${round}: top-level files are all kept`);
    assert.deepEqual(found.slice(0, tops.length), tops, `round ${round}: top-level files come first`);
    assert.ok(!found.some(file => file.includes("other-run")), `round ${round}: an excluded deliverable stays out`);
  }
});
