// host-release-switch.sh, items 12 and 13: what composes (with the host's own override last), what `--plan` prints, and a
// release tree that links out of itself.
import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { host, NEW, runSwitch } from "./hostReleaseSwitchFixture.mjs";

const skip = process.platform === "win32";
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

/** The compose files the switch printed, in order, as base names. */
const listed = (stdout) => {
  const block = stdout.split("=== compose files, in order ===\n")[1]?.split("\n=== ")[0] ?? "";
  return block.split("\n").map((line) => line.trim()).filter(Boolean).map((file) => path.basename(file));
};
const STANDARD = ["docker-compose.yml", "docker-compose.ingestion.yml", "docker-compose.local-auth.yml", "docker-compose.backup.yml", "docker-compose.receipt.yml", "docker-compose.monitoring.yml"];

async function configure(root, { auth = false, authMode = "local", adaptive = false, cards = "none", hostOverride = false } = {}) {
  const web = path.join(root, "releases/1cf308956b6e/OpenScience/deploy/web");
  const lines = [`OPEN_SCIENCE_AUTH_MODE=${authMode}`, `OPEN_SCIENCE_EVIMED_AUTH_ENABLED=${auth}`, `OPEN_SCIENCE_RUNTIME_CAPACITY_MODE=${adaptive ? "adaptive" : "fixed"}`];
  if (cards === "external") lines.push("OPEN_SCIENCE_EVIDENCE_CARD_PROVIDER=external", "OPEN_SCIENCE_EVIDENCE_CARD_MYSQL_CREDENTIALS_FILE=/run/secrets/evidence-cards-mysql.json");
  if (cards === "external-no-file") lines.push("OPEN_SCIENCE_EVIDENCE_CARD_PROVIDER=external");
  await appendFile(path.join(web, ".env"), `${lines.join("\n")}\n`);
  if (hostOverride) await writeFile(path.join(root, "shared/ops-source-1cf308956b6e/compose.host.override.yml"), "volumes: {}\n");
  return web;
}

test("13: the plan prints the whole list of compose files and the services it would recreate; the host override, where there is one, is last", { skip }, async () => {
  const { root } = await host();
  try {
    await configure(root, { hostOverride: true });
    const result = await runSwitch(root, ["--plan"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(listed(result.stdout), [...STANDARD, "compose.builtin.override.yml", "compose.host.override.yml"]);
    assert.match(result.stdout, /=== services that would be recreated: open-science-web ===/);
    assert.match(result.stdout, /\d+ service\(s\) resolved from the files above/);
    // The same files reached compose, in the same order, the host override as the last -f.
    const config = (await readFile(path.join(root, "docker.log"), "utf8")).split("\n").find((line) => line.startsWith("compose") && line.includes(" config "));
    const files = [...config.matchAll(/ -f (\S+)/g)].map((match) => path.basename(match[1]));
    assert.deepEqual(files, listed(result.stdout));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("13: without a host override, none is composed (pinned: the standard switch before)", { skip }, async () => {
  const { root } = await host();
  try {
    await configure(root);
    const result = await runSwitch(root, ["--plan"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(listed(result.stdout), [...STANDARD, "compose.builtin.override.yml"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("13: over random .env switches the files are the standard ones, then the switched-on overlays, then the private override, then the host's", { skip }, async () => {
  for (let seed = 1; seed <= 10; seed += 1) {
    const next = rng(seed);
    const choice = { auth: next() < 0.5, adaptive: next() < 0.5, cards: ["none", "external", "external-no-file"][Math.floor(next() * 3)], hostOverride: next() < 0.5, authMode: next() < 0.5 ? "evimed" : "local" };
    const { root } = await host();
    try {
      await configure(root, choice);
      const result = await runSwitch(root, ["--plan"]);
      assert.equal(result.code, 0, `seed ${seed}: ${result.stdout}${result.stderr}`);
      // The sign-in overlay replaces the mode, so it follows the mode alone: the main-site sign-in beside local accounts
      // (EVIMED_AUTH_ENABLED with mode local, production since 2026-12-10) composes nothing.
      const expected = [...STANDARD, ...(choice.authMode === "evimed" ? ["docker-compose.evimed-auth.yml"] : []), ...(choice.adaptive ? ["docker-compose.adaptive-capacity.yml"] : []),
        ...(choice.cards === "external" ? ["docker-compose.evidence-cards.yml"] : []), "compose.builtin.override.yml", ...(choice.hostOverride ? ["compose.host.override.yml"] : [])];
      assert.deepEqual(listed(result.stdout), expected, `seed ${seed} ${JSON.stringify(choice)}`);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("12: a release whose files link into another release's directory is refused before anything moves; a link into the shared directory or inside the tree is not", { skip }, async () => {
  const { root, rel } = await host();
  try {
    await configure(root);
    // The 8cf7 shape: monitoring config as a link into the previous release.
    const previous = path.join(root, "releases/7e069ece61a7/OpenScience/deploy/web/monitoring");
    await mkdir(previous, { recursive: true });
    await writeFile(path.join(previous, "prometheus.json"), "{}\n");
    await symlink(previous, path.join(rel, "deploy/web/monitoring-linked"));
    const refused = await runSwitch(root, ["--plan"]);
    assert.equal(refused.code, 1, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /release_tree_link_leaves_tree: OpenScience\/deploy\/web\/monitoring-linked -> /);
    assert.match(refused.stdout, /links out of its own directory/);
    await assert.rejects(readlink(path.join(root, "current")), { code: "ENOENT" }, "current did not move");
    assert.equal((await readFile(path.join(root, "docker.log"), "utf8").catch(() => "")).includes("compose"), false, "compose was not reached");
    // Replace it by a link into shared/ and one inside the tree: both are fine.
    await rm(path.join(rel, "deploy/web/monitoring-linked"));
    await symlink(path.join(root, "shared/secrets"), path.join(rel, "deploy/web/secrets-linked"));
    await symlink("monitoring", path.join(rel, "deploy/web/monitoring-alias"));
    const ok = await runSwitch(root, ["--plan"]);
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  } finally { await rm(root, { recursive: true, force: true }); }
});
