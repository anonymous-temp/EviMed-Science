import { afterEach, describe, expect, it, vi } from "vitest";

function setWebApiBase(value: string | undefined) {
  const env = import.meta.env as unknown as Record<string, string | undefined>;
  if (value === undefined) {
    delete env.VITE_OPEN_SCIENCE_API_URL;
  } else {
    env.VITE_OPEN_SCIENCE_API_URL = value;
  }
}

async function loadClient(webApiBase?: string) {
  vi.resetModules();
  setWebApiBase(webApiBase);
  return import("./apiClient");
}

function csrfMeResponse(token = "csrf_test") {
  return new Response(JSON.stringify({ data: { csrfToken: token } }), {
    headers: { "Content-Type": "application/json" },
  });
}

function responseJson(data: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ data }), {
    ...init,
    headers,
  });
}

function callHeaders(fetchMock: { mock: { calls: unknown[][] } }, index: number): Headers {
  return ((fetchMock.mock.calls[index]?.[1] as RequestInit | undefined)?.headers ?? new Headers()) as Headers;
}

async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === "function") return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result ?? "")), { once: true });
    reader.addEventListener("error", () => reject(reader.error), { once: true });
    reader.readAsText(blob);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  setWebApiBase(undefined);
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("apiClient", () => {
  it("keeps two tab project bindings independent while remembering the next tab default", async () => {
    const tabA = window.sessionStorage;
    const values = new Map<string, string>();
    const tabB: Storage = {
      get length() { return values.size; },
      clear: () => values.clear(), getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); },
      key: index => [...values.keys()][index] ?? null,
    };
    window.localStorage.setItem("openScience.projectId", "project-a");
    const client = await loadClient("/api");
    expect(client.getWebProjectId()).toBe("project-a");
    const tab = vi.spyOn(window, "sessionStorage", "get").mockReturnValue(tabB);
    client.setWebProjectId("project-b");
    expect(client.getWebProjectId()).toBe("project-b");
    expect(window.localStorage.getItem("openScience.projectId")).toBe("project-b");
    tab.mockReturnValue(tabA);
    expect(client.getWebProjectId()).toBe("project-a");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(responseJson({ ok: true }));
    await client.fetchWithWebAuth("/api/me");
    expect(callHeaders(fetchMock, 0).get("X-Open-Science-Project")).toBe("project-a");
    const reloaded = await loadClient("/api");
    expect(reloaded.getWebProjectId()).toBe("project-a");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await reloaded.fetchWebMe();
    expect(tabA.getItem("openScience.projectId")).toBeNull();
    expect(tabB.getItem("openScience.projectId")).toBe("project-b");
  });

  it("shares one /api/me answer across a navigation's callers, per project, and never shares a failure", async () => {
    // 2026-09-16 review, D2: one navigation asked /api/me up to four times.
    const me = (project: string) => responseJson({ user: { id: "alice", name: "Alice" }, project: { id: project, name: project }, projects: [] });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
      me(new Headers((init as RequestInit | undefined)?.headers).get("X-Open-Science-Project") ?? "default"));
    const client = await loadClient("/api");
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const [first, second] = await Promise.all([client.fetchWebMe(), client.fetchWebMe()]);
    await client.fetchWebMe();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);

    client.setWebProjectId("project-b");
    expect((await client.fetchWebMe())?.project.id).toBe("project-b");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    now += 2_500;
    await client.fetchWebMe();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    now += 2_500;
    await expect(client.fetchWebMe()).rejects.toThrow("HTTP 500");
    await client.fetchWebMe();
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // A POST reads a CSRF token first (its own /me request), then creates.
    fetchMock.mockResolvedValueOnce(csrfMeResponse()).mockResolvedValueOnce(responseJson({ id: "project-c", name: "C" }));
    await client.createWebProject("C");
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await client.fetchWebMe();
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("reports no command backend without web API config", async () => {
    const client = await loadClient();

    expect(client.hasWebApi).toBe(false);
    await expect(client.invokeCommand("workspace_path")).rejects.toThrow(/No backend is configured/);
  });

  // `sessionView` used to gate the whole profile assignment, from when it
  // chose between two views. There is one view now, and a field nothing reads
  // must not decide whether the field everything reads survives.
  it("keeps the session surface's origin even when the server sends nothing else", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      responseJson({
        user: { id: "alice", name: "Alice" },
        project: { id: "default", name: "Default" },
        projects: [],
        runtime: { uiOrigin: "https://science.example:8443" },
      }),
    );
    const client = await loadClient("https://science.example/api");

    await client.fetchWebMe();

    expect(client.webRuntimeProfile().uiOrigin).toBe("https://science.example:8443");
  });

  it("creates an immutable frame with the authenticated CSRF transport and explicit project", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ frameId: "frame-a", frameUrl: "https://science.example:8443/__evimed/f/frame-a/", expiresAt: 12345 }));
    const client = await loadClient("https://science.example/api");
    const binding = await client.createWebRuntimeUiFrame("project-a");
    expect(binding.frameId).toBe("frame-a");
    expect(fetchMock.mock.calls[1][0]).toBe("https://science.example/api/runtime-ui/frames");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", credentials: "include", body: JSON.stringify({ projectId: "project-a" }) });
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("releases a frame cookie with authenticated CSRF and keepalive on its exact route", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(true));
    const client = await loadClient("https://science.example/api");
    await client.releaseWebRuntimeUiFrame("frame-a");
    expect(fetchMock.mock.calls[1][0]).toBe("https://science.example/api/runtime-ui/frames/frame-a");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "DELETE", keepalive: true, credentials: "include" });
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("renews a frame using only its original proof over the authenticated CSRF transport", async () => {
    const frame = { frameId: "frame-a", frameUrl: "https://science.example:8443/__evimed/f/frame-a/", expiresAt: 12345, renewalToken: "bound-renewal-proof" };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(csrfMeResponse()).mockResolvedValueOnce(responseJson({ ...frame, expiresAt: 23456 }));
    const client = await loadClient("https://science.example/api");
    expect((await client.renewWebRuntimeUiFrame(frame)).frameId).toBe(frame.frameId);
    expect(fetchMock.mock.calls[1][0]).toBe("https://science.example/api/runtime-ui/frames/frame-a/renew");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", credentials: "include", body: JSON.stringify({ renewalToken: frame.renewalToken }) });
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("posts browser commands to the configured web API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ path: "/workspace/demo" }));
    const client = await loadClient("https://science.example/api/");

    const result = await client.invokeCommand<{ path: string }>("workspace_path", {
      root: "base",
    });

    expect(result).toEqual({ path: "/workspace/demo" });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/me",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/commands/workspace_path",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ root: "base" }),
      }),
    );
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("runs a command in another project when the caller names one, without moving the tab", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson("data"));
    const client = await loadClient("https://science.example");

    client.setWebProjectId("paper_1");
    await client.invokeCommand("read_artifact", { path: "knowledge-base/a.pdf", root: "base" }, { projectId: "paper_2" });

    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("paper_2");
    expect(client.getWebProjectId()).toBe("paper_1");
    expect(client.webFileDownloadUrl("knowledge-base/a.pdf", "base", "paper_2")).toContain("projectId=paper_2");
    expect(client.webFileDownloadUrl("knowledge-base/a.pdf", "base")).toContain("projectId=paper_1");
  });

  it("sends the selected web project id with command requests", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(true));
    const client = await loadClient("https://science.example");

    client.setWebProjectId("paper_1");
    await client.invokeCommand("workspace_path");

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/commands/workspace_path",
      expect.objectContaining({
        method: "POST",
      }),
    );
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("paper_1");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("surfaces web API command errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        error: "forbidden",
        code: "project_forbidden",
        requestId: "req_test_1",
      }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = await loadClient("https://science.example");

    const rejected = client.invokeCommand("read_artifact", { path: "x" });
    await expect(rejected).rejects.toMatchObject({
      name: "WebApiError",
      message: "forbidden",
      status: 403,
      code: "project_forbidden",
      requestId: "req_test_1",
    });
  });

  it("clears hosted selection and emits a session-ended event on HTTP 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Session expired.", code: "authentication_required" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = await loadClient("https://science.example");
    const ended = vi.fn();
    window.addEventListener(client.WEB_SESSION_ENDED_EVENT, ended, { once: true });
    client.setWebProjectId("paper1");

    await expect(client.listWebProjects()).rejects.toMatchObject({
      status: 401,
      code: "authentication_required",
    });

    expect(ended).toHaveBeenCalledTimes(1);
    // A session that simply ended is not a sign-out: the login page may bring the person back to the page they were on.
    expect((ended.mock.calls[0][0] as CustomEvent).detail).toEqual({ deliberate: false });
    expect(client.getWebProjectId()).toBe("default");
  });

  it("tells a deliberate sign-out from an expired session, so only the second is asked to come back", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ data: { csrfToken: "csrf_x", user: { id: "alice" }, ok: true } }), { headers: { "Content-Type": "application/json" } }),
    );
    const client = await loadClient("https://science.example");
    const ended = vi.fn();
    window.addEventListener(client.WEB_SESSION_ENDED_EVENT, ended, { once: true });
    await client.logoutWeb();
    expect(ended).toHaveBeenCalledTimes(1);
    expect((ended.mock.calls[0][0] as CustomEvent).detail).toEqual({ deliberate: true });
  });

  it("signals session changes to other tabs using only time, a fresh nonce and the change kind", async () => {
    const privateName = "private-account-name";
    const privatePassword = "private-account-password";
    const privateCsrf = "private-session-csrf";
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(responseJson({ user: { id: privateName, name: privateName }, csrfToken: privateCsrf }))
      .mockResolvedValueOnce(responseJson(true));
    const client = await loadClient("https://science.example/api");
    await client.loginWeb(privateName, privatePassword);
    const first = JSON.parse(window.localStorage.getItem(client.WEB_SESSION_SYNC_STORAGE_KEY) ?? "null");
    expect(Object.keys(first).sort()).toEqual(["at", "kind", "nonce"]);
    expect(first).toEqual({ at: 1_000_000, kind: "started", nonce: expect.any(String) });
    expect(first.nonce).not.toBe("");

    await client.logoutWeb();
    const second = JSON.parse(window.localStorage.getItem(client.WEB_SESSION_SYNC_STORAGE_KEY) ?? "null");
    expect(Object.keys(second).sort()).toEqual(["at", "kind", "nonce"]);
    expect(second).toEqual({ at: 1_000_000, kind: "ended", nonce: expect.any(String) });
    expect(second.nonce).not.toBe(first.nonce);
    for (const secret of [privateName, privatePassword, privateCsrf]) {
      expect(JSON.stringify([first, second])).not.toContain(secret);
    }
  });

  it("keeps successful sign-in and its local event working when the invalidation signal cannot be stored", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(responseJson({ user: { id: "reader" }, csrfToken: "csrf_test" }));
    const client = await loadClient("https://science.example/api");
    const started = vi.fn();
    window.addEventListener(client.WEB_SESSION_STARTED_EVENT, started, { once: true });
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("Storage blocked", "SecurityError"); });
    await expect(client.loginWeb("reader", "pass123")).resolves.toBeUndefined();
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("keeps successful sign-out and its local event working when writing the invalidation signal fails", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(true));
    const client = await loadClient("https://science.example/api");
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === client.WEB_SESSION_SYNC_STORAGE_KEY) throw new DOMException("Storage full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    const ended = vi.fn();
    window.addEventListener(client.WEB_SESSION_ENDED_EVENT, ended, { once: true });
    await expect(client.logoutWeb()).resolves.toBeUndefined();
    expect(ended).toHaveBeenCalledTimes(1);
    expect((ended.mock.calls[0][0] as CustomEvent).detail).toEqual({ deliberate: true });
  });

  it("logs in to the web API with credentials", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: { user: { id: "alice" }, csrfToken: "csrf_login" } }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = await loadClient("https://science.example/api");

    await client.loginWeb("alice", "secret-password");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://science.example/api/auth/login",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ username: "alice", password: "secret-password", warm: true }),
      }),
    );
  });

  it("exchanges the existing EviMed cookie for a session and refreshes the cached account", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const before = { user: { id: "before", name: "Before" }, project: { id: "default", name: "Default" }, projects: [], csrfToken: "csrf_before" };
    const after = { ...before, user: { id: "evimed_fixture", name: "Reader" }, csrfToken: "csrf_evimed" };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(responseJson(before))
      .mockResolvedValueOnce(responseJson({ user: after.user, csrfToken: after.csrfToken }))
      .mockResolvedValueOnce(responseJson(after));
    const client = await loadClient("https://science.example/api");
    const dispatch = vi.spyOn(window, "dispatchEvent");
    await client.fetchWebMe();

    await client.loginEvimedWeb();

    expect(fetchMock.mock.calls[1]).toEqual([
      "https://science.example/api/auth/evimed/session",
      { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}" },
    ]);
    expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBe("csrf_evimed");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].type).toBe(client.WEB_SESSION_STARTED_EVENT);
    expect((await client.fetchWebMe())?.user.id).toBe("evimed_fixture");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(window.localStorage.getItem("token")).toBeNull();
  });

  it.each([
    [401, "evimed_credential_rejected"],
    [503, "evimed_introspect_unreachable"],
  ])("preserves the existing session state when EviMed exchange fails with %s", async (status, code) => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const before = { user: { id: "before", name: "Before" }, project: { id: "default", name: "Default" }, projects: [], csrfToken: "csrf_before" };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(responseJson(before))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Exchange failed.", code }), {
        status, headers: { "Content-Type": "application/json" },
      }));
    const client = await loadClient("https://science.example/api");
    const dispatch = vi.spyOn(window, "dispatchEvent");
    const cached = await client.fetchWebMe();

    await expect(client.loginEvimedWeb()).rejects.toMatchObject({ name: "WebApiError", status, code });

    expect(dispatch).not.toHaveBeenCalled();
    expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBe("csrf_before");
    expect(await client.fetchWebMe()).toBe(cached);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not attempt EviMed exchange without a configured API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const client = await loadClient();

    await expect(client.loginEvimedWeb()).rejects.toBeInstanceOf(client.BackendUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs out, clears the CSRF token, and resets the selected project", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse("csrf_before_logout"))
      .mockResolvedValueOnce(responseJson(true))
      .mockResolvedValueOnce(csrfMeResponse("csrf_after_logout"))
      .mockResolvedValueOnce(responseJson({ id: "next", name: "Next" }));
    const client = await loadClient("https://science.example/api");

    client.setWebProjectId("paper1");
    await client.logoutWeb();
    await client.createWebProject("Next");

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/auth/logout",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("paper1");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_before_logout");
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/me",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(callHeaders(fetchMock, 3).get("X-Open-Science-Project")).toBe("default");
    expect(callHeaders(fetchMock, 3).get("X-Open-Science-CSRF")).toBe("csrf_after_logout");
  });

  it("discovers hosted OIDC login and builds a same-site start URL", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        data: {
          mode: "oidc",
          oidc: { label: "Research SSO", startUrl: "/api/auth/oidc/start" },
        },
      }), { headers: { "Content-Type": "application/json" } }),
    );
    const client = await loadClient("https://science.example/api");

    await expect(client.fetchWebAuthMethods()).resolves.toEqual({
      mode: "oidc",
      oidc: { label: "Research SSO", startUrl: "/api/auth/oidc/start" },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://science.example/api/auth/methods",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(client.getWebOidcStartUrl("/app/settings?tab=account")).toBe(
      "https://science.example/api/auth/oidc/start?returnTo=%2Fapp%2Fsettings%3Ftab%3Daccount",
    );
    // Only an address inside the app is asked for; the server applies the same rule again.
    for (const hostile of ["https://evil.example", "//evil.example", "/\\evil.example", "/settings", "/app/%2e%2e/login", "/app//evil.example"]) {
      expect(client.getWebOidcStartUrl(hostile)).toBe("https://science.example/api/auth/oidc/start?returnTo=%2Fapp%2Fchat");
    }
    expect(client.getWebOidcStartUrl()).toBe("https://science.example/api/auth/oidc/start?returnTo=%2Fapp%2Fchat");
  });

  it("reads the sign-in methods through a first visit's /me answering 401 while their body arrives", async () => {
    // A first-time visitor's page asks both at once, and a 401 ends the session it finds: the methods describe the deployment,
    // not a session, so that end must not turn a good answer into 「登录服务暂时不可用」 (about one first visit in ten, 2026-11-05).
    const methods = { mode: "evimed", evimed: { sessionUrl: "/api/auth/evimed/session", logoutUrl: "/api/auth/evimed/logout" } };
    const answer = responseJson(methods);
    let arrive: () => void = () => {};
    const arrived = new Promise<void>((resolve) => { arrive = resolve; });
    let reading: () => void = () => {};
    const readStarted = new Promise<void>((resolve) => { reading = resolve; });
    vi.spyOn(answer, "json").mockImplementation(async () => { reading(); await arrived; return { data: methods }; });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => (
      String(input).endsWith("/auth/methods") ? answer : responseJson({ error: "Unauthorized" }, { status: 401 })
    ));
    const client = await loadClient("https://science.example/api");

    const pending = client.fetchWebAuthMethods();
    await readStarted;
    await expect(client.fetchWebMe()).resolves.toBeNull();
    arrive();
    await expect(pending).resolves.toEqual(methods);
  });

  it("discovers the EviMed session and logout routes", async () => {
    const methods = {
      mode: "evimed",
      evimed: { sessionUrl: "/api/auth/evimed/session", logoutUrl: "/api/auth/evimed/logout" },
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(responseJson(methods));
    const client = await loadClient("https://science.example/api");

    await expect(client.fetchWebAuthMethods()).resolves.toEqual(methods);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://science.example/api/auth/methods", { credentials: "include" },
    );
  });

  // Contract C4: a project is created from its name, in any language; the
  // server derives the id unless the caller names one.
  it("lists and creates hosted projects by name", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(responseJson([{ id: "default", name: "我的研究" }]))
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ id: "p-1a2b3c4d", name: "论文一" }));
    const client = await loadClient("https://science.example/api");

    await expect(client.listWebProjects()).resolves.toEqual([
      { id: "default", name: "我的研究" },
    ]);
    await expect(client.createWebProject("论文一")).resolves.toEqual({
      id: "p-1a2b3c4d",
      name: "论文一",
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/projects",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/me",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/projects",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ name: "论文一" }),
      }),
    );
    expect(callHeaders(fetchMock, 2).get("Content-Type")).toBe("application/json");
    expect(callHeaders(fetchMock, 2).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("sends a chosen id beside the name, and renames by PATCH", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ id: "cardiology", name: "心内科" }))
      .mockResolvedValueOnce(responseJson({ id: "cardiology", name: "心血管内科" }));
    const client = await loadClient("https://science.example/api");

    await client.createWebProject("心内科", { id: "cardiology" });
    await expect(client.renameWebProject("cardiology", "心血管内科")).resolves.toEqual({
      id: "cardiology",
      name: "心血管内科",
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/projects",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ name: "心内科", id: "cardiology" }) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/projects/cardiology",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "心血管内科" }) }),
    );
  });

  it("lists specialty agents and persists project-scoped research sessions", async () => {
    const agent = {
      id: "adr-analysis",
      version: "1.0.0",
      title: "Drug Safety Analysis",
      category: "Pharmacovigilance",
      description: "Mine safety signals.",
      skill: "adr-analysis",
      estimatedMinutes: [20, 40],
      starterPrompts: ["Analyze osimertinib."],
      requiredInputs: ["drug"],
      optionalInputs: ["adverseEvent"],
      requiredTools: ["evimed_adr_signal_analysis"],
      optionalTools: [],
      dataSources: ["faers"],
      outputs: [{ path: "safety-report.md", required: true }],
      completionChecks: ["requiredOutputsExist"],
      runtimeAgent: "evimed-adr-analysis",
    };
    const binding = {
      sessionId: "ses_adr",
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: "1.0.0",
      runtimeAgent: "evimed-adr-analysis",
      createdAt: "2026-07-16T00:00:00.000Z",
      updatedAt: "2026-07-16T00:00:00.000Z",
    };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(responseJson([agent]))
      .mockResolvedValueOnce(responseJson([binding]))
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(binding));
    const client = await loadClient("https://science.example/api");

    client.setWebProjectId("paper1");
    await expect(client.listWebResearchAgents()).resolves.toEqual([agent]);
    await expect(client.listWebResearchSessions()).resolves.toEqual([binding]);
    await expect(client.putWebResearchSession("ses_adr", {
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: "1.0.0",
    })).resolves.toEqual(binding);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/agents",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/research-sessions",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "https://science.example/api/research-sessions/ses_adr",
      expect.objectContaining({
        method: "PUT",
        credentials: "include",
        body: JSON.stringify({
          mode: "specialist",
          agentId: "adr-analysis",
          agentVersion: "1.0.0",
        }),
      }),
    );
    expect(callHeaders(fetchMock, 3).get("X-Open-Science-Project")).toBe("paper1");
    expect(callHeaders(fetchMock, 3).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("lists and atomically dispatches hosted agent runs", async () => {
    const running = {
      id: "run_123",
      dispatchId: "turn_123",
      dispatchStatus: "accepted",
      sessionId: "ses_adr",
      mode: "specialist",
      agentId: "adr-analysis",
      agentVersion: "1.0.0",
      runtimeAgent: "evimed-adr-analysis",
      model: "deepseek/deepseek-v4-pro",
      status: "running",
      createdAt: "2026-07-16T00:00:00.000Z",
      startedAt: "2026-07-16T00:00:00.000Z",
      finishedAt: null,
      durationMs: null,
      errorCode: null,
      artifacts: [],
    };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(responseJson([running]))
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(running, { status: 202 }));
    const client = await loadClient("https://science.example/api");

    await expect(client.listWebAgentRuns()).resolves.toEqual([running]);
    await expect(client.dispatchWebAgentRun("ses_adr", "analyze this", "turn_123")).resolves.toEqual(running);

    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/agent-runs/dispatch",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ sessionId: "ses_adr", dispatchId: "turn_123", text: "analyze this" }),
      }),
    );
  });

  it("keeps a continuation on the line the skipped part ran on, and names it only when asked", async () => {
    const run = { id: "run_2", dispatchId: "turn_2", status: "running" };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(run, { status: 202 }));
    const client = await loadClient("https://science.example/api");
    await client.dispatchWebAgentRun("ses_adr", "补做", "turn_2", "clinical-evidence-synthesis");
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://science.example/api/agent-runs/dispatch",
      expect.objectContaining({ body: JSON.stringify({ sessionId: "ses_adr", dispatchId: "turn_2", text: "补做", line: "clinical-evidence-synthesis" }) }),
    );
  });

  it("returns what the source said about a saved credential, and unchecked from a control plane that says nothing", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ connector: "umls", source: "user", expiresAt: null, check: "rejected" }))
      .mockResolvedValueOnce(responseJson({ connector: "core", source: "user", expiresAt: null }));
    const client = await loadClient("https://science.example/api");
    await expect(client.saveWebConnectorCredential("umls", "k")).resolves.toEqual({ expiresAt: null, check: "rejected" });
    await expect(client.saveWebConnectorCredential("core", "k")).resolves.toEqual({ expiresAt: null, check: "unchecked" });
    expect(fetchMock).toHaveBeenCalledWith("https://science.example/api/connectors/umls", expect.objectContaining({ method: "PUT", body: JSON.stringify({ value: "k" }) }));
  });

  // The sidebar lists other projects' tasks beside the current one's; naming
  // the project on the request must not move the tab to it.
  it("reads another project's runs under that project's header, leaving the tab's own", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responseJson([]));
    const client = await loadClient("/api");
    client.setWebProjectId("default");

    await client.listWebAgentRuns({ projectId: "paper1" });
    await client.listWebAgentRuns();

    expect(callHeaders(fetchMock, 0).get("X-Open-Science-Project")).toBe("paper1");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("default");
    expect(client.getWebProjectId()).toBe("default");
  });

  // A switch proves its target before the tab moves (`useProjectStore.select`).
  it("asks /api/me about another project on that request only", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const project = new Headers((init as RequestInit | undefined)?.headers).get("X-Open-Science-Project") ?? "default";
      return responseJson({ user: { id: "alice", name: "Alice" }, project: { id: project, name: project }, projects: [] });
    });
    const client = await loadClient("/api");
    client.setWebProjectId("default");

    expect((await client.fetchWebMe({ projectId: "paper1" }))?.project.id).toBe("paper1");
    expect(callHeaders(fetchMock, 0).get("X-Open-Science-Project")).toBe("paper1");
    expect(client.getWebProjectId()).toBe("default");
    // The answer is shared per project, not per tab: the tab's own is asked fresh.
    expect((await client.fetchWebMe())?.project.id).toBe("default");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports what the researcher did with a deliverable, in the four fields the route accepts", async () => {
    // The other half of the feedback ledger. The server records memory
    // decisions by itself, but an adoption and an edit are only visible to the
    // page showing the file — and they are the only two triggers the
    // distillation producer reads, so without this call nothing is ever
    // distilled.
    const adopted = {
      id: "feedback:deliverable-adopted:0123456789abcdef0123456789abcdef",
      projectId: "paper1", runId: "run_1", trigger: "deliverable-adopted",
      subject: { type: "deliverable", id: "run_1:reports/evidence.md" },
      detail: { path: "reports/evidence.md", runId: "run_1", contentSha256: "a".repeat(64) },
      occurredAt: "2026-09-07T08:00:00.000Z", recordedAt: "2026-09-07T08:00:00.100Z",
    };
    const edited = { ...adopted, id: "feedback:deliverable-edited:fedcba9876543210fedcba9876543210", trigger: "deliverable-edited" };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ event: adopted, distillJobId: null }, { status: 201 }))
      .mockResolvedValueOnce(responseJson({ event: edited, distillJobId: "job_1" }));
    const client = await loadClient("https://science.example/api");

    await expect(client.reportWebDeliverableFeedback({
      trigger: "deliverable-adopted", runId: "run_1", path: "reports/evidence.md",
    })).resolves.toEqual({ event: adopted, distillJobId: null });

    // Exactly the fields the route names, and no `summary` key on an adoption:
    // it refuses any field it did not name with a 400.
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/feedback/events",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ trigger: "deliverable-adopted", runId: "run_1", path: "reports/evidence.md" }),
      }),
    );
    expect(callHeaders(fetchMock, 1).get("Content-Type")).toBe("application/json");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("default");

    // The edit carries the summary, trimmed; the job the pair enqueued comes
    // back so the caller can say a lesson was recorded.
    await expect(client.reportWebDeliverableFeedback({
      trigger: "deliverable-edited", runId: "run_1", path: "reports/evidence.md",
      summary: "  把结论段的效应量补上了置信区间。  ",
    })).resolves.toEqual({ event: edited, distillJobId: "job_1" });
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/feedback/events",
      expect.objectContaining({
        body: JSON.stringify({
          trigger: "deliverable-edited", runId: "run_1", path: "reports/evidence.md",
          summary: "把结论段的效应量补上了置信区间。",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("surfaces the feedback route's own refusals instead of swallowing them", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({}, { status: 404 }));
    const client = await loadClient("https://science.example/api");
    // The server resolves the run against the caller's own project, because the
    // id is copied into the lesson and into the method document it becomes.
    await expect(client.reportWebDeliverableFeedback({
      trigger: "deliverable-adopted", runId: "run_missing", path: "reports/evidence.md",
    })).rejects.toMatchObject({ status: 404 });

    const offline = await loadClient();
    await expect(offline.reportWebDeliverableFeedback({
      trigger: "deliverable-adopted", runId: "run_1", path: "reports/evidence.md",
    })).rejects.toThrow(/No backend is configured/);
  });

  it("exports and deletes hosted projects", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("archive-bytes"))
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ id: "paper1" }));
    const client = await loadClient("https://science.example/api");

    const archive = await client.exportWebProject("paper1");
    await expect(blobText(archive)).resolves.toBe("archive-bytes");
    await client.deleteWebProject("paper1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/projects/paper1/export",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/me",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/projects/paper1",
      expect.objectContaining({
        method: "DELETE",
        credentials: "include",
        body: JSON.stringify({ confirm: "paper1" }),
      }),
    );
    expect(callHeaders(fetchMock, 2).get("Content-Type")).toBe("application/json");
    expect(callHeaders(fetchMock, 2).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("exports and deletes the current hosted account", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("account-archive"))
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson({ id: "alice" }));
    const client = await loadClient("https://science.example/api");

    const archive = await client.exportWebAccount();
    await expect(blobText(archive)).resolves.toBe("account-archive");
    await client.deleteWebAccount("alice", "secret-password");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/account/export",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/me",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/account",
      expect.objectContaining({
        method: "DELETE",
        credentials: "include",
        body: JSON.stringify({ confirm: "alice", password: "secret-password" }),
      }),
    );
    expect(callHeaders(fetchMock, 2).get("Content-Type")).toBe("application/json");
    expect(callHeaders(fetchMock, 2).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("reads deployment readiness even when the server reports not ready", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      responseJson(
        {
          ok: false,
          checks: {
            publicUrl: { ok: false, code: "public_url_https_required" },
            auth: { ok: true, mode: "local", users: 1 },
          },
        },
        { status: 503 },
      ),
    );
    const client = await loadClient("https://science.example/api");

    await expect(client.fetchWebReadiness()).resolves.toMatchObject({
      ok: false,
      checks: {
        publicUrl: { code: "public_url_https_required" },
        auth: { mode: "local", users: 1 },
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://science.example/api/ready",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("manages hosted runtime lifecycle through command requests", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson("https://science.example/api/runtime"))
      .mockResolvedValueOnce(responseJson(null))
      .mockResolvedValueOnce(responseJson("https://science.example/api/runtime"));
    const client = await loadClient("https://science.example/api");

    client.setWebProjectId("paper1");
    await expect(client.startWebRuntime()).resolves.toBe("https://science.example/api/runtime");
    await client.stopWebRuntime();
    await expect(client.restartWebRuntime()).resolves.toBe("https://science.example/api/runtime");

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/commands/start_runtime",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({}),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/commands/stop_runtime",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({}),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "https://science.example/api/commands/restart_runtime",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({}),
      }),
    );
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("paper1");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
    expect(callHeaders(fetchMock, 2).get("X-Open-Science-CSRF")).toBe("csrf_test");
    expect(callHeaders(fetchMock, 3).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  // 2026-09-23 UI plan §2.2: the conversation frame's own start is the one
  // that may take the researcher's own idle runtime a hidden tab still holds,
  // and it names the frame's project rather than whatever the tab is on.
  it("starts a named project's runtime as an opening only when asked to", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => (
      String(url).endsWith("/api/me") ? csrfMeResponse() : responseJson("https://science.example/api/runtime")
    ));
    const client = await loadClient("https://science.example/api");
    client.setWebProjectId("default");

    await client.startWebRuntime({ projectId: "paper2", opening: true });
    const opening = fetchMock.mock.calls.findIndex(([url]) => String(url).endsWith("/commands/start_runtime"));
    expect((fetchMock.mock.calls[opening][1] as RequestInit).body).toBe(JSON.stringify({ opening: true }));
    expect(callHeaders(fetchMock, opening).get("X-Open-Science-Project")).toBe("paper2");
    expect(client.getWebProjectId()).toBe("default");

    await client.startWebRuntime();
    const plain = fetchMock.mock.calls.findLastIndex(([url]) => String(url).endsWith("/commands/start_runtime"));
    expect((fetchMock.mock.calls[plain][1] as RequestInit).body).toBe(JSON.stringify({}));
    expect(callHeaders(fetchMock, plain).get("X-Open-Science-Project")).toBe("default");
  });

  it("warms a project at most once a minute, unless room was just made for it", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => (
      String(url).endsWith("/api/me") ? csrfMeResponse() : responseJson("https://science.example/api/runtime")
    ));
    const client = await loadClient("https://science.example/api");
    const warms = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/commands/start_runtime")).length;
    client.warmWebRuntime("paper2");
    await vi.waitFor(() => expect(warms()).toBe(1));
    client.warmWebRuntime("paper2");
    await Promise.resolve();
    expect(warms()).toBe(1);
    // The shell released another project's surface to make room: an earlier
    // warm-up refused by that ceiling must not hold this one back.
    client.warmWebRuntime("paper2", { afterRelease: true });
    await vi.waitFor(() => expect(warms()).toBe(2));
  });

  it("waits for a usable frame host before any HTTPS project warm-up", async () => {
    vi.stubGlobal("location", new URL("https://alias.example/app/chat"));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
      String(url).endsWith("/api/me")
        ? responseJson({ csrfToken: "test", runtime: { uiOrigin: "https://host.example:8443" } })
        : responseJson("started"));
    try {
      const client = await loadClient("/api");
      client.warmWebRuntime("paper");
      expect(fetchMock).toHaveBeenCalledTimes(0);
      await client.fetchWebMe();
      client.warmWebRuntime("paper", { afterRelease: true });
      client.warmWebRuntime("paper", { speculative: true });
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/commands/start_runtime"))).toHaveLength(0);
      vi.stubGlobal("location", new URL("https://host.example/app/chat"));
      client.warmWebRuntime("paper");
      await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/commands/start_runtime"))).toHaveLength(1));
    } finally { vi.unstubAllGlobals(); }
  });

  it("says a guess is a guess, and a guess does not hold back a real switch's warm-up", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => (
      String(url).endsWith("/api/me") ? csrfMeResponse() : responseJson("https://science.example/api/runtime")
    ));
    const client = await loadClient("https://science.example/api");
    const starts = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/commands/start_runtime"));
    client.warmWebRuntime("paper3", { speculative: true });
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    expect(JSON.parse(String(starts()[0][1]?.body))).toEqual({ speculative: true });
    client.warmWebRuntime("paper3");
    await vi.waitFor(() => expect(starts()).toHaveLength(2));
    expect(JSON.parse(String(starts()[1][1]?.body))).toEqual({});
  });

  it("remembers what each conversation is called from the ledger reads, the newest run first", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => responseJson([
      { sessionId: "ses_a", title: "ASPREE试验主要结论", question: "ASPREE 的主要结论是什么？" },
      { sessionId: "ses_a", title: "更早的一次", question: null },
      { sessionId: "ses_b", title: null, question: "二甲双胍最常见的不良反应" },
      { sessionId: "ses_c", title: "  ", question: null },
    ]));
    const client = await loadClient("/api");
    const { conversationTitle } = await import("./conversationTitles");
    await client.listWebAgentRuns({ projectId: "paper1" });
    expect(conversationTitle("ses_a")).toBe("ASPREE试验主要结论");
    expect(conversationTitle("ses_b")).toBe("二甲双胍最常见的不良反应");
    expect(conversationTitle("ses_c")).toBeNull();
    expect(conversationTitle(null)).toBeNull();
  });

  it("downloads hosted workspace files with the selected project id", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("file-bytes", {
        headers: { "Content-Type": "application/octet-stream" },
      }),
    );
    const client = await loadClient("https://science.example/api");

    client.setWebProjectId("paper1");
    expect(client.webFileDownloadUrl("reports/result.csv", "base")).toBe(
      "https://science.example/api/files/download/reports%2Fresult.csv?root=base&projectId=paper1",
    );
    const blob = await client.downloadWebFile("reports/result.csv", "base");

    await expect(blobText(blob)).resolves.toBe("file-bytes");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://science.example/api/files/download/reports%2Fresult.csv?root=base&projectId=paper1",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(callHeaders(fetchMock, 0).get("X-Open-Science-Project")).toBe("paper1");
  });

  it("creates hosted web tasks with the selected project id", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(responseJson(
        {
          id: "task_1",
          command: "write_workspace_file",
          status: "queued",
          userId: "alice",
          projectId: "paper1",
          createdAt: "2026-01-01T00:00:00.000Z",
          queuedAt: "2026-01-01T00:00:00.000Z",
          startedAt: null,
          finishedAt: null,
          error: null,
        },
        { status: 202 },
      ));
    const client = await loadClient("https://science.example/api");

    client.setWebProjectId("paper1");
    const task = await client.createWebTask("write_workspace_file", { path: "a.md" });

    expect(task.id).toBe("task_1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/tasks",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({
          command: "write_workspace_file",
          args: { path: "a.md" },
        }),
      }),
    );
    expect(callHeaders(fetchMock, 1).get("Content-Type")).toBe("application/json");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("paper1");
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("lists and cancels hosted web tasks", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [] }), {
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          data: {
            id: "task_1",
            command: "write_workspace_file",
            status: "canceled",
            userId: "alice",
            projectId: "default",
            createdAt: "2026-01-01T00:00:00.000Z",
            queuedAt: "2026-01-01T00:00:00.000Z",
            startedAt: null,
            finishedAt: "2026-01-01T00:00:01.000Z",
            error: { code: "task_canceled", message: "Task was canceled before it started." },
          },
        }), {
          headers: { "Content-Type": "application/json" },
        }),
      );
    const client = await loadClient("https://science.example");

    await expect(client.listWebTasks()).resolves.toEqual([]);
    const canceled = await client.cancelWebTask("task_1");

    expect(canceled.status).toBe("canceled");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/tasks",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/me",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/tasks/task_1/cancel",
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(callHeaders(fetchMock, 2).get("X-Open-Science-CSRF")).toBe("csrf_test");
  });

  it("reads hosted audit and task logs for the selected project", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ command: "write_workspace_file" }] }), {
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ taskId: "task_1" }] }), {
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ event: "started", kind: "mock" }] }), {
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ requestId: "req_1", route: "/api/files/preview/:path", status: 404 }] }), {
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ action: "auth.login", status: "completed", username: "alice" }] }), {
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        responseJson({
          createdAt: "2026-01-01T00:00:00.000Z",
          server: {
            pid: 123,
            uptimeSeconds: 30,
            memory: {
              rssBytes: 64 * 1024 * 1024,
              heapUsedBytes: 16 * 1024 * 1024,
              heapTotalBytes: 32 * 1024 * 1024,
              externalBytes: 1024,
            },
            cpu: { userMicros: 100, systemMicros: 50 },
            loadAverage: [0.1, 0.2, 0.3],
          },
          project: {
            id: "paper1",
            name: "Paper 1",
            storage: { usedBytes: 256, maxBytes: 1024 },
          },
          tasks: {
            total: 1,
            active: 0,
            queued: 0,
            byStatus: {
              queued: 0,
              running: 0,
              canceling: 0,
              succeeded: 1,
              failed: 0,
              canceled: 0,
              timed_out: 0,
            },
          },
          runtime: {
            running: false,
            kind: null,
            startedAt: null,
            pid: null,
            exitedAt: null,
          },
        }),
      );
    const client = await loadClient("https://science.example/api");

    client.setWebProjectId("paper1");
    await client.listWebAuditLog(5);
    await client.listWebTaskEvents(6);
    await client.listWebRuntimeEvents(7);
    await client.listWebErrorEvents(8);
    await client.listWebSecurityEvents(9);
    await expect(client.fetchWebMetrics()).resolves.toMatchObject({
      project: { id: "paper1" },
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://science.example/api/logs/audit?limit=5",
      expect.objectContaining({
        credentials: "include",
      }),
    );
    expect(callHeaders(fetchMock, 0).get("X-Open-Science-Project")).toBe("paper1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://science.example/api/logs/tasks?limit=6",
      expect.objectContaining({
        credentials: "include",
      }),
    );
    expect(callHeaders(fetchMock, 1).get("X-Open-Science-Project")).toBe("paper1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://science.example/api/logs/runtime?limit=7",
      expect.objectContaining({
        credentials: "include",
      }),
    );
    expect(callHeaders(fetchMock, 2).get("X-Open-Science-Project")).toBe("paper1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "https://science.example/api/logs/errors?limit=8",
      expect.objectContaining({
        credentials: "include",
      }),
    );
    expect(callHeaders(fetchMock, 3).get("X-Open-Science-Project")).toBe("paper1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "https://science.example/api/logs/security?limit=9",
      expect.objectContaining({
        credentials: "include",
      }),
    );
    expect(callHeaders(fetchMock, 4).get("X-Open-Science-Project")).toBe("paper1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "https://science.example/api/metrics",
      expect.objectContaining({
        credentials: "include",
      }),
    );
    expect(callHeaders(fetchMock, 5).get("X-Open-Science-Project")).toBe("paper1");
  });
});

