import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createWebApiApp } from "../src/server.mjs";

/** adr-analysis as it ships, read from its generated manifest: a version bump is not a test edit. */
const ADR_VERSION = JSON.parse(await readFile(new URL("../../../deploy/runtime-dsh/capabilities/adr-analysis.json", import.meta.url), "utf8")).version;

async function withApp(fn) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-research-sessions-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  const address = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ app, base, dataDir });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function putBinding(base, sessionId, body, projectId = "default") {
  return fetch(`${base}/api/research-sessions/${encodeURIComponent(sessionId)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Open-Science-Project": projectId,
    },
    body: JSON.stringify(body),
  });
}

async function listBindings(base, projectId = "default") {
  const response = await fetch(`${base}/api/research-sessions`, {
    headers: { "X-Open-Science-Project": projectId },
  });
  return { response, body: await response.json() };
}

test("persists specialist identity derived from the current registry", async () => {
  await withApp(async ({ base, dataDir }) => {
    const response = await putBinding(base, "ses_adr", {
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: ADR_VERSION,
    });
    assert.equal(response.status, 200);
    const binding = (await response.json()).data;
    assert.deepEqual(
      {
        sessionId: binding.sessionId,
        mode: binding.mode,
        agentId: binding.agentId,
        agentVersion: binding.agentVersion,
        runtimeAgent: binding.runtimeAgent,
      },
      {
        sessionId: "ses_adr",
        mode: "specialist",
        agentId: "adr-analysis",
        agentVersion: ADR_VERSION,
        runtimeAgent: "evimed-adr-analysis",
      },
    );
    assert.match(binding.createdAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(binding.updatedAt, binding.createdAt);

    const stored = JSON.parse(
      await readFile(
        path.join(dataDir, "users", "dev", "projects", "default", ".openscience", "research-sessions.json"),
        "utf8",
      ),
    );
    assert.deepEqual(stored.sessions, [binding]);

    const listed = await listBindings(base);
    assert.equal(listed.response.status, 200);
    assert.deepEqual(listed.body.data, [binding]);
  });
});

test("persists open-domain sessions without an agent pin", async () => {
  await withApp(async ({ base }) => {
    const response = await putBinding(base, "ses_open", { mode: "open-domain" });
    assert.equal(response.status, 200);
    const binding = (await response.json()).data;
    assert.deepEqual(
      {
        sessionId: binding.sessionId,
        mode: binding.mode,
        agentId: binding.agentId,
        agentVersion: binding.agentVersion,
        runtimeAgent: binding.runtimeAgent,
      },
      {
        sessionId: "ses_open",
        mode: "open-domain",
        agentId: null,
        agentVersion: null,
        runtimeAgent: null,
      },
    );
  });
});

test("treats an exact binding PUT as idempotent but rejects every identity change", async () => {
  await withApp(async ({ base, dataDir }) => {
    const originalResponse = await putBinding(base, "ses_immutable", {
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: ADR_VERSION,
    });
    assert.equal(originalResponse.status, 200);
    const original = (await originalResponse.json()).data;

    const repeatedResponse = await putBinding(base, "ses_immutable", {
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: ADR_VERSION,
    });
    assert.equal(repeatedResponse.status, 200);
    const repeated = (await repeatedResponse.json()).data;
    assert.equal(repeated.createdAt, original.createdAt);
    assert.equal(repeated.runtimeAgent, original.runtimeAgent);

    const stateFile = path.join(
      dataDir,
      "users",
      "dev",
      "projects",
      "default",
      ".openscience",
      "research-sessions.json",
    );
    for (const body of [
      { mode: "open-domain" },
      { mode: "specialist", agentId: "off-label-analysis", agentVersion: "1.1.0" },
      { mode: "specialist", agentId: "adr-analysis", agentVersion: "0.9.0" },
    ]) {
      const before = await readFile(stateFile, "utf8");
      const response = await putBinding(base, "ses_immutable", body);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, "research_session_identity_conflict");
      assert.equal(await readFile(stateFile, "utf8"), before);
    }
  });
});

test("rejects unknown agents, stale versions, injected runtime identities, and invalid session ids", async () => {
  await withApp(async ({ base }) => {
    const cases = [
      ["ses_unknown", { mode: "specialist", agentId: "missing-agent", agentVersion: "1.0.0" }, 404, "agent_not_found"],
      ["ses_stale", { mode: "specialist", agentId: "adr-analysis", agentVersion: "0.9.0" }, 409, "agent_version_mismatch"],
      ["ses_injected", { mode: "specialist", agentId: "adr-analysis", agentVersion: ADR_VERSION, runtimeAgent: "build" }, 400, "invalid_research_session"],
      ["../escape", { mode: "open-domain" }, 400, "invalid_id"],
    ];
    for (const [sessionId, body, status, code] of cases) {
      const response = await putBinding(base, sessionId, body);
      assert.equal(response.status, status);
      assert.equal((await response.json()).code, code);
    }
  });
});

test("keeps identical OpenCode session ids isolated by selected project", async () => {
  await withApp(async ({ base }) => {
    let response = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "second", name: "Second" }),
    });
    assert.equal(response.status, 200);

    response = await putBinding(base, "ses_shared", {
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: ADR_VERSION,
    });
    assert.equal(response.status, 200);
    response = await putBinding(base, "ses_shared", { mode: "open-domain" }, "second");
    assert.equal(response.status, 200);

    const first = await listBindings(base);
    const second = await listBindings(base, "second");
    assert.equal(first.body.data[0].runtimeAgent, "evimed-adr-analysis");
    assert.equal(second.body.data[0].runtimeAgent, null);
  });
});

test("refuses to follow a symlinked research-session state file", async () => {
  await withApp(async ({ base, dataDir }) => {
    await listBindings(base);
    const metaDir = path.join(dataDir, "users", "dev", "projects", "default", ".openscience");
    const outside = path.join(dataDir, "outside.json");
    await writeFile(outside, JSON.stringify({ sessions: [] }), "utf8");
    await symlink(outside, path.join(metaDir, "research-sessions.json"));

    const response = await putBinding(base, "ses_link", { mode: "open-domain" });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "path_forbidden");
  });
});

test("enforces a bounded project record count without mutating full state", async () => {
  await withApp(async ({ base, dataDir }) => {
    await listBindings(base);
    const stateFile = path.join(
      dataDir,
      "users",
      "dev",
      "projects",
      "default",
      ".openscience",
      "research-sessions.json",
    );
    const timestamp = "2026-07-16T00:00:00.000Z";
    const sessions = Array.from({ length: 1000 }, (_, index) => ({
      sessionId: `ses_${String(index).padStart(4, "0")}`,
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    await writeFile(stateFile, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, "utf8");
    const before = await readFile(stateFile, "utf8");

    const response = await putBinding(base, "ses_over_limit", { mode: "open-domain" });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "research_session_limit_reached");
    assert.equal(await readFile(stateFile, "utf8"), before);

    const existing = await putBinding(base, "ses_0000", { mode: "open-domain" });
    assert.equal(existing.status, 200);
  });
});

test("rejects oversized and corrupt state before unbounded parsing", async () => {
  await withApp(async ({ base, dataDir }) => {
    await listBindings(base);
    const stateFile = path.join(
      dataDir,
      "users",
      "dev",
      "projects",
      "default",
      ".openscience",
      "research-sessions.json",
    );

    await writeFile(stateFile, "x".repeat(1024 * 1024 + 1), "utf8");
    let listed = await listBindings(base);
    assert.equal(listed.response.status, 413);
    assert.equal(listed.body.code, "research_sessions_too_large");

    await writeFile(stateFile, "{", "utf8");
    listed = await listBindings(base);
    assert.equal(listed.response.status, 500);
    assert.equal(listed.body.code, "research_sessions_corrupt");
  });
});

// Design reference N-14: a conversation opened from the knowledge base is limited to the documents it was opened with.
// The scope is the conversation's own state: it is stored beside the session, survives the session being put again
// (the shell re-asserts a binding on every open), and never touches the session's identity.
test("a conversation's source scope is stored with its session, survives a second binding, and is lifted by an empty list", async () => {
  const { ResearchSessionStore } = await import("../src/researchSessions.mjs");
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-research-scope-"));
  try {
    const project = { userId: "u1", id: "default", metaDir: dataDir, rootDir: dataDir };
    const store = new ResearchSessionStore({ get: () => null, list: () => [] });
    const a = `src_${"a".repeat(32)}`;
    const b = `src_${"b".repeat(32)}`;
    // A conversation with no session yet is given an open-domain one: it is scoped before it has asked anything.
    const scoped = await store.setSourceScope(project, "ses_scope", [b, a, b]);
    assert.deepEqual([scoped.mode, scoped.agentId, [...scoped.sourceScope]], ["open-domain", null, [a, b]], "sorted, without repeats");
    assert.deepEqual([...(await store.get(project, "ses_scope")).sourceScope], [a, b], "read back from storage");
    const origin = { kind: 'frontier-event', id: 'a'.repeat(16), title: 'An event' };
    await store.setOriginReference(project, 'ses_scope', origin);
    // The binding is asserted again when the conversation is opened; the scope stays.
    await store.put(project, "ses_scope", { mode: "open-domain" });
    assert.deepEqual((await store.get(project, 'ses_scope')).originReference, origin);
    assert.deepEqual([...(await store.get(project, "ses_scope")).sourceScope], [a, b]);
    // Another session is not limited.
    assert.equal((await store.put(project, "ses_other", { mode: "open-domain" })).sourceScope, null);
    // An empty list is all of them again.
    assert.equal((await store.setSourceScope(project, "ses_scope", [])).sourceScope, null);
    assert.equal((await store.get(project, "ses_scope")).sourceScope, null);
    // What is not a document id is refused, and so is a scope past what `kb_search` takes.
    for (const bad of [["not-a-source"], [`src_${"A".repeat(32)}`], "src_x", [1], Array.from({ length: 51 }, (_, index) => `src_${String(index).padStart(32, "0")}`)]) {
      await assert.rejects(() => store.setSourceScope(project, "ses_scope", bad), (error) => error.code === "invalid_research_session");
    }
    assert.equal((await store.get(project, "ses_scope")).sourceScope, null, "a refusal changes nothing");
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the source-scope route refuses what it cannot check, and clears with an empty list", async () => {
  await withApp(async ({ base }) => {
    const put = (body, sessionId = "ses_route") => fetch(`${base}/api/research-sessions/${sessionId}/source-scope`, {
      method: "PUT", headers: { "Content-Type": "application/json", "X-Open-Science-Project": "default" }, body: JSON.stringify(body),
    });
    assert.equal((await put({ sourceIds: [] })).status, 200);
    const selected = await put({ sourceIds: [], sourceScopeMode: "selected" });
    assert.equal(selected.status, 200);
    assert.deepEqual((await selected.json()).data.sourceScope, []);
    const selectedGet = await fetch(`${base}/api/research-sessions/ses_route/source-scope`, { headers: { "X-Open-Science-Project": "default" } });
    assert.equal((await selectedGet.json()).data.sourceScopeMode, "selected");
    const cleared = (await (await put({ sourceIds: null })).json()).data;
    assert.deepEqual([cleared.sessionId, cleared.mode, cleared.sourceScope], ["ses_route", "open-domain", null]);
    // Only one field, and ids of the shape the knowledge base's own are.
    assert.equal((await put({ sourceIds: [], extra: 1 })).status, 400);
    assert.equal((await put({ sourceIds: ["nope"] })).status, 400);
    // A deployment with no source storage cannot say a document exists, so it does not scope to one.
    assert.equal((await put({ sourceIds: [`src_${"c".repeat(32)}`] })).status, 503);
    // The session is the researcher's own: the identity route still refuses a change.
    assert.equal((await putBinding(base, "ses_route", { mode: "open-domain" })).status, 200);
    assert.equal((await listBindings(base)).body.data.find((entry) => entry.sessionId === "ses_route").sourceScope, null);
  });
});

test("explicit selected-empty scope survives persistence and project mode clears it", async () => {
  const { ResearchSessionStore } = await import("../src/researchSessions.mjs");
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-selected-empty-"));
  const project = { id: "default", metaDir: dataDir };
  try {
    const sessions = new ResearchSessionStore();
    assert.deepEqual((await sessions.setSourceScope(project, "ses_empty", [], "selected")).sourceScope, []);
    assert.deepEqual((await sessions.get(project, "ses_empty")).sourceScope, []);
    assert.equal((await sessions.setSourceScope(project, "ses_empty", [], "project")).sourceScope, null);
  } finally { await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
