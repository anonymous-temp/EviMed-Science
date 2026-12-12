// B1-11b: the RSI lab installer has no default address and refuses a lab that is the serving host.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../deploy/rsi-campaign/rsi-lab-install.sh");

/** The installer with an ssh/scp/sudo that only record being called: a refusal must happen before any of them. */
async function install(env, mode = "channel") {
  const dir = await mkdtemp(path.join(tmpdir(), "rsi-install-"));
  for (const name of ["ssh", "scp"]) { await writeFile(path.join(dir, name), `#!/bin/sh\necho "$0 $*" >> "${dir}/calls"\ncat >/dev/null\n`); await chmod(path.join(dir, name), 0o755); }
  const result = await new Promise((resolve) => execFile("bash", [script, mode], { env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, ...env } },
    (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
  const calls = await readFile(path.join(dir, "calls"), "utf8").catch(() => "");
  await rm(dir, { recursive: true, force: true });
  return { ...result, calls };
}

test("B1-11b: no addresses is refused by name before any host is reached (the stale defaults were the serving host and a retired one)", async () => {
  for (const mode of ["channel", "production"]) {
    const result = await install({}, mode);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /rsi_install_address_missing/);
    assert.equal(result.calls, "");
  }
  assert.equal((await install({ RSI_LAB_ADDRESS: "203.0.113.8" })).code, 2, "one of the two is not enough");
});

test("B1-11b: the lab and production at one address is refused, over generated addresses", async () => {
  for (const address of ["203.0.113.9", "198.51.100.77", "2001:db8::5"]) {
    const result = await install({ RSI_LAB_ADDRESS: address, RSI_PRODUCTION_ADDRESS: address });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /rsi_install_address_same/);
    assert.equal(result.calls, "");
  }
});

test("B1-11b: two different addresses proceed (the stand-in ssh is reached) and the repository names no host address as a default", async () => {
  const result = await install({ RSI_LAB_ADDRESS: "203.0.113.8", RSI_PRODUCTION_ADDRESS: "203.0.113.7", RSI_LAB_DRY_RUN: "" });
  assert.notEqual(result.code === 2 && /rsi_install_address/.test(result.stderr), true);
  assert.notEqual(result.calls, "");
  assert.doesNotMatch(await readFile(script, "utf8"), /RSI_(?:LAB|PRODUCTION)_ADDRESS:-[0-9]/, "no address literal as a default");
});

test("B1-11b: a dry run needs no address and prints placeholders", async () => {
  const result = await install({ RSI_LAB_DRY_RUN: "1" });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /\[dry-run\] ssh /);
});