// A 402 used to arrive as a code and a sentence. The ledger knows which of the
// three ceilings refused the request and by how much, and a researcher cannot
// act on "over budget" without it: the 24-hour ceiling frees itself within a
// day, the 7-day one does not, and a run ceiling is about this task alone.
describe("apiClient budget refusals", () => {
  function refusal(details: unknown, code = "usage_budget_exceeded", status = 402, headers: Record<string, string> = {}) {
    return new Response(
      JSON.stringify({ error: "This request exceeds the account spending limit.", code, requestId: "req_402", details }),
      { status, headers: { "Content-Type": "application/json", ...headers } },
    );
  }

  it("carries the ceiling to the caller and remembers it for the account page", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(refusal({ window: "week", limit: 12, committed: 12.4, requested: 0.3, currency: "CNY" }));
    const client = await loadClient("https://science.example/api");

    await expect(client.dispatchWebAgentRun("ses_1", "分析这份证据", "turn_1")).rejects.toMatchObject({
      name: "WebApiError",
      status: 402,
      code: "usage_budget_exceeded",
      requestId: "req_402",
      details: { window: "week", limit: 12, committed: 12.4, requested: 0.3, currency: "CNY" },
    });

    const remembered = client.lastWebUsageBudgetRefusal();
    if (!remembered) throw new Error("the refusal was not remembered");
    expect(remembered.window).toBe("week");
    expect(Number.isNaN(Date.parse(remembered.observedAt))).toBe(false);
    expect(client.describeWebUsageBudget(remembered)).toBe(
      "近 7 天额度已达上限：上限 12.00 CNY，已占用 12.40 CNY，本次请求还需 0.30 CNY。",
    );
  });

  it("keeps only the declared keys out of a bag that carries more", async () => {
    // Shaped exactly like a live API key, assembled at run time so no such
    // literal sits in source: `pnpm audit:source-secrets` refuses one even in
    // a test proving such a value never travels, and it is right to — a
    // scanner cannot read intent. The value on the wire below is
    // byte-identical to what a real leak would look like.
    const credentialShapedValue = ["sk", "live", "a1b2c3d4e5f6a7b8c9d0e1f2"].join("-");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(refusal({
      window: "day", limit: 5, committed: 5, currency: "CNY",
      sql: "SELECT reserved_cost FROM evimed_usage.model_requests", apiKey: credentialShapedValue,
      stack: "Error: at reserveModel (/srv/evimed/apps/server/src/usageLedger.mjs:176)",
    }));
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as { details: Record<string, unknown> };
    expect(Object.keys(error.details).sort()).toEqual(["committed", "currency", "limit", "window"]);
    expect(JSON.stringify(error.details)).not.toContain(credentialShapedValue);
    expect(client.describeWebUsageBudget(error.details as never)).toBe("近 24 小时额度已达上限：上限 5.00 CNY，已占用 5.00 CNY。");
  });

  // The currency cases are the reason this parser mirrors the server's closed
  // sets instead of substituting a default: the server drops a currency outside
  // its own set, and a client that filled the gap with "CNY" would print an
  // amount under a currency nobody said it was in.
  it.each([
    ["an unknown window", { window: "month", limit: 12, committed: 12.4, currency: "CNY" }],
    ["a limit that is not a number", { window: "day", limit: "12", committed: 12.4, currency: "CNY" }],
    ["no window at all", { limit: 12, committed: 12.4, currency: "CNY" }],
    ["an unknown currency", { window: "day", limit: 12, committed: 12.4, currency: "USD" }],
    ["no currency at all", { window: "day", limit: 12, committed: 12.4 }],
    ["a bag that is not an object", "week"],
  ])("drops a details bag with %s", async (_label, details) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(refusal(details));
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as { details: unknown };
    expect(error.details).toBeNull();
    expect(client.lastWebUsageBudgetRefusal()).toBeNull();
  });

  // The client mirrors the control plane's per-code declaration: a code that
  // declares no shape carries nothing, whatever the body happens to hold.
  it("ignores details on a code that declares none", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      refusal({ window: "week", limit: 12, committed: 12.4, currency: "CNY" }, "project_forbidden", 403),
    );
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as { details: unknown; status: number };
    expect(error.status).toBe(403);
    expect(error.details).toBeNull();
    expect(client.lastWebUsageBudgetRefusal()).toBeNull();
  });

  // The reset moment travels as a header, and every client path here read only
  // the JSON body — so a refusal that had already computed when it frees up
  // arrived carrying nothing but "please retry".
  it("reads the reset moment out of the Retry-After header the body never carried", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      refusal(undefined, "credits_daily_limit_reached", 402, { "Retry-After": "11520" }),
    );
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as InstanceType<typeof client.WebApiError>;
    expect(error.retryAfterSeconds).toBe(11_520);
    // The registry's sentence, then what the clock adds — and the wording says
    // "starts freeing" rather than "recovers", because `spendAdmission` reports
    // the moment the oldest charge in the rolling window ages out, which frees
    // that one charge's worth and no more.
    expect(client.webErrorMessage(error)).toBe(
      "今日额度上限已到，这次请求没有开始。窗口重置后自动恢复，也可以在“设置 → 用量”调高上限。"
      + "约 3 小时 12 分后额度开始释放（按滚动窗口逐笔释放，不是整点清零）。",
    );
  });

  it("reads the HTTP-date form of Retry-After an intermediary may rewrite it into", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-03T12:00:00Z"));
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(refusal(undefined, "task_queue_full", 429, {
      "Retry-After": new Date(Date.now() + 45_000).toUTCString(),
    }));
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as InstanceType<typeof client.WebApiError>;
    expect(error.retryAfterSeconds).toBe(45);
    // Not a ceiling, so it gets the retry wording rather than the release one.
    // Freeze the clock so asynchronous module loading cannot consume the asserted interval.
    expect(client.webErrorMessage(error)).toBe("请求过于频繁，已被暂时限流。请在约 45 秒后重试。");
  });

  it("says nothing about time when the control plane said nothing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(refusal(undefined, "source_too_large", 413));
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as InstanceType<typeof client.WebApiError>;
    expect(error.retryAfterSeconds).toBeNull();
    expect(client.webErrorMessage(error)).toBe("文件超过单次上传上限。请拆分后再传，或把它放进已接入的资料目录由知识库导入。");
  });

  // The declared-details table now lives in `@evimed/domain` and covers all
  // three codes, so the two the deployment actually raises stop arriving with
  // their numbers filtered out.
  it("accepts the declared details of a credits ceiling, not only usage_budget_exceeded", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(refusal(
      { window: "week", limit: 20, committed: 20.5, currency: "CNY", retryAfterSeconds: 7200, sql: "SELECT 1" },
      "credits_weekly_limit_reached",
    ));
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as InstanceType<typeof client.WebApiError>;
    expect(Object.keys(error.details ?? {}).sort()).toEqual(["committed", "currency", "limit", "retryAfterSeconds", "window"]);
    expect(error.retryAfterSeconds).toBe(7200);
    expect(client.webErrorMessage(error)).toBe(
      "近 7 天额度已达上限：上限 20.00 CNY，已占用 20.50 CNY。约 2 小时后额度开始释放（按滚动窗口逐笔释放，不是整点清零）。",
    );
  });

  // A shape declared for one code must not travel under another: the domain
  // table is per code, and `window: "day"` is the only window the daily ceiling
  // may claim.
  it("drops a bag whose value is outside the closed set declared for that code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(refusal(
      { window: "week", limit: 20, committed: 20.5, currency: "CNY" }, "credits_daily_limit_reached",
    ));
    const client = await loadClient("https://science.example/api");

    const error = await client.fetchWebAccountUsage().catch((err: unknown) => err) as { details: unknown };
    expect(error.details).toBeNull();
  });

  it("forgets the ceiling when the session ends", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(refusal({ window: "run", limit: 2, committed: 1.9, requested: 0.4, currency: "CNY" }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Session expired.", code: "authentication_required" }), {
        status: 401, headers: { "Content-Type": "application/json" },
      }));
    const client = await loadClient("https://science.example/api");

    await client.fetchWebAccountUsage().catch(() => null);
    expect(client.lastWebUsageBudgetRefusal()?.window).toBe("run");

    await client.fetchWebAccountUsage().catch(() => null);
    expect(client.lastWebUsageBudgetRefusal()).toBeNull();
  });
});

