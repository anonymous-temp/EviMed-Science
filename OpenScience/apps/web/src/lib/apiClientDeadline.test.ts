import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// UX-7: every request has a deadline, and a time-out is a named error the caller can show.
async function loadClient() {
  vi.resetModules();
  (import.meta.env as unknown as Record<string, string | undefined>).VITE_OPEN_SCIENCE_API_URL = "/api";
  return import("./apiClient");
}

/** A fetch that never answers and ends with an AbortError when its signal fires, like the browser's. */
function silentFetch() {
  return vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
}

function csrfAnswer() {
  return new Response(JSON.stringify({ data: { csrfToken: "csrf_test" } }), { headers: { "Content-Type": "application/json" } });
}

// Each case re-imports the whole client (resetModules), which takes seconds on a loaded machine: the cases time the
// client's deadlines with fake timers, so the runner's own wall-clock limit is set well above an import.
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("UX-7 request deadlines", () => {
  it("a GET that never answers rejects with request_timeout after 20 s", async () => {
    const client = await loadClient();
    vi.stubGlobal("fetch", silentFetch());
    const task = client.fetchWithWebAuth("/api/agents");
    const outcome = task.then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(19_999);
    let settled = false;
    void outcome.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await outcome;
    expect(error).toBeInstanceOf(client.WebApiError);
    expect(error).toMatchObject({ status: 0, code: "request_timeout" });
    expect(client.webErrorMessage(error)).toBe("网络超时，请重试。");
  });

  it("a POST waits 30 s, and so does a dispatch (the control plane answers once admission is decided)", async () => {
    const client = await loadClient();
    const answers = vi.fn((url: unknown, init?: RequestInit) => {
      if (String(url).endsWith("/me")) return Promise.resolve(csrfAnswer());
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    });
    vi.stubGlobal("fetch", answers);
    const post = client.fetchWithWebAuth("/api/research-sessions/web-1", { method: "PUT", body: "{}" }).then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(29_999);
    let settled = false;
    void post.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await post).toMatchObject({ code: "request_timeout" });

    const dispatch = client.dispatchWebAgentRun("web-1", "q", "web-d1").then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(29_999);
    let dispatchSettled = false;
    void dispatch.then(() => { dispatchSettled = true; });
    await Promise.resolve();
    expect(dispatchSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await dispatch).toMatchObject({ code: "request_timeout" });
  });

  it("a caller's own abort still wins and is not reported as a time-out", async () => {
    const client = await loadClient();
    vi.stubGlobal("fetch", silentFetch());
    const controller = new AbortController();
    const task = client.fetchWithWebAuth("/api/agents", { signal: controller.signal }).then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    const error = await task;
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("an answer that arrives in time is not cut off afterwards, and a file body has no default deadline", async () => {
    const client = await loadClient();
    const fetchMock = vi.fn((url: unknown, _init?: RequestInit) => Promise.resolve(String(url).endsWith("/me")
      ? csrfAnswer()
      : new Response("ok", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    const response = await client.fetchWithWebAuth("/api/agents");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(response.status).toBe(200);
    // The request carried a signal for the deadline; an upload's own body carries none.
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    await client.fetchWithWebAuth("/api/uploads", { method: "POST", body: new Blob(["x"]) });
    const upload = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/uploads"));
    expect((upload?.[1] as RequestInit).signal).toBeUndefined();
  });

  it("property: for any method and body the deadline is 20 s for reads, 30 s for text writes, none for files", async () => {
    const client = await loadClient();
    let seed = 7;
    const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
    for (let index = 0; index < 220; index += 1) {
      const method = methods[Math.floor(next() * methods.length)];
      const fileBody = method !== "GET" && method !== "HEAD" && next() < 0.3;
      const fetchMock = vi.fn((url: unknown, init?: RequestInit) => {
        if (String(url).endsWith("/me")) return Promise.resolve(csrfAnswer());
        return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      });
      vi.stubGlobal("fetch", fetchMock);
      const body = fileBody ? new Blob(["x"]) : method === "GET" || method === "HEAD" ? undefined : "{}";
      const task = client.fetchWithWebAuth("/api/thing", { method, body }).then(() => "answered", (error: unknown) => error);
      const limit = method === "GET" || method === "HEAD" ? 20_000 : 30_000;
      if (fileBody) {
        await vi.advanceTimersByTimeAsync(10 * limit);
        let settled = false;
        void task.then(() => { settled = true; });
        await Promise.resolve();
        expect(settled, `case ${index} ${method} file`).toBe(false);
        vi.unstubAllGlobals();
        continue;
      }
      await vi.advanceTimersByTimeAsync(limit - 1);
      let settled = false;
      void task.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled, `case ${index} ${method} early`).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await task, `case ${index} ${method}`).toMatchObject({ code: "request_timeout" });
    }
  });
});

describe("UX-7 an abort after the answer began still stops the body", () => {
  it("the caller's signal reaches the request after the deadline is over", async () => {
    const client = await loadClient();
    let seen: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => { seen = init?.signal ?? undefined; return new Response("stream", { status: 200 }); }));
    const controller = new AbortController();
    await client.fetchWithWebAuth("/api/runs/r/events", { signal: controller.signal });
    expect(seen?.aborted).toBe(false);
    controller.abort();
    expect(seen?.aborted).toBe(true);
  });
});
