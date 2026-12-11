// B1-14: the host build scripts default to the mirrors of the cloud the host is on (Alibaba since 2026-12-10), decided by one host name.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ops = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = ["host-delta-release.sh", "host-engine-delta.sh", "host-knowledge-plugin-build.sh", "compile-engine-locks.sh"];
const expand = (expression, env = {}) => execFileSync("bash", ["-c", `printf %s "${expression}"`], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });

test("B1-14: no host build script defaults to a Tencent mirror, and every mirror default derives from EVIMED_MIRROR_HOST (pinned: five tencent defaults)", async () => {
  let defaults = 0;
  for (const script of SCRIPTS) {
    const text = await readFile(path.join(ops, script), "utf8");
    assert.doesNotMatch(text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n"), /tencent/i, `${script} names no Tencent mirror in code`);
    for (const match of text.matchAll(/\$\{(EVIMED_(?:APK_MIRROR|APT_MIRROR|DEBIAN_SECURITY_MIRROR|PIP_INDEX_URL|LOCK_INDEX_URL)):-(https?:\/\/\$\{EVIMED_MIRROR_HOST:-mirrors\.aliyun\.com\}\/[a-z/-]+)\}/g)) {
      defaults += 1;
      assert.equal(expand(match[0]).startsWith("http"), true);
      assert.match(expand(match[0]), /^https?:\/\/mirrors\.aliyun\.com\//);
      assert.match(expand(match[0], { EVIMED_MIRROR_HOST: "mirror.example.org" }), /^https?:\/\/mirror\.example\.org\//, "one variable moves them all");
      assert.equal(expand(match[0], { [match[1]]: "https://own.example.org/x" }), "https://own.example.org/x", "a per-fetch override still wins");
    }
    assert.doesNotMatch(text, /mirrors\.(?!aliyun\.com)[a-z.]+\.com\/(?:alpine|debian|pypi)/, `${script}: no other mirror host literal`);
  }
  assert.ok(defaults >= 8, `${defaults} mirror defaults were found; the scan must reach all of them`);
});

test("B1-14: the scripts still parse", () => {
  for (const script of SCRIPTS) execFileSync("bash", ["-n", path.join(ops, script)]);
});