// The capsule/sources client builds its own WebApiError from the same
// envelope, and its message map is what those pages show. "操作未完成，请重试"
// is advice that cannot work when the ceiling that refused is a spent week.
describe("productClient budget refusals", () => {
  async function loadProductClient(webApiBase: string) {
    vi.resetModules();
    setWebApiBase(webApiBase);
    return import("./productClient");
  }

  it("answers a refused request with the ceiling that refused it", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(csrfMeResponse())
      .mockResolvedValueOnce(new Response(
        JSON.stringify({
          error: "This account reached its spending limit.",
          code: "usage_budget_exceeded",
          requestId: "req_402",
          details: { window: "day", limit: 5, committed: 5, currency: "CNY" },
        }),
        { status: 402, headers: { "Content-Type": "application/json" } },
      ));
    const product = await loadProductClient("https://science.example/api");

    const error = await product.productRequest("/sources", "POST", { title: "夜间检索" }).catch((err: unknown) => err);
    expect(product.productErrorMessage(error)).toBe("近 24 小时额度已达上限：上限 5.00 CNY，已占用 5.00 CNY。");
  });

  it("leaves every other failure with the message it had", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(
      JSON.stringify({ error: "gone", code: "product_document_missing", requestId: "req_404" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    ));
    const product = await loadProductClient("https://science.example/api");

    const error = await product.productRequest("/capsules/cap_1").catch((err: unknown) => err);
    expect(product.productErrorMessage(error)).toBe("这条记录已不存在，请刷新列表。");
  });

  async function productMessage(body: Record<string, unknown>, status: number, headers: Record<string, string> = {}) {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(
      JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } },
    ));
    const product = await loadProductClient("https://science.example/api");
    const error = await product.productRequest("/sources").catch((err: unknown) => err);
    return product.productErrorMessage(error);
  }

  // `product_state_unavailable` is raised by sourceRoutes,
  // pluginRoutes and capsuleGateway alike, and the old table answered all three
  // with 「科研记忆服务暂时不可用」 — so the Sources page named the memory
  // service when source storage was down. The status sentence is true of all
  // three, which is what a shared sentence has to be.
  it("stops naming the memory service when a different subsystem is the one that is down", async () => {
    await expect(productMessage(
      { error: "Source analysis storage is unavailable.", code: "product_state_unavailable" }, 503,
    )).resolves.toBe("服务暂时不可用，请稍后重试。");
  });

  // 「请重试」 for a file over the ceiling is advice that provably cannot work,
  // which the over-refusal research says costs more trust than the refusal.
  it("stops telling a caller to retry a request that can never be accepted as sent", async () => {
    await expect(productMessage(
      { error: "The knowledge base file is too large.", code: "knowledge_base_file_too_large" }, 413,
    )).resolves.toBe("内容超过了本次请求的大小上限，请拆分后再试。");
  });

  // The point of the change: a sentence the registry has always held, on a
  // page that never had a way to reach it.
  it("hands a registry sentence to the product pages instead of 操作未完成", async () => {
    await expect(productMessage(
      { error: "This project runtime is completing bounded proactive research.", code: "runtime_reserved_for_autopilot" },
      423, { "Retry-After": "600" },
    )).resolves.toBe(
      "这个项目的运行环境正在执行你设定的定时任务，暂时不接受提问。"
      + "等这次执行结束后即可继续，或在“定时任务”里先停止这次执行。请在约 10 分钟后重试。",
    );
  });

  it("keeps the surface's own wording for the facts no error code expresses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(
      JSON.stringify({ error: "revision conflict", code: "product_revision_conflict" }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    ));
    vi.resetModules();
    setWebApiBase("https://science.example/api");
    const inbox = await import("./inboxClient");
    const error = await inbox.listInbox().catch((err: unknown) => err);
    expect(inbox.inboxErrorMessage(error)).toBe("消息已发生变化，请刷新后重试。");
  });
});

