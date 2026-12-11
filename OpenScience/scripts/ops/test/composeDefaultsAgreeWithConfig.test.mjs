// B1-8b / B2-6: a default written in docker-compose.yml must be the default apps/server/src/config.mjs would use, or be
// named below with the reason the deployment differs. Before this, the compose default for the runtime idle time-out was
// 12 h against the config's 2 h, and topic recommendations followed another module's switch in compose only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file) => readFile(path.join(root, file), "utf8");

/** Deliberate deployment-over-development differences: key -> the compose default and why it is not the config's. */
const DEPLOYMENT_DIFFERS = new Map([
  ["OPEN_SCIENCE_PUBLIC_URL", "the stack's own loopback address; the config has none"],
  ["OPEN_SCIENCE_MEMORY_INDEX_PROVIDER", "the hosted stack runs OpenViking"],
  ["OPEN_SCIENCE_OPENVIKING_URL", "the compose service name"],
  ["OPEN_SCIENCE_BACKUP_DIR", "the container path of the backup volume"],
  ["OPEN_SCIENCE_BOOTSTRAP_USER", "the hosted stack names its first account"],
  ["OPEN_SCIENCE_OIDC_CLIENT_AUTH_METHOD", "the config states the token without its underscores (a parsed enum), compose the wire form"],
  ["OPEN_SCIENCE_RUNTIME_SANDBOX_MODE", "the hosted stack runs runtimes in docker"],
  ["OPEN_SCIENCE_RUNTIME_CONTROLLER_TIMEOUT_MS", "the controller is a privileged call over a unix socket; the hosted stack waits longer"],
  ["OPEN_SCIENCE_RUNTIME_INTERNAL_NETWORK_NAME", "the compose network's name"],
  ["OPEN_SCIENCE_RUNTIME_UI_PORT", "the hosted stack publishes the runtime UI listener; the config's 0 is off"],
  ["OPEN_SCIENCE_RUNTIME_PROXY_CONNECT_TIMEOUT_MS", "a cold runtime container needs the longer connect time on the hosted stack"],
]);

/** The literal after `process.env.KEY ??` when it is a number expression or a quoted string; null otherwise. */
function configLiteral(config, key) {
  const match = config.match(new RegExp(`process\\.env\\.${key}\\s*\\?\\?\\s*([^,;)\\n]+)`));
  if (!match) return undefined;
  const expression = match[1].trim().replaceAll("_", "");
  if (/^["'].*["']$/.test(expression)) return expression.slice(1, -1);
  if (/^[0-9 *+/().-]+$/.test(expression)) return String(Function(`return (${expression})`)());
  return null;
}

test("B1-8b: every compose default that config.mjs also states equals it, except the named deployment differences", async () => {
  const [compose, config] = await Promise.all([read("deploy/web/docker-compose.yml"), read("apps/server/src/config.mjs")]);
  const defaults = new Map();
  for (const match of compose.matchAll(/\$\{(OPEN_SCIENCE_[A-Z0-9_]+):-([^}$]*)\}/g)) {
    if (!defaults.has(match[1])) defaults.set(match[1], new Set());
    defaults.get(match[1]).add(match[2]);
  }
  let compared = 0;
  const disagreements = [];
  for (const [key, values] of defaults) {
    const literal = configLiteral(config, key);
    if (literal === undefined || literal === null) continue;
    compared += 1;
    if (DEPLOYMENT_DIFFERS.has(key)) continue;
    for (const value of values) if (value !== literal) disagreements.push(`${key}: compose ${value}, config ${literal}`);
  }
  assert.ok(compared >= 100, `the comparison reached ${compared} keys; a scan that compares almost nothing proves nothing`);
  assert.deepEqual(disagreements, []);
  for (const key of DEPLOYMENT_DIFFERS.keys()) assert.ok(defaults.has(key), `${key} is named as a difference but compose no longer defaults it: remove the entry`);
});

test("B1-8b: the shipped runtime idle time-out is two hours in compose, config and .env.example (pinned)", async () => {
  const [compose, example, config] = await Promise.all([read("deploy/web/docker-compose.yml"), read("deploy/web/.env.example"), read("apps/server/src/config.mjs")]);
  assert.match(compose, /OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS: \$\{OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS:-7200000\}/);
  assert.match(example, /^OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS=7200000$/m);
  assert.equal(configLiteral(config, "OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS"), "7200000");
});

test("B2-6: topic recommendations are decided by their own switch, default off, in compose, config and .env.example (pinned)", async () => {
  const [compose, example, config] = await Promise.all([read("deploy/web/docker-compose.yml"), read("deploy/web/.env.example"), read("apps/server/src/config.mjs")]);
  assert.match(compose, /^x-search-topics-enabled: &search-topics-enabled "\$\{OPEN_SCIENCE_SEARCH_TOPICS_ENABLED:-false\}"$/m);
  assert.doesNotMatch(compose, /SEARCH_TOPICS_ENABLED:-\$\{/, "no other module's switch decides the default");
  assert.match(config, /boolEnv\("OPEN_SCIENCE_SEARCH_TOPICS_ENABLED", false\)/);
  assert.doesNotMatch(example, /enables medical-search topic recommendations with OPEN_SCIENCE_FRONTIER_ENABLED/);
});
