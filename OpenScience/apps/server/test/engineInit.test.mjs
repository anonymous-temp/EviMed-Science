import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import YAML from "yaml";

// A specialist engine runs uvicorn/python as PID 1, which never reaps orphans. Health checks that time out under load leave
// their python children as zombies; on 2026-12-16 the staging engines held 187-189 of 192 pids and research-topic hit
// pids.max 5800 times, so engine jobs could not fork. Every pid-limited service with a health check gets an init.
const compose = YAML.parse(readFileSync(new URL("../../../deploy/web/docker-compose.yml", import.meta.url), "utf8"));
const engines = (doc) => Object.entries(doc.services ?? {}).filter(([name, s]) => name.startsWith("evimed-") && s.pids_limit && s.healthcheck);

test("every pid-limited specialist engine with a health check runs under an init that reaps zombies", () => {
  const found = engines(compose);
  assert.ok(found.length >= 7, `expected the specialist engines, found ${found.map(([n]) => n)}`);
  for (const [name, service] of found) assert.equal(service.init, true, `${name} needs init: true`);
});

test("counterexample: an engine without init is caught", () => {
  const broken = structuredClone(compose);
  const [name] = engines(broken)[0];
  delete broken.services[name].init;
  assert.ok(engines(broken).some(([, s]) => s.init !== true));
});