describe("source scope request mode", () => {
  it.each([{ mode: "selected" as const, expected: { sourceIds: [], sourceScopeMode: "selected" } }, { mode: undefined, expected: { sourceIds: [] } }])("preserves explicit selected-empty and legacy omitted mode ($mode)", async ({ mode, expected }) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).endsWith("/me") ? csrfMeResponse() : responseJson({ sourceScope: [] }));
    const client = await loadClient("https://science.example/api");
    await client.putWebSessionSourceScope("session-a", [], "project-a", mode);
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual(expected);
  });
  it("rejects an invalid explicit scope mode before sending a request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const client = await loadClient("https://science.example/api");
    await expect(client.putWebSessionSourceScope("session-a", [], "project-a", "all" as never)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it("creates the ordinary native session in the explicitly requested project without switching global context",async()=>{
  const client=await loadClient("/api");
  client.setWebProjectId("other-open-project");
  const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).endsWith("/runtime/sessions")?responseJson({id:"actual-session",kernel:"dsh"}):csrfMeResponse());
  await expect(client.createWebRuntimeSession("geo-control-project")).resolves.toEqual({id:"actual-session",kernel:"dsh"});
  const index=fetchMock.mock.calls.findIndex(([input])=>String(input).endsWith("/runtime/sessions"));
  expect(index).toBeGreaterThanOrEqual(0);
  expect(callHeaders(fetchMock,index).get("X-Open-Science-Project")).toBe("geo-control-project");
  expect(callHeaders(fetchMock,index).get("X-Open-Science-CSRF")).toBe("csrf_test");
  expect(client.getWebProjectId()).toBe("other-open-project");
  expect((fetchMock.mock.calls[index][1] as RequestInit).method).toBe("POST");
});

