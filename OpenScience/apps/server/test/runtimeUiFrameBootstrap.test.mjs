/**
 * What the control plane hands the frame layer at boot, beyond the binding.
 *
 * Three facts the frame bodies decide on and cannot learn any other way — the
 * page is on another origin with no session of ours:
 *
 *  - `operator`: an operator diagnosing a run keeps the rows a researcher's
 *    page hides (the assembled system prompt, the injected context). The same
 *    id allowlist the operations page reads.
 *  - `off`: the frame bodies this deployment switched off, from
 *    `OPEN_SCIENCE_RUNTIME_UI_FRAME_OFF`.
 *  - each capability card's one-line summary and typical duration, which the
 *    `/能力` command shows beside the title.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { FRAME_SWITCHABLE_BODIES } from "@evimed/harness-port/runtime-ui-frame";

import { createWebApiApp } from "../src/server.mjs";

const shellOrigin = "https://science.example";
const uiOrigin = `${shellOrigin}:8443`;

/** @param {any} t @param {Record<string, any>} [overrides] */
async function bootstrapFor(t, overrides = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "evimed-frame-bootstrap-"));
  const app = createWebApiApp({
    publicUrl: shellOrigin, runtimeUiPublicOrigin: uiOrigin, sessionCookieName: "session",
    modelGatewaySigningSecret: "test-frame-signing-material-32-bytes-long", sessionTtlMs: 3600000,
    dataDir, devAuth: true, runtimeMode: "mock", runtimeUiProxyEnabled: true, ...overrides,
  });
  const address = await app.listen(0, "127.0.0.1");
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const base = `http://127.0.0.1:${address.port}`;
  const me = await fetch(`${base}/api/me`);
  const cookie = me.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const body = (await me.json()).data;
  return { app, base, cookie, csrfToken: body.csrfToken, userId: String(body.user.id), displayName: body.user.name };
}

/** @param {Awaited<ReturnType<typeof bootstrapFor>>} f */
async function frameObject(f) {
  f.app.runtimeManager.runtimeWorkspaceRoot = () => "/workspace";
  const response = await fetch(`${f.base}/api/runtime-ui/frames`, { method: "POST",
    headers: { cookie: f.cookie, "content-type": "application/json", "x-open-science-csrf": f.csrfToken }, body: JSON.stringify({ projectId: "default" }) });
  const frame = (await response.json()).data;
  const cookie = `${f.cookie}; ${response.headers.get("set-cookie").split(";")[0]}`;
  const source = await fetch(`http://127.0.0.1:${f.app.runtimeUi.address().port}${new URL(frame.frameUrl).pathname}__evimed_bootstrap.js`, { headers: { cookie } });
  assert.equal(source.status, 200);
  /** @type {any} */
  const sandbox = { location: { origin: uiOrigin }, URL, fetch: async () => new Response("ok"), addEventListener() {}, setTimeout, clearTimeout };
  runInNewContext(await source.text(), sandbox);
  return sandbox.__EVIMED_FRAME__;
}

test("a researcher's frame carries no operator flag and no switched-off bodies by default", async (t) => {
  const f = await bootstrapFor(t);
  const frame = await frameObject(f);
  assert.equal(frame.operator, false);
  assert.equal(frame.displayName, f.displayName);
  assert.equal(frame.muxResponseMaxBytes, 32 * 1024 * 1024);
  assert.deepEqual([...frame.off], []);
  assert.ok(Object.isFrozen(frame));
});

test("an operator's frame says so, and the deployment's switched-off bodies arrive by name", async (t) => {
  const f = await bootstrapFor(t, { runtimeUiFrameOff: "Theme, panels ,not a body!,commands" });
  f.app.config.operatorUsers = [f.userId];
  const frame = await frameObject(f);
  assert.equal(frame.operator, true);
  // Names are normalised and anything that is not a plain name is dropped.
  assert.deepEqual([...frame.off], ["theme", "panels", "commands"]);
});

test("each capability card carries its summary and typical duration for the /能力 command", async (t) => {
  const f = await bootstrapFor(t);
  const frame = await frameObject(f);
  assert.ok(Array.isArray(frame.capabilities));
  assert.ok(frame.capabilities.length >= 10, `only ${frame.capabilities.length} cards reached the frame; the catalogue was not read`);
  for (const card of frame.capabilities) {
    assert.equal(typeof card.summary, "string");
    assert.ok(card.summary.length > 0, `${card.id} has no summary`);
    assert.ok(Array.isArray(card.minutes) && card.minutes.length === 2 && card.minutes[0] <= card.minutes[1], `${card.id} has no duration`);
  }
});

test("hidden capabilities retain their frame chips while only the twelve selected workflows are listed", async (t) => {
  // Build spec 2026-09-25 §6: hidden from the kernel's own tool list by
  // `display.listed: false`, never by `visibility: internal` — a session the
  // 「循证 GEO」 module binds to one must still name its tool.
  const f = await bootstrapFor(t);
  const frame = await frameObject(f);
  const byId = new Map(frame.capabilities.map((card) => [card.id, card]));
  for (const id of ["geo-insight", "geo-strategy", "geo-content", "geo-proposal", "dataset-research-scoping", "evidence-appraisal", "gene-expression-analysis", "manuscript-support"]) {
    assert.ok(byId.has(id), `${id} did not reach the frame, so a conversation bound to it would have no chip`);
    assert.equal(byId.get(id).listed, false, `${id} would be offered in the frame's tool list`);
  }
  assert.equal(byId.get("geo-insight").title, "循证 GEO");
  const listed = frame.capabilities.filter((card) => card.listed !== false);
  assert.deepEqual(Array.from(listed, (card) => card.id).sort(), [
    "adr-analysis", "bibliometric-analysis", "clinical-evidence-synthesis", "comprehensive-drug-evaluation",
    "drug-selection", "mendelian-randomization", "meta-analysis", "off-label-analysis", "peer-review",
    "research-grant-development", "research-topic-selection", "statistical-analysis",
  ].sort());
});

test("every body an operator can switch off is named where the switch is documented", async () => {
  const example = await readFile(new URL("../../../deploy/web/.env.example", import.meta.url), "utf8");
  const block = example.slice(example.indexOf("The EviMed layer inside that page"), example.indexOf("# OPEN_SCIENCE_RUNTIME_UI_FRAME_OFF="));
  assert.ok(block.length > 100, "the documentation block was not found");
  assert.ok(FRAME_SWITCHABLE_BODIES.length >= 8, `only ${FRAME_SWITCHABLE_BODIES.length} bodies were read`);
  for (const name of FRAME_SWITCHABLE_BODIES) {
    assert.match(block, new RegExp(`\\b${name}\\b`), `${name} can be switched off but the documentation does not say what it is`);
  }
  assert.ok(!FRAME_SWITCHABLE_BODIES.includes("bridge"));
});

