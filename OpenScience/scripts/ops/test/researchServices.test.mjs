import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkResearchServices } from "../research-services.mjs";

// Read the actual Compose defaults independently of the operator's list.
const compose = readFileSync(new URL("../../../deploy/web/docker-compose.yml", import.meta.url), "utf8");
const env = Object.fromEntries([...compose.matchAll(/^      (EVIMED_\w+_URL): .*?:-(http:\/\/evimed-[^}]+)}/gm)]
  .map(([, name, url]) => [name, url]));
const ok = () => Response.json({ ready: true, openDataSources: ["gwas_catalog"] });

test("all seven distinct serving origins are probed without credentials or redirects", async () => {
  const visited = new Set();
  const result = await checkResearchServices(env, (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(new URL(url).pathname, "/health");
    visited.add(url);
    return ok();
  });
  assert.equal(visited.size, 7);
  assert.equal(result.length, 7);
  assert.ok(result.every(r => r.status === "ready"));
});

test("a responding adapter without its reference index blocks admission", async () => {
  for (const reply of [
    () => Response.json({ serving: true, ready: false }),
    () => Response.json({ ready: true, serving: false }),
    () => Response.json({ ready: "true" }),
    () => new Response("broken"),
    () => Response.json({ ready: true }, { status: 503 }),
    () => { throw Error("unavailable"); },
  ]) {
    const result = await checkResearchServices(env, url => url.includes("drug-evidence-adapter") ? reply() : ok());
    assert.deepEqual(result.filter(r => r.status !== "ready").map(r => r.service), ["drug-evidence-adapter"]);
  }
});

test("a missing or misdirected workflow cannot use the other six healthy services", async () => {
  for (const target of [undefined, "http://example.org/", env.EVIMED_META_ANALYSIS_URL]) {
    const seen = [];
    const result = await checkResearchServices({ ...env, EVIMED_MR_ANALYSIS_URL: target }, url => { seen.push(url); return ok(); });
    assert.equal(seen.length, 6);
    assert.deepEqual(result.filter(r => r.status !== "ready"), [{ service: "mr-agent", status: "configuration" }]);
  }
});

test("a ready public-only MR engine cannot take the place of a qualified dual-source engine", async () => {
  for (const [catalog, connector, expected] of [
    [true, true, "gwas_catalog+opengwas"], [true, false, "gwas_catalog"],
    [false, true, "opengwas"], [false, false, ""], [false, "true", ""],
  ]) {
    const request = url => url.includes("mr-agent")
      ? Response.json({ ready: true, openDataSources: catalog ? ["gwas_catalog"] : [], opengwas: { ready: connector } })
      : ok();
    const mr = async required => (await checkResearchServices(env, request, required))
      .find(r => r.service === "mr-agent");
    assert.equal((await mr()).sources, expected);
    assert.equal((await mr("gwas_catalog+opengwas")).status, expected === "gwas_catalog+opengwas" ? "ready" : "source-mismatch");
    if (expected) assert.equal((await mr(expected)).status, "ready");
    else assert.notEqual((await mr()).status, "ready");
  }
});