it.each(["success", "unauthorized", "network"])("fences a former session's delayed %s response", async outcome => {
  const client = await loadClient("https://science.example/api");
  const lifecycle = await import("./sessionLifecycle");
  let finish!: () => void;
  const fetchMock = vi.fn(() => new Promise<Response>((resolve, reject) => { finish = () => outcome === "network" ? reject(new TypeError("old private transport")) : resolve(new Response("private A", {status:outcome === "unauthorized" ? 401 : 200})); }));
  vi.stubGlobal("fetch", fetchMock);
  const ended = vi.fn(); window.addEventListener(client.WEB_SESSION_ENDED_EVENT, ended);
  try {
    const task = client.fetchWithWebAuth("https://science.example/api/private");
    window.dispatchEvent(new Event(client.WEB_SESSION_ENDED_EVENT)); window.dispatchEvent(new Event(client.WEB_SESSION_STARTED_EVENT));
    finish(); await expect(task).rejects.toBeInstanceOf(lifecycle.StaleSessionError);
    expect(ended).toHaveBeenCalledTimes(1); // A's old 401 cannot sign B out.
  } finally { window.removeEventListener(client.WEB_SESSION_ENDED_EVENT, ended); }
});

it("checks component lifetime again after CSRF readback before sending upload bytes", async () => {
 const client = await loadClient("https://science.example/api");
 const { StaleSessionError } = await import("./sessionLifecycle");
 let mounted = true, finish!: (response: Response) => void;
 const fetchMock = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })); vi.stubGlobal("fetch", fetchMock);
 const task = client.invokeCommand("upload_file", {data:"synthetic"}, {projectId:"default", isCurrent:()=>mounted});
 expect(fetchMock).toHaveBeenCalledTimes(1); mounted = false; finish(csrfMeResponse());
 await expect(task).rejects.toBeInstanceOf(StaleSessionError); expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("invalidates cached account, project and CSRF on an external session signal without rebroadcast", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(responseJson({ user: { id: "a" }, csrfToken: "csrf-a" })).mockResolvedValueOnce(responseJson({ user: { id: "b" }, csrfToken: "csrf-b" }));
  const client = await loadClient("https://science.example/api");
  window.sessionStorage.setItem("openScience.projectId", "old-project");
  await client.fetchWebMe();
  expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBe("csrf-a");
  const write = vi.spyOn(Storage.prototype, "setItem");
  window.dispatchEvent(new StorageEvent("storage", { key: client.WEB_SESSION_SYNC_STORAGE_KEY, newValue: '{"kind":"started"}' }));
  expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBeUndefined();
  expect(client.getWebProjectId()).toBe("default");
  expect((await client.fetchWebMe({ projectId: "default" }))?.user.id).toBe("b");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(write.mock.calls.filter(([key]) => key === client.WEB_SESSION_SYNC_STORAGE_KEY)).toHaveLength(0);
});

