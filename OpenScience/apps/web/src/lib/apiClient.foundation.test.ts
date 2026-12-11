import { afterEach, expect, it, vi } from "vitest";

const json = (data: unknown) => new Response(JSON.stringify({ data }), { headers: { "Content-Type": "application/json" } });
const reference = `login_${"a".repeat(64)}`;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); window.localStorage.clear(); window.sessionStorage.clear(); });

async function client() {
  vi.resetModules();
  vi.stubEnv("VITE_OPEN_SCIENCE_API_URL", "/api");
  return import("./apiClient");
}

it("account session changes use CSRF and retaining this login does not clear the browser state", async () => {
  const api = await client();
  const ended = vi.fn();
  window.addEventListener(api.WEB_SESSION_ENDED_EVENT, ended);
  try {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      if (String(url).endsWith("/me")) return json({ csrfToken: "csrf-test-only" });
      if (String(url).includes("?")) return json({ items: [], nextCursor: "next" });
      return json({ revoked: 2, current: false });
    });
    const controller = new AbortController();
    const signal = controller.signal;
    api.setWebProjectId("deleted-project");
    expect(await api.listWebLoginSessions({ limit: 2, cursor: "opaque", signal })).toEqual({ items: [], nextCursor: "next" });
    await api.revokeWebLoginSession(reference, signal);
    await api.revokeOtherWebLoginSessions(signal);
    const changes = fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/me"));
    expect(changes.map(([url]) => url)).toEqual(["/api/account/sessions?limit=2&cursor=opaque", `/api/account/sessions/${reference}`, "/api/account/sessions/revoke-others"]);
    expect(changes.map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "DELETE", "POST"]);
    for (const [, init] of changes) {
      // The request carries the caller's cancellation: it ends when the caller's signal does (the deadline composes with it, UX-7).
      expect(init?.signal?.aborted).toBe(false);
      expect(init?.credentials).toBe("include");
      if (init?.method) expect(new Headers(init.headers).get("X-Open-Science-CSRF")).toBe("csrf-test-only");
      expect(init?.body).toBeUndefined();
    }
    controller.abort();
    for (const [, init] of changes) expect(init?.signal?.aborted).toBe(true);
    expect(ended).not.toHaveBeenCalled();
  } finally { window.removeEventListener(api.WEB_SESSION_ENDED_EVENT, ended); }
});

it("revoking the current session uses the deliberate sign-out event and drops cached identity", async () => {
  const api = await client();
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url => String(url).endsWith("/me")
    ? json({ csrfToken: "csrf-test-only", project: { id: "default" } }) : json({ revoked: 1, current: true }));
  await api.fetchWebMe();
  const ended = vi.fn();
  window.addEventListener(api.WEB_SESSION_ENDED_EVENT, ended, { once: true });
  await api.revokeWebLoginSession(reference);
  expect(ended).toHaveBeenCalledOnce();
  expect((ended.mock.calls[0][0] as CustomEvent).detail).toEqual({ deliberate: true });
  await api.fetchWebMe();
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/me"))).toHaveLength(2);
});

it("invalid references never reach DELETE account, and scoped knowledge search sends only named fields", async () => {
  const api = await client();
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url => String(url).endsWith("/me")
    ? json({ csrfToken: "csrf-test-only" }) : json({ projectId: "owned", mode: "empty", hits: [] }));
  for (const bad of ["..", "../..", "", `${reference}/../..`]) await expect(api.revokeWebLoginSession(bad)).rejects.toThrow("Invalid login-session reference");
  expect(fetchMock).not.toHaveBeenCalled();
  await api.searchWebKnowledgeBase("owned", { query: "evidence", sourceIds: [], sessionId: null, userId: "someone-else" } as unknown as Parameters<typeof api.searchWebKnowledgeBase>[1]);
  const call = fetchMock.mock.calls.at(-1);
  expect(call?.[0]).toBe("/api/kb/search");
  expect(new Headers(call?.[1]?.headers).get("X-Open-Science-Project")).toBe("owned");
  expect(new Headers(call?.[1]?.headers).get("X-Open-Science-CSRF")).toBe("csrf-test-only");
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({ query: "evidence", sourceIds: [], sessionId: null });
});

it("a revoked or expired caller is reported as a session failure instead of a successful logout", async () => {
  const api = await client();
  vi.spyOn(globalThis, "fetch").mockImplementation(async url => String(url).endsWith("/me")
    ? json({ csrfToken: "csrf-test-only" }) : new Response(JSON.stringify({ error: "Authentication required.", code: "unauthorized" }), {
      status: 401, headers: { "Content-Type": "application/json" },
    }));
  const ended = vi.fn();
  window.addEventListener(api.WEB_SESSION_ENDED_EVENT, ended, { once: true });
  await expect(api.revokeOtherWebLoginSessions()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
  expect((ended.mock.calls[0][0] as CustomEvent).detail).toEqual({ deliberate: false });
});

it("a wrong current password preserves the login, while a truly expired session still ends it", async () => {
  const api = await client();
  let code = "invalid_credentials";
  vi.spyOn(globalThis, "fetch").mockImplementation(async url => String(url).endsWith("/me")
    ? json({ csrfToken: "csrf-test-only" }) : new Response(JSON.stringify({ error: "Authentication failed.", code }), {
      status: 401, headers: { "Content-Type": "application/json" },
    }));
  const ended = vi.fn();
  window.addEventListener(api.WEB_SESSION_ENDED_EVENT, ended);
  try {
    await expect(api.changeWebPassword("test-only-wrong", "test-only-next-password")).rejects.toMatchObject({ status: 401, code: "invalid_credentials" });
    expect(ended).not.toHaveBeenCalled();
    code = "unauthorized";
    await expect(api.changeWebPassword("test-only-wrong", "test-only-next-password")).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(ended).toHaveBeenCalledOnce();
    expect((ended.mock.calls[0][0] as CustomEvent).detail).toEqual({ deliberate: false });
  } finally { window.removeEventListener(api.WEB_SESSION_ENDED_EVENT, ended); }
});
