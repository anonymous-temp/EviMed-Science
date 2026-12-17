// A restart of the backup sidecar is not a reason for a backup (2026-12-16): every release switch recreates the
// container, and each start took a full archive at once, an hour of the host's CPU beside the release's own checks.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const scheduler = path.join(repoRoot, "scripts/ops/backup-scheduler.mjs");
const skip = process.platform === "win32";

/** Start the scheduler in its serving mode and collect what it says and whether it began an archive, for `ms`. */
async function observe(t, state, ms) {
  const root = await mkdtemp(path.join(os.tmpdir(), "backup-cadence-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const data = path.join(root, "data");
  const backups = path.join(root, "backups");
  const stateFile = path.join(root, "state.json");
  const passphrase = path.join(root, "passphrase");
  await writeFile(passphrase, "test-only-backup-passphrase-with-enough-length\n", { mode: 0o600 });
  await import("node:fs/promises").then((fs) => fs.mkdir(data, { recursive: true }));
  if (state) await writeFile(stateFile, JSON.stringify(state));
  const child = spawn(process.execPath, [scheduler, "run"], {
    env: { ...process.env, OPEN_SCIENCE_DATA_DIR: data, OPEN_SCIENCE_BACKUP_DIR: backups, OPEN_SCIENCE_BACKUP_STATE_FILE: stateFile,
      OPEN_SCIENCE_BACKUP_PASSPHRASE_FILE: passphrase, OPEN_SCIENCE_BACKUP_INTERVAL_SECONDS: "86400", OPEN_SCIENCE_BACKUP_RETRY_SECONDS: "3600",
      OPEN_SCIENCE_BACKUP_RUN_ONCE: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const deadline = Date.now() + ms;
  let attempted = false;
  while (Date.now() < deadline && !attempted) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    const entries = await readdir(backups).catch(() => []);
    attempted = entries.some((name) => name.startsWith("open-science-data-")) || /"event":"backup\.(completed|failed)"/.test(output);
  }
  child.kill("SIGTERM");
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  if (child.exitCode === null) child.kill("SIGKILL");
  return { output, attempted };
}

test("a start within the interval after the last success waits for the cadence and takes no archive", { skip }, async (t) => {
  const lastSuccessAt = new Date(Date.now() - 60 * 60_000).toISOString();
  const { output, attempted } = await observe(t, { lastSuccessAt, successfulBackups: 3, consecutiveFailures: 0 }, 4_000);
  assert.match(output, /"event":"backup\.not_due"/);
  const said = JSON.parse(output.split("\n").find((line) => line.includes("backup.not_due")));
  assert.equal(said.lastSuccessAt, lastSuccessAt);
  assert.ok(said.nextInSeconds > 82_000 && said.nextInSeconds <= 82_800, `next backup in ${said.nextInSeconds} s`);
  assert.equal(attempted, false, "no archive was begun");
});

test("positive control: a deployment with no success yet, or one older than the interval, begins a backup at once", { skip }, async (t) => {
  for (const state of [null, { lastSuccessAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), successfulBackups: 3, consecutiveFailures: 0 }]) {
    const { output, attempted } = await observe(t, state, 20_000);
    assert.doesNotMatch(output, /backup\.not_due/);
    assert.equal(attempted, true, `an archive was begun or its outcome reported: ${output.slice(0, 400)}`);
  }
});