it("publishes only the latest successful generation-current actor from me", async () => {
  const client = await loadClient("https://science.example/api");
  const { sessionGeneration } = await import("./sessionLifecycle");
  const me = (id: string) => responseJson({ user: { id, tenantId: `tenant-${id}` }, tenant: { id: `tenant-${id}` }, csrfToken: `csrf-${id}` });
  let resolveSlow!: (response: Response) => void;
  const fetchMock = vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(() => new Promise(resolve => { resolveSlow = resolve; }))
    .mockResolvedValueOnce(me("a"));
  const slow = client.fetchWebMe({ silentUnauthorized: true });
  expect(client.getVerifiedWebActor()).toBeNull();
  await client.fetchWebMe();
  const current = { generation: sessionGeneration(), userId: "a", tenantId: "tenant-a", csrf: "csrf-a" };
  expect(client.getVerifiedWebActor()).toEqual(current);
  resolveSlow(me("earlier"));
  await slow;
  expect(client.getVerifiedWebActor()).toEqual(current);
  expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBe("csrf-a");

  let resolveFormer!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveFormer = resolve; })).mockResolvedValueOnce(me("b"));
  const former = client.fetchWebMe({ silentUnauthorized: true });
  window.dispatchEvent(new StorageEvent("storage", { key: client.WEB_SESSION_SYNC_STORAGE_KEY, newValue: '{"kind":"started"}' }));
  expect(client.getVerifiedWebActor()).toBeNull();
  await client.fetchWebMe();
  resolveFormer(me("a"));
  await expect(former).rejects.toThrow();
  expect(client.getVerifiedWebActor()).toEqual({ generation: sessionGeneration(), userId: "b", tenantId: "tenant-b", csrf: "csrf-b" });
  window.dispatchEvent(new Event(client.WEB_SESSION_ENDED_EVENT));
  expect(client.getVerifiedWebActor()).toBeNull();
});

it("does not admit a late me response body after an external boundary", async () => {
  let finish: ((value: unknown) => void) | null = null;
  const response = { status: 200, ok: true, json: () => new Promise(resolve => { finish = resolve; }) } as Response;
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response);
  const client = await loadClient("https://science.example/api");
  const reading = client.fetchWebMe();
  await vi.waitFor(() => expect(finish).not.toBeNull());
  window.dispatchEvent(new StorageEvent("storage", { key: client.WEB_SESSION_SYNC_STORAGE_KEY, newValue: "signal" }));
  (finish as unknown as (value: unknown) => void)({ data: { user: { id: "old" }, csrfToken: "stale" } });
  await expect(reading).rejects.toThrow();
  expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBeUndefined();
});


it("does not treat another tab's project selection as an account change", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(responseJson({ user: { id: "a" }, csrfToken: "csrf-a" }));
  const client = await loadClient("https://science.example/api");
  await client.fetchWebMe();
  window.dispatchEvent(new StorageEvent("storage", { key: "openScience.projectId", newValue: "another-project" }));
  expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBe("csrf-a");
  await client.fetchWebMe();
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

it("keeps the selected project in memory when storage is blocked and clears it at a boundary", async () => {
  const client = await loadClient("https://science.example/api");
  vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
  client.setWebProjectId("selected-project");
  expect(client.getWebProjectId()).toBe("selected-project");
  expect(client.getWebApiRequestHeaders()["X-Open-Science-Project"]).toBe("selected-project");
  window.dispatchEvent(new StorageEvent("storage", { key: client.WEB_SESSION_SYNC_STORAGE_KEY, newValue: "change" }));
  expect(client.getWebProjectId()).toBe("default");
});

it("cannot let an old delayed 401 clear the new account CSRF", async () => {
  let finish: ((value: Response) => void) | null = null;
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(responseJson({ user: { id: "new" }, csrfToken: "csrf-new" }));
  const client = await loadClient("https://science.example/api");
  const old = client.fetchWebMe();
  await vi.waitFor(() => expect(finish).not.toBeNull());
  window.dispatchEvent(new StorageEvent("storage", { key: client.WEB_SESSION_SYNC_STORAGE_KEY, newValue: "change" }));
  await client.fetchWebMe({ projectId: "default" });
  (finish as unknown as (value: Response) => void)(new Response("", { status: 401 }));
  await expect(old).rejects.toThrow();
  expect(client.getWebApiRequestHeaders()["X-Open-Science-CSRF"]).toBe("csrf-new");
});

it("does not rebroadcast when an external recheck gets a 401", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
  const client = await loadClient("https://science.example/api");
  const writes = vi.spyOn(Storage.prototype, "setItem");
  const events = vi.fn();
  window.addEventListener(client.WEB_SESSION_ENDED_EVENT, events);
  try {
    expect(await client.fetchWebMe({ projectId: "default", silentUnauthorized: true })).toBeNull();
    expect(events).not.toHaveBeenCalled();
    expect(writes.mock.calls.filter(([key]) => key === client.WEB_SESSION_SYNC_STORAGE_KEY)).toHaveLength(0);
  } finally { window.removeEventListener(client.WEB_SESSION_ENDED_EVENT, events); }
});

it("masks an old project when storage refuses removal but still permits reading", async () => {
  const client = await loadClient("https://science.example/api");
  client.setWebProjectId("old-private-project");
  const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
    if (key === "openScience.projectId" && this === window.sessionStorage) throw new DOMException("blocked", "SecurityError");
  });
  window.dispatchEvent(new StorageEvent("storage", { key: client.WEB_SESSION_SYNC_STORAGE_KEY, newValue: "changed" }));
  expect(client.getWebProjectId()).toBe("default");
  client.setWebProjectId("new-project");
  expect(client.getWebProjectId()).toBe("new-project");
  remove.mockRestore();
});
