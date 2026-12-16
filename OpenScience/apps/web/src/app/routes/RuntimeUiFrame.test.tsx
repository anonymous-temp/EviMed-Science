import { pendingRuntimeUiIntent, prepareRuntimeUiIntent, type RuntimeUiIntent } from "@/lib/runtimeUiNavigation";
import { sessionOwner, WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { useLayoutEffect, useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, Route, Routes, useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeUiFrame } from "./RuntimeUiFrame";
import { SessionFrameHost } from "../layout/SessionFrameHost";
import { useProjectStore } from "@/lib/projects";
import { SessionRoute, GlobalHomeRoute } from "./SessionRoute";
import { ScheduledTasksPage } from "./ScheduledTasksPage";
import { WebApiError, type WebAgentRun } from "@/lib/apiClient";
import { rememberConversationTitles } from "@/lib/conversationTitles";
import { apply as applyNativeBridge } from "../../../../../packages/harness-port/src/runtimeUiBridge.mjs";
import { createFrameKit } from "../../../../../packages/harness-port/src/runtimeUiKit.mjs";
import { FRAME_VOCABULARY } from "../../../../../packages/harness-port/src/runtimeUiFrame.mjs";
import { apply as applyFrameTheme } from "../../../../../packages/harness-port/src/runtimeUiTheme.mjs";
import { useUiStore } from "@/lib/store";
import { registerTaskPane } from "@/lib/taskPane";
import { forgetResearchBilling } from "@/lib/useResearchBilling";
import { useRuntimeSessionSearch } from "@/lib/runtimeUiBridge";
import { renderHook } from "@testing-library/react";
import { kernelThemeTokens } from "@evimed/design-tokens/kernel";
import { errorCodeMessage, SIMULATED_WALLET_PAGES } from "@evimed/domain";

const mocks = vi.hoisted(() => ({ locate: vi.fn(), cancel: vi.fn(), putSourceScope: vi.fn(), getSourceScope: vi.fn(), saveToKnowledgeBase: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(), create: vi.fn(), renew: vi.fn(), release: vi.fn(), listRuns: vi.fn(), subscribe: vi.fn(), listSources: vi.fn(), me: vi.fn(), warm: vi.fn(), start: vi.fn(), status: vi.fn(), listAgents: vi.fn(), listSessions: vi.fn(), putSession: vi.fn(), allowance: vi.fn(), connectors: vi.fn(), saveConnector: vi.fn(), dispatch: vi.fn(), projectId: "default", profile: { uiOrigin: "https://host.example:8443" } }));
vi.mock("@/lib/sourceClient", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/sourceClient")>()), listSources: mocks.listSources, saveToKnowledgeBase: mocks.saveToKnowledgeBase, locateSourceQuote: mocks.locate }));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
// The run's event stream, held by the test: the frame's run view follows it.
vi.mock("@/lib/runEvents", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/runEvents")>()), subscribeRunEvents: mocks.subscribe }));
// Only the four frame calls and the profile are stubbed. Everything else is the
// real module on purpose: `WebApiError` has to be the same class the component
// tests with `instanceof`, and `webErrorMessage` has to be the real projection
// over the real registry — a hand-written stub here would prove that a fake
// dictionary renders, which is the defect this change removes, not the fix.
vi.mock("@/lib/apiClient", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/apiClient")>()),
  hasWebApi: true, fetchWebMe: (options?: { projectId?: string }) => mocks.me(options), webRuntimeProfile: () => mocks.profile,
  getWebProjectId: () => mocks.projectId, setWebProjectId: (id: string) => { mocks.projectId = id; }, createWebRuntimeUiFrame: mocks.create, releaseWebRuntimeUiFrame: mocks.release,
  renewWebRuntimeUiFrame: mocks.renew, listWebAgentRuns: mocks.listRuns, warmWebRuntime: mocks.warm,
  startWebRuntime: mocks.start, fetchWebRuntimeStatus: mocks.status,
  listWebResearchAgents: mocks.listAgents, listWebResearchSessions: mocks.listSessions, putWebResearchSession: mocks.putSession,
  // One conversation's binding is a read of one session (UX-8); the tests describe the account's sessions and this picks the one asked for.
  getWebResearchSession: async (sessionId: string) => ((await mocks.listSessions()) as Array<{ sessionId: string }>).find(item => item.sessionId === sessionId) ?? null,
  fetchWebResearchAllowance: mocks.allowance, getWebSessionSourceScope: mocks.getSourceScope, putWebSessionSourceScope: mocks.putSourceScope,
  // The strip for a data source a run went without reads the account's connectors, saves one, and posts the follow-up.
  fetchWebConnectors: mocks.connectors, saveWebConnectorCredential: mocks.saveConnector, dispatchWebAgentRun: mocks.dispatch,
  cancelWebAgentRun: mocks.cancel,
  putConversationReference: (...args: unknown[]) => references.put(...args),
}));
// 循证 GEO's two calls: which GEO project this is, and writing an option to it.
const references = vi.hoisted(() => ({ put: vi.fn(async (..._args: unknown[]) => undefined) }));
const geo = vi.hoisted(() => ({ listGeoProjects: vi.fn(), patchGeoProject: vi.fn(), getGeoProject: vi.fn() }));
vi.mock("@/lib/geoClient", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/geoClient")>()),
  listGeoProjects: geo.listGeoProjects, patchGeoProject: geo.patchGeoProject, getGeoProject: geo.getGeoProject,
}));
// 虚拟临床研究's two calls: the study this project is and what the chip needs of it (a draft included), and writing an option to it.
// The home list is mocked too, only to say that the frame never reads it: the list leaves out a draft.
const vcr = vi.hoisted(() => ({ getVcrHome: vi.fn(), getVcrStudyOfProject: vi.fn(), patchVcrStudy: vi.fn() }));
vi.mock("@/lib/vcrClient", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/vcrClient")>()),
  getVcrHome: vcr.getVcrHome, getVcrStudyOfProject: vcr.getVcrStudyOfProject, patchVcrStudy: vcr.patchVcrStudy,
}));
/** `/api/account/allowance` on a deployment that does not bill research (every deployment today), and on one that does. */
const billing = (enabled: boolean) => ({
  enabled, currency: "CNY", status: enabled ? "ready" : "disabled", available: enabled ? 20 : null, held: null, balances: null, membership: null,
  month: { since: "2026-10-01T00:00:00.000Z", paid: 0, pending: 0 },
  commerce: { rechargeUrl: null, membershipUrl: null, ordersUrl: null, refundsUrl: null },
});
const nativeGeo=vi.hoisted(()=>({start:vi.fn(),status:vi.fn(),runs:vi.fn(),checks:vi.fn(),capability:vi.fn(),sourceScope:vi.fn(),stop:vi.fn()}));
vi.mock("@/lib/geoNativeClient",async original=>({...await original<typeof import("@/lib/geoNativeClient")>(),startGeoConversation:nativeGeo.start,geoConversationStatus:nativeGeo.status,geoConversationRuns:nativeGeo.runs,geoConversationChecks:nativeGeo.checks,geoConversationCapability:nativeGeo.capability,geoConversationSourceScope:nativeGeo.sourceScope,stopGeoConversationRun:nativeGeo.stop}));
const binding = { frameId: "frame-a", frameUrl: "https://host.example:8443/__evimed/f/frame-a/", expiresAt: Date.now() + 600_000, renewalToken: "renew-frame-a" };
let testNavigate: ReturnType<typeof useNavigate>;
let testPath = "/app/chat";
function PathProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  testNavigate = navigate; testPath = location.pathname;
  return <div><span data-testid="path">{location.pathname}</span><span data-testid="search">{location.search}</span><span data-testid="state">{JSON.stringify(location.state ?? null)}</span>
    <button onClick={() => navigate("/app/chat/session-b")}>Open B</button>
    <button onClick={() => navigate("/app/files")}>Knowledge</button>
    <button onClick={() => navigate("/app/active-research")}>Task</button>
    <button onClick={() => navigate("/app/chat")}>Bare chat</button>
    <button onClick={() => navigate("/app/home")}>Home</button>
    <button onClick={() => { mocks.projectId = "geo-project"; useProjectStore.setState({ currentId: "geo-project" }); navigate("/app/geo/geo_1/chat/session-geo"); }}>GEO project</button>
    <button onClick={() => navigate(1)}>Forward</button>
    <button onClick={() => navigate(-1)}>Back</button>
  </div>;
}
/**
 * What a task's page does for the frame: an empty pane at a place, and a request for the frame over it. The test sets where the
 * pane is and which conversation it wants (none, for an execution a bounded runtime is still running) before it navigates there.
 */
const taskPane = { onSessionAcknowledged: undefined as undefined | ((requestId: string, sessionId: string) => void), sessionId: "session-exec" as string | null, rect: { left: 300, top: 60, width: 700, height: 500 } };
function TaskPaneProbe() {
  const { sessionId: geoSession } = useParams();
  const heldSession = geoSession ?? taskPane.sessionId;
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = element.current!;
    pane.getBoundingClientRect = () => ({ ...taskPane.rect, x: taskPane.rect.left, y: taskPane.rect.top, right: taskPane.rect.left + taskPane.rect.width, bottom: taskPane.rect.top + taskPane.rect.height, toJSON: () => ({}) }) as DOMRect;
    return heldSession ? registerTaskPane({ element: pane, projectId: mocks.projectId, sessionId: heldSession, onSessionAcknowledged: taskPane.onSessionAcknowledged }) : undefined;
  }, [heldSession]);
  return <div ref={element} data-testid="task-pane">task bar and pane</div>;
}
/**
 * The shell as the conversation surface sees it: the frame host above the
 * router (where `AppShell` puts it, so a route change cannot unmount it) and
 * the chat route, which is a placeholder beside it.
 */
function mount(state: unknown = null, path = "/app/chat", prepared = false, onHomeChange?: (visible: boolean) => void) {
  const [pathname, query] = path.split("?");
  const supplied = state as { runtimeUiIntent?: RuntimeUiIntent } | null;
  const raw = supplied?.runtimeUiIntent;
  const stamped = raw && !prepared ? { ...supplied, runtimeUiIntent: prepareRuntimeUiIntent({ ...raw, owner: raw.owner ?? sessionOwner() }) } : state;
  return render(<MemoryRouter initialEntries={[{ pathname, search: query ? `?${query}` : "", state: stamped }]}><PathProbe /><SessionFrameHost onHomeChange={onHomeChange} /><Routes>
    <Route path="/app/home" element={<GlobalHomeRoute />} />
    <Route path="/app/chat/:sessionId?" element={<SessionRoute />} />
    <Route path="/app/account" element={<div>account and usage</div>} />
    <Route path="/app/account/simulated/:page" element={<div>simulated wallet</div>} />
    <Route path="/app/files" element={<div>knowledge base</div>} />
    <Route path="/app/autopilot" element={<div>scheduled tasks</div>} />
    <Route path="/app/active-research" element={<TaskPaneProbe />} />
    <Route path="/app/geo/:geoId/chat/:sessionId?" element={<TaskPaneProbe />} />
    <Route path="/app/runs/:runId/files/*" element={<div>run file reader</div>} />
  </Routes></MemoryRouter>);
}
function emit(frame: HTMLIFrameElement, data: Record<string, unknown>, origin = mocks.profile.uiOrigin, source: MessageEventSource | null = frame.contentWindow) {
  act(() => window.dispatchEvent(new MessageEvent("message", { source, origin,
    data: { version: 1, frameId: binding.frameId, projectId: "default", seq: 1, ...data } })));
}
const navigations = (post: { mock: { calls: unknown[][] } }) => post.mock.calls
  .map(([data]) => data as { type: string; requestId: string; intent: { kind: string; sessionId: string } })
  .filter(data => data.type === "evimed.runtime-ui.navigate");
beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  useProjectStore.setState({ currentId: "default", switching: null });
  geo.getGeoProject.mockReset(); geo.getGeoProject.mockRejectedValue(new Error("not a module project in this test"));
  window.localStorage.clear(); mocks.create.mockReset(); mocks.renew.mockReset(); mocks.release.mockReset(); mocks.release.mockResolvedValue(undefined); mocks.projectId = "default";
  mocks.create.mockResolvedValue(binding);
  mocks.listRuns.mockReset(); mocks.listRuns.mockResolvedValue([]);
  mocks.subscribe.mockReset(); mocks.subscribe.mockReturnValue(() => {});
  mocks.me.mockReset(); mocks.me.mockResolvedValue({});
  mocks.renew.mockImplementation(async () => ({ ...binding, expiresAt: Date.now() + 300_000 }));
  mocks.profile.uiOrigin = "https://host.example:8443";
  // A warm runtime unless a test says otherwise: the usual opening.
  mocks.start.mockReset(); mocks.start.mockResolvedValue(undefined);
  mocks.status.mockReset(); mocks.status.mockResolvedValue({ running: true, provider: "docker", startStage: null, startError: null });
  mocks.listAgents.mockReset(); mocks.listAgents.mockResolvedValue([{ id: "adr-analysis", version: "1.0.0" }]);
  mocks.listSessions.mockReset(); mocks.listSessions.mockResolvedValue([]);
  mocks.putSession.mockReset(); mocks.putSession.mockImplementation(async (sessionId: string, selection: object) => ({ sessionId, ...selection }));
  // Research billing is off unless a test says otherwise: every deployment today.
  mocks.allowance.mockReset(); mocks.allowance.mockResolvedValue(billing(false)); forgetResearchBilling();
  mocks.connectors.mockReset(); mocks.connectors.mockResolvedValue([]);
  mocks.saveConnector.mockReset(); mocks.dispatch.mockReset(); window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("source selection scope semantics", () => {
  it("forwards explicit selected-empty mode and ignores an invalid native mode", async () => {
    mocks.putSourceScope.mockReset().mockResolvedValue({ sourceScope: [] });
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    emit(frame, { type: "evimed.runtime-ui.ready" });
    emit(frame, { type: "evimed.runtime-ui.source-scope", seq: 2, requestId: "scope-invalid", sessionId: "session-a", sourceIds: [], sourceScopeMode: "all" });
    expect(mocks.putSourceScope).not.toHaveBeenCalled();
    emit(frame, { type: "evimed.runtime-ui.source-scope", seq: 3, requestId: "scope-selected", sessionId: "session-a", sourceIds: [], sourceScopeMode: "selected" });
    await waitFor(() => expect(mocks.putSourceScope).toHaveBeenCalledWith("session-a", [], "default", "selected"));
  });

  it.each([{ sourceScope: null, mode: "project" }, { sourceScope: [], mode: "selected" }])("retains $mode scope in the native response", async ({ sourceScope, mode }) => {
    mocks.getSourceScope.mockResolvedValue({ sourceScope });
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    emit(frame, { type: "evimed.runtime-ui.source-scope", seq: 2, requestId: "scope-check", sessionId: "session-a" });
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "evimed.runtime-ui.source-scope-result", sourceIds: [], sourceScopeMode: mode }), expect.any(String)));
  });
});

describe("native frame identity and readiness", () => {
  async function establishedClockFrame() {
    vi.useFakeTimers();
    mocks.create.mockResolvedValue({ ...binding, expiresAt: Date.now() + 300_000 });
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const command = post.mock.calls[0][0];
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: command.requestId, ok: true, sessionId: "session-a" });
    return { ...view, frame, post };
  }

  it("can reopen the same conversation when a renewed frame never announces another connection", async () => {
    const { container, frame, post } = await establishedClockFrame();
    emit(frame, { type: "evimed.runtime-ui.connecting", seq: 3 });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "evimed.runtime-ui.resume" }), mocks.profile.uiOrigin);
    expect(screen.getByText("正在重连")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新打开对话" })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.release).not.toHaveBeenCalled();
    mocks.create.mockResolvedValueOnce({ ...binding, frameId: "frame-b", frameUrl: binding.frameUrl.replace("frame-a", "frame-b") });
    await act(async () => { screen.getByRole("button", { name: "重新打开对话" }).click(); });
    const replacement = container.querySelector("iframe")!;
    expect(replacement).not.toBe(frame);
    expect(mocks.release).toHaveBeenCalledWith("frame-a");
    const nextPost = vi.spyOn(replacement.contentWindow!, "postMessage");
    emit(replacement, { type: "evimed.runtime-ui.ready", frameId: "frame-b" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const calls = navigations(nextPost);
    expect(calls).toHaveLength(1);
    expect(calls[0].intent).toEqual({ kind: "open", sessionId: "session-a" });
    emit(replacement, { type: "evimed.runtime-ui.ack", frameId: "frame-b", seq: 2, requestId: calls[0].requestId, ok: true, sessionId: "session-a" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelector("iframe")).toBe(replacement);
  });

  it("keeps the current document and draft when native readiness returns during the reconnect grace period", async () => {
    const { container, frame, post } = await establishedClockFrame();
    emit(frame, { type: "evimed.runtime-ui.connecting", seq: 3 });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 4 });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(screen.queryByText("正在重连")).toBeNull();
    expect(screen.queryByRole("button", { name: "重新打开对话" })).toBeNull();
    expect(navigations(post)).toHaveLength(1);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("renews the five-minute lease without replacing the native document or replaying navigation", async () => {
    const { container, frame, post } = await establishedClockFrame();
    await act(async () => { await vi.advanceTimersByTimeAsync(270_000); });
    expect(mocks.renew).toHaveBeenCalledWith(expect.objectContaining({ frameId: binding.frameId, renewalToken: binding.renewalToken }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(post).toHaveBeenCalledTimes(1);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("renews on foreground recovery after the old lease expired, preserving the native document", async () => {
    const { container, frame, post } = await establishedClockFrame();
    vi.setSystemTime(Date.now() + 360_000);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.renew).toHaveBeenCalledTimes(1);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => { emit(frame, { type: "evimed.runtime-ui.error", seq: 3, error: "NATIVE_NOT_READY" }); });
    expect(container.querySelector("iframe")).toBe(frame);
  });

  // A renewal that fails is a network blip until the lease it renews is
  // actually gone. On 2026-09-20 one local failure covered a working
  // conversation with a blocking alert, while all 52 renewals that day reached
  // the server and all 52 answered 200 (walk, fact 2).
  it("retries a failed renewal silently, and says nothing while the lease still stands", async () => {
    const { container, frame } = await establishedClockFrame();
    mocks.renew.mockRejectedValue(new Error("offline"));
    await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.renew).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    // 1 s, 3 s, 10 s, 30 s — and the conversation is never covered meanwhile.
    for (const [index, delay] of [1_000, 3_000, 10_000, 30_000].entries()) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
      expect(mocks.renew).toHaveBeenCalledTimes(index + 2);
      expect(screen.queryByRole("alert")).toBeNull();
    }
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("covers the conversation only once the lease has expired and a retry has failed, and clears itself", async () => {
    const { container, frame } = await establishedClockFrame();
    mocks.renew.mockRejectedValue(new Error("offline"));
    await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole("alert")).toBeNull();
    // Past the five minutes this binding was minted for.
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("连接");
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.release).not.toHaveBeenCalled();
    // The ladder is still running underneath: the next success clears it with
    // no click, and the button is only there for someone who will not wait.
    mocks.renew.mockResolvedValue({ ...binding, expiresAt: Date.now() + 300_000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelector("iframe")).toBe(frame);
  });

  it("recovers failed readiness through the real native bridge without a new generation or fabricated ready", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const origin = "https://shell.example";
    let listener = (_event: unknown) => {};
    let generation = {};
    let generationChanged = () => {};
    let dispose = () => {};
    const refresh = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn(); const draft = vi.fn(); const openSession = vi.fn();
    const parent = { postMessage: (data: Record<string, unknown>) => {
      window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, origin: mocks.profile.uiOrigin, data }));
    } };
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(data => listener({ data, origin, source: parent }));
    await act(async () => {
      applyNativeBridge({
        loader: { await: async () => {} },
        connection: { generation: { getSnapshot: () => generation, subscribe: (fn: () => void) => { generationChanged = fn; return () => {}; } } },
        // 0.1.7: the session on screen is the row the main view retains, and
        // opening one is the workspace UI's.
        sessions: { refresh, create, scope: () => ({}),
          list: { getSnapshot: () => ({ byId: { "session-a": { id: "session-a", retainedBy: { mainView: 1 } } } }), subscribe: () => () => {} } },
        uiWorkspace: { openSession },
        workspaces: { create: vi.fn(), list: { getSnapshot: () => ({ items: [] }) } },
        conversation: { input: { for: () => ({ setDraft: draft }) } },
        effect: (setup: () => () => void) => { dispose = setup(); },
      }, {}, {
        __EVIMED_FRAME__: { version: 1, frameId: binding.frameId, projectId: "default", shellOrigin: origin, cwd: "/workspace" },
        // Keyed by type, as a browser is: the bridge listens for keys as well as messages.
        parent, addEventListener: (type: string, fn: typeof listener) => { if (type === "message") listener = fn; }, removeEventListener() {},
      });
    });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate")).toHaveLength(1);
    expect(openSession).toHaveBeenCalledWith("session-a");
    refresh.mockRejectedValueOnce(new Error("temporary unary 401"));
    await act(async () => { generation = {}; generationChanged(); });
    await waitFor(() => expect(mocks.renew).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(post.mock.calls.some(([data]) => data.type === "evimed.runtime-ui.resume")).toBe(true);
    expect(post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate")).toHaveLength(1);
    expect(container.querySelector("iframe")).toBe(frame);
    expect(create).not.toHaveBeenCalled(); expect(draft).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
    refresh.mockRejectedValueOnce(new Error("still unavailable")).mockRejectedValueOnce(new Error("still unavailable"));
    await act(async () => { generation = {}; generationChanged(); });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("恢复"));
    expect(container.querySelector("iframe")).toBe(frame);
    mocks.start.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "重新连接" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
    expect(post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate")).toHaveLength(1);
    expect(create).not.toHaveBeenCalled(); expect(draft).not.toHaveBeenCalled();
    // The reader asking for the conversation back is an opening: its runtime
    // may have yielded to a project opened in another tab.
    expect(mocks.start).toHaveBeenCalledWith({ projectId: "default", opening: true });
    dispose();
  });

  it("says so when 重新连接 is refused because the runtime went to a project opened elsewhere and none is idle", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    // The kernel's page cannot reconnect: its runtime yielded to a project
    // opened in another tab. The first loss is renewed silently; the second
    // is said, with the button.
    emit(frame, { type: "evimed.runtime-ui.error", seq: 3, error: "NATIVE_NOT_READY" });
    await waitFor(() => expect(mocks.renew).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.error", seq: 4, error: "NATIVE_NOT_READY" });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("连接暂时无法恢复，请重试"));
    mocks.start.mockRejectedValueOnce(new WebApiError("Too many running runtimes for this user; limit is 2.", { status: 429, code: "runtime_limit_exceeded" }));
    await userEvent.click(screen.getByRole("button", { name: "重新连接" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("你同时进行的任务已达上限，先结束一个再试。"));
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("creates an immutable frame and waits for verified native readiness rather than iframe load", async () => {
    const { container, unmount } = mount();
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    expect(mocks.create).toHaveBeenCalledWith("default"); expect(frame.src).toBe(binding.frameUrl);
    act(() => frame.dispatchEvent(new Event("load")));
    // One quiet line while the document loads, never the machinery behind it.
    await waitFor(() => expect(screen.getByText("正在打开")).toBeInTheDocument());
    expect(screen.queryByText(/内核|准备环境|载入界面/)).toBeNull();
    emit(frame, { type: "evimed.runtime-ui.ready" }, "https://evil.example");
    emit(frame, { type: "evimed.runtime-ui.ready" }, mocks.profile.uiOrigin, window);
    emit(frame, { type: "evimed.runtime-ui.ready", frameId: "frame-b" });
    expect(screen.getByText("正在打开")).toBeInTheDocument();
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(screen.getByText("正在打开")).toBeInTheDocument();
    const command = post.mock.calls[0][0];
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: command.requestId, ok: true, sessionId: command.intent.sessionId });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(container.querySelector("iframe")).toBe(frame);
    unmount(); expect(mocks.release).toHaveBeenCalledWith("frame-a");
  });

  it("runs the shell's own shortcuts when the frame forwards them, and puts focus in the opened conversation", async () => {
    // 2026-09-16 review, U8: with focus inside the cross-origin frame the
    // shell's window listeners hear no key, so the bridge forwards a closed set.
    const { useUiStore } = await import("@/lib/store");
    const { SHORTCUT_HELP_TOGGLE_EVENT } = await import("@/components/ui/ShortcutHelp");
    useUiStore.setState({ sidebarCollapsed: false });
    const { container } = mount();
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const command = post.mock.calls[0][0];
    const focus = vi.spyOn(frame, "focus");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: command.requestId, ok: true, sessionId: command.intent.sessionId });
    await waitFor(() => expect(focus).toHaveBeenCalled());

    const help = vi.fn();
    window.addEventListener(SHORTCUT_HELP_TOGGLE_EVENT, help);
    // The palette this used to open is gone (2026-09-22); its name is now just
    // an unknown shortcut, dropped like any other.
    emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 3, shortcut: "command-palette" });
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 4, shortcut: "sidebar" });
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 5, shortcut: "shortcuts" });
    expect(help).toHaveBeenCalledTimes(1);
    emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 6, shortcut: "navigate-anywhere" });
    emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 7, shortcut: "sidebar" }, "https://evil.example");
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    expect(help).toHaveBeenCalledTimes(1);
    window.removeEventListener(SHORTCUT_HELP_TOGGLE_EVENT, help);
  });

  it("forwards a shell shortcut from the frame only as far as the single-character switch allows: ? is off, the sidebar chord is not", async () => {
    // WCAG 2.2 SC 2.1.4: the frame's `?` is the same single-character shortcut as the shell's own, so turning it off silences both.
    const { useUiStore } = await import("@/lib/store");
    const { SHORTCUT_HELP_TOGGLE_EVENT } = await import("@/components/ui/ShortcutHelp");
    useUiStore.setState({ sidebarCollapsed: false, singleKeyShortcuts: false });
    try {
      const { container } = mount();
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
      const command = post.mock.calls[0][0];
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: command.requestId, ok: true, sessionId: command.intent.sessionId });
      const help = vi.fn();
      window.addEventListener(SHORTCUT_HELP_TOGGLE_EVENT, help);
      emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 3, shortcut: "shortcuts" });
      expect(help).not.toHaveBeenCalled();
      emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 4, shortcut: "sidebar" });
      expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      useUiStore.setState({ singleKeyShortcuts: true });
      emit(frame, { type: "evimed.runtime-ui.shell-shortcut", seq: 5, shortcut: "shortcuts" });
      expect(help).toHaveBeenCalledTimes(1);
      window.removeEventListener(SHORTCUT_HELP_TOGGLE_EVENT, help);
    } finally {
      useUiStore.setState({ singleKeyShortcuts: true });
    }
  });

  describe("a conversation opened while the project's runtime settings are being applied", () => {
    // 2026-10-04: the first conversation after a release met 423
    // `plugin_apply_in_progress` for the ten to forty seconds an apply took, and
    // the notice page said 「对话暂时打不开」. The control plane waits for the
    // apply itself; what is left is said quietly and opened again by itself.
    const notice = (frame: HTMLIFrameElement, code: string) => emit(frame, { type: "evimed.runtime-ui.notice", code,
      title: "对话暂时打不开", detail: "正在为这个项目准备运行环境，通常半分钟内完成。完成后再试一次即可。" });

    it("says it is preparing, shows no alert, and opens the conversation again by itself", async () => {
      vi.useFakeTimers();
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      notice(container.querySelector("iframe")!, "plugin_apply_in_progress");
      expect(screen.getByText("正在准备运行环境")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(mocks.create).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
      expect(mocks.create).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).toBeNull();
      // Once the conversation opens the line is gone with the cover.
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
      expect(screen.queryByText("正在准备运行环境")).toBeNull();
    });

    it("gives up after five tries and says so with the retry, never the usage page", async () => {
      vi.useFakeTimers();
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      for (let tried = 1; tried <= 5; tried++) {
        notice(container.querySelector("iframe")!, "plugin_apply_in_progress");
        expect(screen.queryByRole("alert")).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
        expect(mocks.create).toHaveBeenCalledTimes(tried + 1);
      }
      notice(container.querySelector("iframe")!, "plugin_apply_in_progress");
      expect(screen.getByRole("alert")).toHaveTextContent("正在为这个项目准备运行环境");
      expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /用量|额度/ })).toBeNull();
    });

    it("leaves every other notice as the alert it was", async () => {
      const { container } = mount(null, "/app/chat/session-a");
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      notice(container.querySelector("iframe")!, "runtime_limit_exceeded");
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(screen.queryByText("正在准备运行环境")).toBeNull();
    });

    it("does not fail the opening when its own start is refused for an apply under way", async () => {
      mocks.start.mockRejectedValue(new WebApiError("Plugin settings are being applied; retry shortly.", { status: 423, code: "plugin_apply_in_progress" }));
      const { container } = mount(null, "/app/chat/session-a");
      await waitFor(() => expect(mocks.start).toHaveBeenCalled());
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("deduplicates the shell and iframe refusals and waits for memory maintenance", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValueOnce(new WebApiError("Maintenance in progress.", { status: 409, code: "memory_source_cleanup_busy" }));
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      notice(container.querySelector("iframe")!, "memory_source_cleanup_busy");
      expect(screen.getByText("正在整理记忆")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
      expect(mocks.create).toHaveBeenCalledTimes(2);
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
      expect(screen.queryByText("正在整理记忆")).toBeNull();
    });

    it("keeps the draft across repeated maintenance refusals until the two-minute deadline", async () => {
      vi.useFakeTimers();
      const { container } = mount(null, "/app/chat");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      fireEvent.change(screen.getByRole("textbox", { name: "输入你想做的事" }), { target: { value: "继续写" } });
      for (let attempt = 0; attempt < 7; attempt++) {
        notice(container.querySelector("iframe")!, "memory_source_cleanup_busy");
        expect(screen.getByText("正在整理记忆")).toBeVisible();
        expect(screen.queryByRole("alert")).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      }
      expect(screen.getByRole("textbox", { name: "输入你想做的事" })).toHaveValue("继续写");
      await act(async () => { await vi.advanceTimersByTimeAsync(105999); });
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByRole("alert")).toHaveTextContent("整理记忆超时");
      expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
    });

    it("automatically retries after the native session call reports maintenance", async () => {
      vi.useFakeTimers();
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: false, error: "memory_source_cleanup_busy" });
      expect(screen.getByText("正在整理记忆")).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
      expect(mocks.create).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("lets readiness supersede a cleanup refusal and retries the same opening only on a fresh refusal", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValueOnce(new WebApiError("Maintenance in progress.", { status: 409, code: "memory_source_cleanup_busy" }));
      const frameId = "frame-retry";
      mocks.create.mockResolvedValueOnce(binding).mockResolvedValueOnce({
        ...binding, frameId, frameUrl: `${mocks.profile.uiOrigin}/__evimed/f/${frameId}/`,
      });
      const { container } = mount(null, "/app/chat/session-a");
      const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      await advance(0);
      expect(screen.getByText("正在整理记忆")).toBeVisible();
      const first = container.querySelector("iframe")!;
      const initial = vi.spyOn(first.contentWindow!, "postMessage");
      emit(first, { type: "evimed.runtime-ui.ready" });
      await advance(4_000);
      expect(initial).toHaveBeenCalledTimes(1);
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.start).toHaveBeenCalledTimes(1);

      const { requestId, intent } = initial.mock.calls[0][0];
      emit(first, { type: "evimed.runtime-ui.ack", seq: 2, requestId, ok: false, error: "memory_source_cleanup_busy" });
      await advance(1_999);
      expect(mocks.create).toHaveBeenCalledTimes(1);
      await advance(1);
      const second = container.querySelector("iframe")!;
      expect(second).not.toBe(first);
      const retried = vi.spyOn(second.contentWindow!, "postMessage");
      emit(second, { type: "evimed.runtime-ui.ready", frameId });
      expect(retried).toHaveBeenCalledTimes(1);
      expect(retried.mock.calls[0][0]).toMatchObject({ requestId, intent });
      emit(second, { type: "evimed.runtime-ui.ack", frameId, seq: 2, requestId, ok: true, sessionId: "session-a" });
      await advance(0);
      emit(second, { type: "evimed.runtime-ui.session", frameId, seq: 3, sessionId: "session-native" });
      await advance(4_000);
      expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-native");
      expect(container.querySelector("iframe")).toBe(second);
      expect(retried).toHaveBeenCalledTimes(1);
      expect(mocks.create).toHaveBeenCalledTimes(2);
      expect(mocks.start).toHaveBeenCalledTimes(2);
    });
  });

  describe("a conversation opened while every research environment of the deployment is taken", () => {
    // 2026-10-05, live acceptance: the host's four slots (shared with other
    // products) were taken and the researcher was shown a refusal. A full house is
    // a place in line: one plain line, asked again by itself with a backoff that
    // honours the control plane's `Retry-After`, started when a slot frees. The
    // researcher's own ceiling (`runtime_limit_exceeded`) stays an honest refusal.
    const FULL = "所有运行环境都在使用中，空出后会自动开始。";
    const full = (retryAfterSeconds: number | null = 5) => new WebApiError("Every runtime slot of the server is taken; limit is 4.", { status: 429, code: "runtime_capacity_full", retryAfterSeconds });

    it("says one plain line, no alert and no retry button, and starts by itself once a slot frees", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValueOnce(full());
      mocks.start.mockRejectedValueOnce(full());
      mocks.start.mockResolvedValue(undefined);
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText(FULL)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
      expect(mocks.start).toHaveBeenCalledTimes(1);
      // Asked again at the control plane's pace (five seconds), then a little slower.
      await act(async () => { await vi.advanceTimersByTimeAsync(4_900); });
      expect(mocks.start).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(mocks.start).toHaveBeenCalledTimes(2);
      expect(screen.getByText(FULL)).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(7_700); });
      expect(mocks.start).toHaveBeenCalledTimes(2);
      const bindings = mocks.create.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      // The third ask finds room: the conversation opens again, against a runtime that is up.
      expect(mocks.start.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(mocks.create.mock.calls.length).toBeGreaterThan(bindings);
      expect(screen.queryByText(FULL)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("waits past the opening's own deadline: nothing has stalled while it stands in line", async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mocks.start.mockRejectedValue(full(15));
      mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: null, startError: null });
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
      expect(screen.getByText(FULL)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      // Never faster than the hint, and not unbounded: one ask per fifteen seconds at most.
      expect(mocks.start.mock.calls.length).toBeLessThanOrEqual(1 + 300 / 15);
      expect(mocks.start.mock.calls.length).toBeGreaterThan(10);
      expect(mocks.status).toHaveBeenCalledTimes(1);
    });

    it("takes the frame document's own notice as the same wait, with one timer", async () => {
      vi.useFakeTimers();
      mocks.start.mockResolvedValue(undefined);
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      emit(container.querySelector("iframe")!, { type: "evimed.runtime-ui.notice", code: "runtime_capacity_full", title: "对话暂时打不开", detail: FULL });
      emit(container.querySelector("iframe")!, { type: "evimed.runtime-ui.notice", code: "runtime_capacity_full", title: "对话暂时打不开", detail: FULL });
      expect(screen.getByText(FULL)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      const asked = mocks.start.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
      // One ask, which found room, and the opening's own start again against the runtime that is up.
      expect(mocks.start.mock.calls.length).toBe(asked + 2);
    });

    it("stops asking when the reader leaves, and does not ask for a hidden conversation", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValue(full());
      const { unmount } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const asked = mocks.start.mock.calls.length;
      unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(mocks.start.mock.calls.length).toBe(asked);
    });

    it("turns to an honest refusal when a later ask meets the researcher's own ceiling or another refusal", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValueOnce(full());
      mocks.start.mockRejectedValue(new WebApiError("Too many running runtimes for this user; limit is 2.", { status: 429, code: "runtime_limit_exceeded" }));
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText(FULL)).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
      expect(screen.getByRole("alert")).toHaveTextContent("你同时进行的任务已达上限，先结束一个再试。");
      expect(screen.queryByText(FULL)).toBeNull();
    });
  });

  describe("a conversation opened while the previous task's runtime is still being cleaned up", () => {
    // 2026-10-07, audit B03 (P0): one stuck cleanup refused every start of a project for hours, and the
    // page offered 「查看额度」 and nothing else — the refusal was classed as a ceiling and every
    // ceiling read as a spending one. The refusal is said for what it is: a wait, on the cover; and
    // when the wait is long, the retry and the way to what the project already holds.
    const WAIT_LINE = "正在清理上一次任务的运行环境，完成后自动继续";
    const GAVE_UP = "运行环境还没有清理完成，暂时不能继续这个对话。稍后再试，已有成果可以先阅读。";
    const cleaning = (status = 503, code = "runtime_cleanup_required") => new WebApiError("The previous runtime needs cleanup.", { status, code, retryAfterSeconds: 5 });
    const noQuotaPage = () => {
      expect(screen.queryByRole("button", { name: /额度|用量/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "去模拟充值" })).toBeNull();
    };

    it("covers the conversation with its title and one line, asks again by itself, and opens when the cleanup is done", async () => {
      vi.useFakeTimers();
      rememberConversationTitles([{ sessionId: "session-a", title: "ASPREE试验主要结论" } as WebAgentRun]);
      mocks.start.mockRejectedValueOnce(cleaning());
      mocks.start.mockRejectedValueOnce(cleaning());
      mocks.start.mockResolvedValue(undefined);
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const cover = screen.getByRole("status");
      expect(cover).toHaveTextContent("ASPREE试验主要结论");
      expect(cover).toHaveTextContent(WAIT_LINE);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: /重试|已有成果/ })).toBeNull();
      noQuotaPage();
      expect(mocks.start).toHaveBeenCalledTimes(1);
      // At the pace the control plane named (five seconds), not before.
      await act(async () => { await vi.advanceTimersByTimeAsync(4_900); });
      expect(mocks.start).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(mocks.start).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      const bindings = mocks.create.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
      // The third ask finds the cleanup done: the conversation opens again, against a runtime that is up.
      expect(mocks.start.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(mocks.create.mock.calls.length).toBeGreaterThan(bindings);
      expect(screen.queryByText(WAIT_LINE)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("says it for a runtime that is still stopping the same way", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValue(new WebApiError("The runtime is stopping; retry shortly.", { status: 409, code: "runtime_busy" }));
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      expect(screen.queryByRole("alert")).toBeNull();
      noQuotaPage();
    });

    it("says it before the start is refused, when the status already reports a cleanup under way", async () => {
      vi.useFakeTimers();
      mocks.create.mockImplementation(() => new Promise(() => {}));
      mocks.start.mockImplementation(() => new Promise(() => {}));
      mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: null, startError: null, cleanupPending: true });
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: "environment", startError: null, cleanupPending: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_600); });
      expect(screen.getByRole("status")).toHaveTextContent("正在打开");
      expect(screen.getByRole("status")).not.toHaveTextContent(WAIT_LINE);
    });

    it("takes the frame document's own notice as the same wait", async () => {
      vi.useFakeTimers();
      mocks.start.mockResolvedValue(undefined);
      const { container } = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const detail = errorCodeMessage("runtime_cleanup_required");
      emit(container.querySelector("iframe")!, { type: "evimed.runtime-ui.notice", code: "runtime_cleanup_required", title: "对话暂时打不开", detail });
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      expect(screen.queryByRole("alert")).toBeNull();
      noQuotaPage();
      const bindings = mocks.create.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
      // One ask found the cleanup done and the conversation is opened again.
      expect(mocks.create.mock.calls.length).toBeGreaterThan(bindings);
      expect(screen.queryByText(WAIT_LINE)).toBeNull();
    });

    it("after two minutes says it is taking long, with 重试 and the way to what the project holds — never the quota page", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValue(cleaning());
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(100_000); });
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(GAVE_UP);
      expect(screen.getByRole("button", { name: "重试" })).toHaveFocus();
      expect(screen.getByRole("button", { name: "查看已有成果" })).toBeInTheDocument();
      noQuotaPage();
      expect(screen.queryByText(WAIT_LINE)).toBeNull();
      // Not asked without end: the allowance of waiting is spent.
      const asked = mocks.start.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(mocks.start.mock.calls.length).toBe(asked);
    });

    it("重试 gives it a fresh allowance, and the brief the reader came with is sent when it opens", async () => {
      vi.useFakeTimers();
      const intent = { kind: "create", sessionId: "session-new", draft: "我的草稿：司美格鲁肽的心血管获益", requestId: "request-draft", projectId: "default" };
      mocks.start.mockRejectedValue(cleaning());
      const { container } = mount({ runtimeUiIntent: intent }, "/app/chat");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      expect(screen.getByRole("alert")).toHaveTextContent(GAVE_UP);
      // The cleanup finished meanwhile.
      mocks.start.mockReset(); mocks.start.mockResolvedValue(undefined);
      const bindings = mocks.create.mock.calls.length;
      await act(async () => { screen.getByRole("button", { name: "重试" }).click(); await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.create.mock.calls.length).toBe(bindings + 1);
      expect(screen.queryByRole("alert")).toBeNull();
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(post.mock.calls[0][0]).toMatchObject({ type: "evimed.runtime-ui.navigate", requestId: "request-draft", intent: { sessionId: "session-new", draft: intent.draft } });
    });

    it("重试 keeps what was typed on the new conversation's cover and hands it over when it opens", async () => {
      vi.useFakeTimers();
      const intent = { kind: "create", sessionId: "session-new", requestId: "request-typed", projectId: "default" };
      mocks.start.mockRejectedValue(cleaning());
      const { container } = mount({ runtimeUiIntent: intent }, "/app/chat");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      act(() => { fireEvent.change(screen.getByRole("textbox", { name: "输入你想做的事" }), { target: { value: "帮我写一份提纲" } }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      mocks.start.mockReset(); mocks.start.mockResolvedValue(undefined);
      await act(async () => { screen.getByRole("button", { name: "重试" }).click(); await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("textbox", { name: "输入你想做的事" })).toHaveValue("帮我写一份提纲");
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(post.mock.calls[0][0]).toMatchObject({ requestId: "request-typed", intent: { draft: "帮我写一份提纲" } });
    });

    it("重试 after the give-up waits again for a fresh two minutes if the cleanup is still not done", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValue(cleaning());
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      expect(screen.getByRole("alert")).toHaveTextContent(GAVE_UP);
      await act(async () => { screen.getByRole("button", { name: "重试" }).click(); await vi.advanceTimersByTimeAsync(0); });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(80_000); });
      expect(screen.getByRole("alert")).toHaveTextContent(GAVE_UP);
    });

    it("查看已有成果 opens the report this conversation delivered, read without a runtime", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValue(cleaning());
      mocks.listRuns.mockResolvedValue([
        { id: "run_other", sessionId: "session-other", createdAt: "2026-10-07T09:00:00.000Z", artifacts: ["deliverables/other.md"] },
        { id: "run_old", sessionId: "session-a", createdAt: "2026-10-06T09:00:00.000Z", artifacts: ["deliverables/old.md"] },
        { id: "run_new", sessionId: "session-a", createdAt: "2026-10-07T09:00:00.000Z", artifacts: ["deliverables/notes.md", "deliverables/clinical-evidence-report.md"] },
      ]);
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      await act(async () => { screen.getByRole("button", { name: "查看已有成果" }).click(); await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId("path")).toHaveTextContent("/app/runs/run_new/files/deliverables/clinical-evidence-report.md");
      expect(screen.getByText("run file reader")).toBeInTheDocument();
    });

    it("查看已有成果 opens the project's files when the conversation delivered nothing, or the ledger cannot be read", async () => {
      vi.useFakeTimers();
      mocks.start.mockRejectedValue(cleaning());
      mocks.listRuns.mockResolvedValue([{ id: "run_a", sessionId: "session-a", createdAt: "2026-10-07T09:00:00.000Z", artifacts: [] }]);
      const first = mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      await act(async () => { screen.getByRole("button", { name: "查看已有成果" }).click(); await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId("path")).toHaveTextContent("/app/files");
      // The project named in the address: a bare /app/files is the account's materials, not this conversation's project.
      expect(screen.getByTestId("search")).toHaveTextContent(/^\?scope=default$/);
      first.unmount();

      mocks.listRuns.mockRejectedValue(new Error("ledger down"));
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
      await act(async () => { screen.getByRole("button", { name: "查看已有成果" }).click(); await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByTestId("path")).toHaveTextContent("/app/files");
      expect(screen.getByTestId("search")).toHaveTextContent(/^\?scope=default$/);
    });

    it("says the same for a binding refused for the cleanup, and waits for it the same way", async () => {
      vi.useFakeTimers();
      mocks.create.mockRejectedValueOnce(cleaning());
      mount(null, "/app/chat/session-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole("status")).toHaveTextContent(WAIT_LINE);
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
      expect(mocks.create.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText(WAIT_LINE)).toBeNull();
    });
  });

  describe("every other refusal of a start is said for its own cause", () => {
    it("tells the project's own scheduled research from a quota: its own sentence, a retry, and the scheduled tasks — no usage page", async () => {
      mocks.start.mockRejectedValue(new WebApiError("This project runtime is completing bounded proactive research.", { status: 423, code: "runtime_reserved_for_autopilot" }));
      mount(null, "/app/chat/session-a");
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("这个项目正在执行你设定的定时任务，结束后即可继续。");
      expect(alert).not.toHaveTextContent("主动研究");
      expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /额度|用量/ })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "查看定时任务" }));
      expect(screen.getByTestId("path")).toHaveTextContent("/app/autopilot");
      expect(screen.getByText("scheduled tasks")).toBeInTheDocument();
    });

    it("reads the autopilot hold on the frame document's notice page the same way", async () => {
      const { container } = mount(null, "/app/chat/session-a");
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      emit(container.querySelector("iframe")!, { type: "evimed.runtime-ui.notice", code: "runtime_reserved_for_autopilot", title: "对话暂时打不开", detail: errorCodeMessage("runtime_reserved_for_autopilot") });
      expect(await screen.findByRole("alert")).toHaveTextContent("这个项目正在执行你设定的定时任务，结束后即可继续。");
      expect(screen.getByRole("button", { name: "查看定时任务" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /额度|用量/ })).toBeNull();
    });

    it("does not call a rate limit, or a lock of another cause, a quota problem: a retry and nothing else", async () => {
      for (const refusal of [
        new WebApiError("Too many requests.", { status: 429, code: "rate_limited" }),
        new WebApiError("Locked.", { status: 423, code: "some_future_lock" }),
      ]) {
        mocks.create.mockRejectedValueOnce(refusal);
        const view = mount();
        const alert = await screen.findByRole("alert");
        expect(alert).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /额度|用量|已有成果|定时任务/ })).toBeNull();
        view.unmount();
      }
    });

    it("keeps the spending refusals to the allowance page whichever way they arrive", async () => {
      // The start call, the binding and the notice page agree: a spend refusal is the one cause the page lifts.
      mocks.start.mockRejectedValueOnce(new WebApiError("This request would exceed the usage limit.", { status: 402, code: "usage_budget_exceeded" }));
      const view = mount(null, "/app/chat/session-a");
      expect(await screen.findByRole("alert")).toHaveTextContent(errorCodeMessage("usage_budget_exceeded"));
      expect(screen.getByRole("button", { name: "查看用量" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
      view.unmount();

      const { container } = mount(null, "/app/chat/session-a");
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      emit(container.querySelector("iframe")!, { type: "evimed.runtime-ui.notice", code: "credits_exhausted", title: "对话暂时打不开", detail: errorCodeMessage("credits_exhausted") });
      expect(await screen.findByRole("alert")).toHaveTextContent(errorCodeMessage("credits_exhausted"));
      expect(await screen.findByRole("button", { name: "查看用量" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    });
  });

  it("offers retry on frame failure without silently switching dispatchers", async () => {
    mocks.create.mockRejectedValueOnce(new Error("Unavailable")); mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("对话暂时无法连接");
    // Focus lands on the one thing to do next (U8).
    await waitFor(() => expect(screen.getByRole("button", { name: "重试" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  });

  it("replaces a frame whose scoped native initialization timed out when the person retries", async () => {
    mocks.create.mockResolvedValueOnce(binding).mockResolvedValueOnce({ ...binding, frameId: "frame-b", frameUrl: "https://host.example:8443/__evimed/f/frame-b/" });
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const first = container.querySelector("iframe")!;
    emit(first, { type: "evimed.runtime-ui.error", error: "NATIVE_NOT_READY" });
    expect(await screen.findByRole("alert")).toHaveTextContent("对话没有完成初始化");
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(container.querySelector("iframe")?.src).toContain("/f/frame-b/"));
    expect(container.querySelector("iframe")).not.toBe(first);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a");
  });

  // Every frame refusal used to arrive as 「研究会话暂时无法连接」 with a retry
  // button beside it. Both halves were wrong for a ceiling: the sentence named
  // a cause the code contradicts, and the only offered action is the one action
  // that cannot work while the window is full.
  const dailyLimit = () => new WebApiError("This account reached its daily spending limit.", {
    status: 402, code: "credits_daily_limit_reached", requestId: "req_402", retryAfterSeconds: 11_520,
  });

  it("names the ceiling that refused the frame, says when it frees, and offers the usage page instead of a retry", async () => {
    mocks.create.mockRejectedValueOnce(dailyLimit());
    mount();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("今日额度上限已到");
    expect(alert).toHaveTextContent("约 3 小时 12 分后额度开始释放");
    expect(alert).toHaveTextContent("不是整点清零");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    // This deployment does not bill research, so the page is 用量 and so is the button.
    await userEvent.click(await screen.findByRole("button", { name: "查看用量" }));
    expect(screen.getByTestId("path")).toHaveTextContent("/app/account");
    expect(screen.getByTestId("search")).toHaveTextContent("?tab=usage");
    expect(screen.queryByRole("button", { name: "查看额度" })).toBeNull();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  // The page behind the button is named by the deployment: 额度 only where
  // research is billed (`useResearchBilling`), and the button says what the
  // page is called.
  it("calls the usage page 额度 on a deployment that bills research, and goes to the same address", async () => {
    mocks.allowance.mockResolvedValue(billing(true));
    mocks.create.mockRejectedValueOnce(dailyLimit());
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("今日额度上限已到");
    await userEvent.click(await screen.findByRole("button", { name: "查看额度" }));
    expect(screen.getByTestId("path")).toHaveTextContent("/app/account");
    expect(screen.getByTestId("search")).toHaveTextContent("?tab=usage");
    expect(screen.queryByRole("button", { name: "查看用量" })).toBeNull();
  });

  it("says 查看用量 until the deployment has said it bills research, and offers the way to the page at once", async () => {
    let answer!: (value: object) => void;
    mocks.allowance.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mocks.create.mockRejectedValueOnce(dailyLimit());
    mount();
    expect(await screen.findByRole("button", { name: "查看用量" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看额度" })).toBeNull();
    await act(async () => { answer(billing(true)); });
    expect(screen.getByRole("button", { name: "查看额度" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看用量" })).toBeNull();
  });

  it("says 查看用量 when the deployment's answer cannot be read, and still offers the way", async () => {
    mocks.allowance.mockRejectedValue(new Error("network"));
    mocks.create.mockRejectedValueOnce(dailyLimit());
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("今日额度上限已到");
    await waitFor(() => expect(mocks.allowance).toHaveBeenCalled());
    await act(async () => {});
    await userEvent.click(screen.getByRole("button", { name: "查看用量" }));
    expect(screen.getByTestId("search")).toHaveTextContent("?tab=usage");
    expect(screen.queryByRole("button", { name: "查看额度" })).toBeNull();
  });

  it("reads the allowance only when a ceiling refused the conversation, not for every conversation that opens", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    await act(async () => {});
    expect(mocks.allowance).not.toHaveBeenCalled();
  });

  // A deployment whose wallet is simulated refuses under its own code. What
  // lifts that refusal is a simulated top-up, so the action offered is the
  // simulated recharge page rather than the allowance page — and the code says
  // which wallet it is, so nothing has to be read to name the button.
  const simulatedExhausted = () => new WebApiError("The simulated allowance is too low.", {
    status: 402, code: "simulated_credits_exhausted", requestId: "req_402_sim",
  });

  it("offers the simulated recharge page, not the allowance page or a retry, when the simulated allowance refused the conversation", async () => {
    mocks.allowance.mockResolvedValue(billing(true));
    mocks.create.mockRejectedValueOnce(simulatedExhausted());
    mount();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(errorCodeMessage("simulated_credits_exhausted"));
    expect(alert).toHaveTextContent("模拟额度不足");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看额度" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看用量" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "去模拟充值" }));
    expect(screen.getByTestId("path")).toHaveTextContent(SIMULATED_WALLET_PAGES.recharge);
    expect(screen.getByText("simulated wallet")).toBeInTheDocument();
    await act(async () => {});
    expect(mocks.allowance).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("offers the same way when it is the runtime's start that the simulated allowance refused", async () => {
    mocks.start.mockRejectedValueOnce(simulatedExhausted());
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("模拟额度不足");
    expect(screen.getByRole("button", { name: "去模拟充值" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看用量" })).toBeNull();
  });

  it("offers the same way when the frame's own notice page names the simulated allowance", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const detail = errorCodeMessage("simulated_credits_exhausted");
    emit(frame, { type: "evimed.runtime-ui.notice", code: "simulated_credits_exhausted", title: "对话暂时打不开", detail });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    // Neither a wait nor ending another conversation lifts it: no retry, and the recharge page.
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "去模拟充值" }));
    expect(screen.getByTestId("path")).toHaveTextContent(SIMULATED_WALLET_PAGES.recharge);
    expect(screen.getByText("simulated wallet")).toBeInTheDocument();
  });

  // The other ceilings are untouched: a concurrency notice still offers a
  // retry and no page, and a real wallet's refusal still leads to the allowance.
  it("keeps a concurrency notice and a real wallet's refusal as they were", async () => {
    const { container, unmount } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    emit(container.querySelector("iframe")!, { type: "evimed.runtime-ui.notice", code: "runtime_limit_exceeded", title: "对话暂时打不开", detail: "" });
    // Said as the cap it is, whatever the page titled itself: the code decides what the refusal is.
    expect(await screen.findByRole("alert")).toHaveTextContent("你同时进行的任务已达上限，先结束一个再试。");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去模拟充值" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看用量" })).toBeNull();
    unmount();

    mocks.allowance.mockResolvedValue(billing(true));
    mocks.create.mockRejectedValueOnce(new WebApiError("Out of credits.", { status: 402, code: "credits_exhausted" }));
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent(errorCodeMessage("credits_exhausted"));
    expect(await screen.findByRole("button", { name: "查看额度" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去模拟充值" })).toBeNull();
  });

  // A refusal that is not a ceiling keeps its retry, but stops claiming the
  // cause was the connection.
  it("renders a disabled surface as the reason it gave rather than as a connection fault", async () => {
    mocks.create.mockRejectedValueOnce(new WebApiError("The native UI is not enabled.", {
      status: 404, code: "runtime_ui_not_enabled", requestId: "req_404",
    }));
    mount();
    const alert = await screen.findByRole("alert");
    // The registry's `^runtime_` family sentence, reaching a pixel for the
    // first time: this build has held it since the registry existed.
    expect(alert).toHaveTextContent("运行时出现问题，稍后重试。");
    expect(alert).not.toHaveTextContent("对话暂时无法连接");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  // An ended session is already being handled — `fetchWithWebAuth` announces it
  // and the shell moves to the login route — so a retry here races that instead
  // of fixing anything.
  it("tells an expired login to log in again and does not offer a retry", async () => {
    mocks.create.mockRejectedValueOnce(new WebApiError("Session expired.", {
      status: 401, code: "authentication_required", requestId: "req_401",
    }));
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("登录已失效，请重新登录。");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看用量" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看额度" })).toBeNull();
    expect(mocks.allowance).not.toHaveBeenCalled();
  });

  it("passes a persisted revision reference to the existing native draft without submitting it", async () => {
    const referenceId = `rr_${"a".repeat(64)}`;
    const intent = { kind: "open", sessionId: "session-a", draft: "Frozen selection:\n", requestId: "request-revision", projectId: "default", resultRevision: { referenceId } };
    const { container } = mount({ runtimeUiIntent: intent });
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toMatchObject({ type: "evimed.runtime-ui.navigate", intent: { draft: intent.draft, resultRevision: { referenceId } } });
    expect(post.mock.calls[0][0].type).not.toContain("prompt");
  });

  it("keeps a capability intent pending until a matching success acknowledgement", async () => {
    const intent = { kind: "create", sessionId: "session-new", draft: "Evidence brief", requestId: "request-a", projectId: "default" };
    const { container } = mount({ runtimeUiIntent: intent });
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toMatchObject({ type: "evimed.runtime-ui.navigate", requestId: "request-a", frameId: "frame-a", intent: { sessionId: "session-new", draft: "Evidence brief" } });
    expect(post.mock.calls[0][1]).toBe(mocks.profile.uiOrigin);
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "wrong", ok: true, sessionId: "session-new" });
    expect(screen.getByText("正在打开")).toBeInTheDocument();
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: "request-a", ok: true, sessionId: "session-canonical" });
    await waitFor(() => expect(screen.queryByText("正在打开")).toBeNull());
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-canonical");
  });

  it("positions task origin failure over its pane and recovers through retry", async () => {
    mocks.profile.uiOrigin = "";
    mocks.me.mockRejectedValueOnce(new Error("offline"));
    taskPane.sessionId = "session-exec";
    const { container } = mount(null, "/app/active-research");
    const alert = await screen.findByRole("alert");
    expect(alert.closest("[data-task-frame]")).toHaveStyle({ left: "300px", top: "60px", width: "700px", height: "500px" });
    mocks.me.mockImplementation(async () => { mocks.profile.uiOrigin = "https://host.example:8443"; return {}; });
    await userEvent.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
  });

  it("shows an explicit unavailable state when the deployment has no native surface", async () => {
    mocks.profile.uiOrigin = ""; mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("对话暂时无法连接");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("opens chat on the configured login host when an HTTPS alias cannot share its frame cookie", async () => {
    vi.stubGlobal("location", new URL("https://alias.example/app/chat?token=private"));
    const read = vi.fn().mockResolvedValue(Response.json({ data: { checks: { publicUrl: { ok: true, origin: "https://host.example" } } } }));
    vi.stubGlobal("fetch", read);
    mocks.warm.mockClear();
    try {
      const { container } = mount();
      const entry = await screen.findByRole("link", { name: "打开聊天入口" });
      expect(entry).toHaveAttribute("href", "https://host.example/app/chat");
      expect(entry).toHaveAttribute("referrerpolicy", "no-referrer");
      expect(read).toHaveBeenCalledWith("/api/ready", expect.objectContaining({ mode: "same-origin", credentials: "omit", redirect: "error" }));
      expect(container.querySelector("iframe")).toBeNull();
      expect(mocks.start).not.toHaveBeenCalled();
      expect(mocks.warm).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it("rejects an unrelated chat entry and can retry without fetching credentials", async () => {
    vi.stubGlobal("location", new URL("https://alias.example"));
    const readiness = (origin: string) => Response.json({ data: { checks: { publicUrl: { ok: true, origin } } } });
    const read = vi.fn().mockResolvedValueOnce(readiness("https://host.example@other.example"))
      .mockResolvedValueOnce(readiness("https://host.example"));
    vi.stubGlobal("fetch", read);
    try {
      mount();
      const retry = await screen.findByRole("button", { name: "重试" });
      expect(screen.queryByRole("link", { name: "打开聊天入口" })).toBeNull();
      await userEvent.click(retry);
      expect(await screen.findByRole("link", { name: "打开聊天入口" })).toHaveAttribute("href", "https://host.example/app/chat");
    } finally { vi.unstubAllGlobals(); }
  });
  it("opens the resident frame directly on the configured HTTPS host", async () => {
    vi.stubGlobal("location", new URL("https://host.example/app/chat"));
    const read = vi.fn();
    vi.stubGlobal("fetch", read);
    try {
      const { container } = mount();
      await waitFor(() => expect(container.querySelector("iframe")).toHaveAttribute("src", binding.frameUrl));
      expect(screen.queryByRole("link", { name: "打开聊天入口" })).toBeNull();
      expect(read.mock.calls.some(([url]) => url === "/api/ready")).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
  it("keeps GEO acknowledgements and native session selection inside the workflow using one resident frame", async () => {
    const state = { runtimeUiIntent: { kind: "create", projectId: "default", requestId: "request-geo", sessionId: "session-a" } };
    const { container } = mount(state, "/app/geo/geo_one/chat/session-a?step=evidence&result=evidence&view=value");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-geo", ok: true, sessionId: "session-a" });
    await waitFor(() => expect(screen.getByTestId("state")).not.toHaveTextContent("runtimeUiIntent"));
    expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo_one/chat/session-a");
    expect(screen.getByTestId("search")).toHaveTextContent("?step=evidence&result=evidence&view=value");
    emit(frame, { type: "evimed.runtime-ui.session", seq: 3, sessionId: "session-native" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo_one/chat/session-native"));
    expect(screen.getByTestId("search")).toHaveTextContent("view=value");
    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo_one/chat/session-a"));
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("opens deep links and back navigation in the same frame, and mirrors native session selection", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0].intent).toEqual({ kind: "open", sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    await userEvent.click(screen.getByText("Open B"));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1][0].intent.sessionId).toBe("session-b");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: post.mock.calls[1][0].requestId, ok: true, sessionId: "session-b" });
    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    expect(post.mock.calls[2][0].intent.sessionId).toBe("session-a");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 4, requestId: post.mock.calls[2][0].requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.session", seq: 5, sessionId: "session-native" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-native"));
    expect(post).toHaveBeenCalledTimes(3); expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("surfaces unknown sessions without changing the URL or starting a second prompt path", async () => {
    const { container } = mount(null, "/app/chat/unknown-session");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: false, error: "NAVIGATION_FAILED" });
    expect(await screen.findByRole("alert")).toHaveTextContent("这条对话暂时无法打开");
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/unknown-session");
    // Retrying asks for the same task again; a new task is the other way out (U9).
    await userEvent.click(screen.getByRole("button", { name: "新建对话" }));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/chat$/));
  });

  it("opens no conversation until it knows whether there is one to resume, while the runtime warms underneath", async () => {
    // U9: the lookup and the frame used to race, and a frame that won created
    // an empty conversation the lookup then navigated away from. The frame is
    // no longer withheld for it — the runtime it needs is the same either way,
    // so warming under the lookup is free — but it is told to open nothing.
    let answer!: (runs: unknown[]) => void;
    mocks.listRuns.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const { container } = mount();
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const navigations = () => post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await act(async () => {});
    expect(navigations()).toHaveLength(0);
    await act(async () => { answer([{ sessionId: "session-recent" }]); });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-recent"));
    await waitFor(() => expect(navigations()).toHaveLength(1));
    expect(navigations()[0][0].intent).toEqual({ kind: "open", sessionId: "session-recent" });
    // The same document throughout: the lookup cost no rebuild.
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("makes a task chosen inside the frame a history entry that Back returns from", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.session", seq: 3, sessionId: "session-native" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-native"));
    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a"));
  });

  it("recovers an established frame without recreating its document or navigation", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "wrong-session" });
    expect(screen.getByText("正在打开")).toBeInTheDocument();
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.error", seq: 4, error: "NATIVE_NOT_READY" });
    await waitFor(() => expect(mocks.renew).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(container.querySelector("iframe")).toBe(frame);
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 5 });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate")).toHaveLength(1);
    expect(post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.resume")).toHaveLength(1);
  });

  it("releases late frame cookies without mounting a disposed response", async () => {
    let resolveFrame!: (value: typeof binding) => void;
    mocks.create.mockImplementation(() => new Promise(resolve => { resolveFrame = resolve; }));
    const { unmount } = mount(null, "/app/chat/session-a"); unmount();
    await act(async () => resolveFrame(binding));
    expect(mocks.release).toHaveBeenCalledWith("frame-a");
  });

  it("turns a native clear into a fresh task while keeping the same frame", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.session", seq: 3, sessionId: null });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1][0].intent.kind).toBe("create");
    expect(screen.getByTestId("path").textContent).toBe("/app/chat");
    expect(container.querySelector("iframe")).toBe(frame);
  });

  it("retains navigation during reconnect and retransmits the same identity after ready", async () => {
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const navigations = () => post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.connecting", seq: 3 });
    await userEvent.click(screen.getByText("Open B"));
    expect(navigations()).toHaveLength(1);
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 4 });
    await waitFor(() => expect(navigations()).toHaveLength(2));
    const request = navigations()[1][0];
    expect(request.intent).toEqual({ kind: "open", sessionId: "session-b" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 5 });
    await waitFor(() => expect(navigations()).toHaveLength(3));
    expect(navigations()[2][0]).toMatchObject({ requestId: request.requestId, intent: request.intent });
    expect(navigations()[2][0].seq).toBeGreaterThan(request.seq);
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 6, requestId: request.requestId, ok: true, sessionId: "session-b" });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-b");
    expect(container.querySelector("iframe")).toBe(frame);
  });

});

describe("the shell's theme in the frame", () => {
  // jsdom has no matchMedia; the shell asks it only while the preference is
  // "system", to say which scheme that resolves to.
  function stubScheme(dark: boolean) {
    const listeners = new Set<() => void>();
    const media = { matches: dark, addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn) };
    const original = window.matchMedia;
    window.matchMedia = (() => media) as unknown as typeof window.matchMedia;
    return { flip(next: boolean) { media.matches = next; act(() => { for (const fn of [...listeners]) fn(); }); }, listeners,
      restore() { window.matchMedia = original; } };
  }
  // Unmounted first: the store is shared by every test in this file, and a
  // reset while the frame is still mounted re-renders it outside act().
  afterEach(() => { cleanup(); useUiStore.setState({ theme: "system" }); });

  it("answers the frame's first word with the shell's choice, and follows every change", async () => {
    const scheme = stubScheme(false);
    try {
      useUiStore.setState({ theme: "dark" });
      const { container } = mount(null, "/app/chat/session-a");
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      const frame = container.querySelector("iframe")!;
      const post = vi.spyOn(frame.contentWindow!, "postMessage");
      const themes = () => post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.theme").map(([data, origin]) => ({ ...data, origin }));
      // A bridge that never said it was listening is told nothing: an older
      // frame document has no use for the message.
      emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
      expect(themes()).toHaveLength(0);
      emit(frame, { type: "evimed.runtime-ui.booted", seq: 3 });
      await waitFor(() => expect(themes()).toHaveLength(1));
      expect(themes()[0]).toMatchObject({ version: 1, frameId: "frame-a", projectId: "default", preference: "dark", resolved: "dark", origin: mocks.profile.uiOrigin });
      expect(themes()[0].seq).toBeGreaterThan(post.mock.calls[0][0].seq);
      act(() => useUiStore.getState().setTheme("system"));
      await waitFor(() => expect(themes()).toHaveLength(2));
      expect(themes()[1]).toMatchObject({ preference: "system", resolved: "light" });
      // Under "system" an OS flip is news too; under an explicit choice it is not.
      scheme.flip(true);
      await waitFor(() => expect(themes()).toHaveLength(3));
      expect(themes()[2]).toMatchObject({ preference: "system", resolved: "dark" });
      act(() => useUiStore.getState().setTheme("light"));
      await waitFor(() => expect(themes()).toHaveLength(4));
      expect(scheme.listeners.size).toBe(0);
      scheme.flip(false);
      expect(themes()).toHaveLength(4);
      expect(themes().map(entry => entry.seq)).toEqual([...themes().map(entry => entry.seq)].sort((a, b) => a - b));
    } finally { scheme.restore(); }
  });

  it("reaches the kernel's theme runtime through the real bridge and the frame's theme body", async () => {
    useUiStore.setState({ theme: "dark" });
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const origin = "https://shell.example";
    let listener = (_event: unknown) => {};
    const parent = { postMessage: (data: Record<string, unknown>) => {
      window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, origin: mocks.profile.uiOrigin, data }));
    } };
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(data => listener({ data, origin, source: parent }));
    const setTheme = vi.fn();
    const register = vi.fn(() => () => {});
    const overrideTokens = vi.fn(() => () => {});
    const disposers: Array<() => void> = [];
    const ctx: Record<string, unknown> = {
      loader: { await: () => new Promise(() => {}) },
      connection: { generation: { getSnapshot: () => ({}), subscribe: () => () => {} } },
      sessions: { refresh: vi.fn(), create: vi.fn(), scope: () => ({}), list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
      uiWorkspace: { openSession: vi.fn() },
      workspaces: { create: vi.fn(), list: { getSnapshot: () => ({ items: [] }) } },
      conversation: { input: { for: () => ({ setDraft: vi.fn() }) } },
      theme: { register, setTheme, overrideTokens },
      effect: (setup: () => (() => void) | void) => { const dispose = setup(); if (typeof dispose === "function") disposers.push(dispose); },
      on: () => () => {},
    };
    ctx.inject = (_names: string[], callback: (scope: unknown) => void) => callback(ctx);
    const target = {
      __EVIMED_FRAME__: { version: 1, frameId: binding.frameId, projectId: "default", shellOrigin: origin, cwd: "/workspace" },
      parent, addEventListener: (type: string, fn: typeof listener) => { if (type === "message") listener = fn; }, removeEventListener() {},
      setTimeout, clearTimeout, console,
    };
    // The real vocabulary: the palette the theme body applies is the product's
    // one token module, inlined into it at build time.
    const kit = createFrameKit(ctx, target, () => undefined, FRAME_VOCABULARY);
    await act(async () => {
      applyNativeBridge(ctx, {}, target, undefined, kit);
      applyFrameTheme(ctx, {}, target, undefined, kit);
    });
    await waitFor(() => expect(setTheme).toHaveBeenCalledWith("evimed-shell-dark"));
    expect(register).toHaveBeenCalledWith({ id: "evimed-shell-dark", colorScheme: "dark", tokens: {} });
    // Derived, not typed: the send button's glyph is a hard-coded #fff in the
    // kernel, so this fill is the one token that must carry white in both
    // schemes, and a literal here would have gone stale when the brand changed.
    expect(overrideTokens).toHaveBeenCalledWith(
      "@evimed/dsh-socket",
      expect.objectContaining({ "--dsw-alias-button-info-fill": kernelThemeTokens()["--dsw-alias-button-info-fill"] }),
    );
    act(() => useUiStore.getState().setTheme("light"));
    await waitFor(() => expect(setTheme).toHaveBeenLastCalledWith("evimed-shell-light"));
    for (const dispose of disposers.reverse()) dispose();
  });
});

describe("the run behind the task, in the frame", () => {
  async function openTask() {
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    return { ...view, frame, post, sent: (type: string) => post.mock.calls.filter(([data]) => data.type === `evimed.runtime-ui.${type}`).map(([data]) => data) };
  }
  const run = { id: "run-1", sessionId: "session-a", status: "running", startedAt: "2026-09-18T01:00:00.000Z", createdAt: "2026-09-18T01:00:00.000Z",
    artifacts: [], unverifiedArtifacts: [], planItems: [{ id: "evidence", title: "证据综述", status: "delegated", attempts: 0 }] };

  it("reaches the frame once its bridge listens, and follows the run's stream", async () => {
    mocks.listRuns.mockResolvedValue([run]);
    let onEvent: (event: Record<string, unknown>) => void = () => {};
    mocks.subscribe.mockImplementation((_id: string, handler: typeof onEvent) => { onEvent = handler; return () => {}; });
    const { frame, sent } = await openTask();
    expect(mocks.listRuns).not.toHaveBeenCalled();
    emit(frame, { type: "evimed.runtime-ui.booted", seq: 3 });
    await waitFor(() => expect(sent("run-state").at(-1)).toMatchObject({ runId: "run-1", sessionId: "session-a", state: "running", frameId: "frame-a", projectId: "default" }));
    act(() => onEvent({ seq: 1, time: "2026-09-18T01:01:00.000Z", type: "run/progress", currentPhase: "search", phaseCounts: { search: 2 }, children: [] }));
    await waitFor(() => expect(sent("run-state").at(-1)).toMatchObject({ progress: { currentPhase: "search" } }));
    const seqs = sent("run-state").map((data) => data.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  describe("a data source the run went without", () => {
    const connector = (source: "none" | "user") => ({ id: "umls", title: "UMLS", kind: "api-key", unlocks: "", obtainUrl: "https://example.test/umls",
      capabilities: [], keyless: false, validityDays: null, source, own: null, needsAttention: source === "none" });
    const finished = { ...run, status: "succeeded", finishedAt: "2026-09-18T01:05:00.000Z", mode: "open-domain", effectiveAgentId: "open-domain-answer", connectorNeeds: ["umls"], availableActions: [{ kind: "continue", scope: "session", targetId: "session-a" }] };

    it("shows a strip above the frame, opens the credential form in place, and asks for the skipped part in the same conversation", async () => {
      mocks.listRuns.mockResolvedValue([finished]);
      mocks.connectors.mockResolvedValue([connector("none")]);
      mocks.saveConnector.mockResolvedValue({ expiresAt: null, check: "verified" });
      mocks.dispatch.mockResolvedValue({ ...finished, id: "run-2", status: "running", connectorNeeds: undefined });
      const user = userEvent.setup();
      const { frame, container } = await openTask();
      emit(frame, { type: "evimed.runtime-ui.booted", seq: 3 });
      const strip = await screen.findByText("UMLS 还没有配置，相关部分已跳过。");
      // Outside the kernel's frame, ahead of it: the strip is not part of the iframe's page.
      const bar = strip.closest("[data-connector-need]") as HTMLElement;
      expect(bar).not.toBeNull();
      expect(bar.contains(frame)).toBe(false);
      expect(bar.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(container.querySelectorAll("iframe")).toHaveLength(1);

      // The strip is there before the connector list is: until it is read 填写凭据
      // is a link to the settings page, and the button in place comes with it.
      await user.click(await screen.findByRole("button", { name: "填写凭据" }));
      await user.type(screen.getByLabelText("UMLS 凭据"), "umls-secret-key-123");
      mocks.connectors.mockResolvedValue([connector("user")]);
      await user.click(screen.getByRole("button", { name: "保存 UMLS 凭据" }));
      await waitFor(() => expect(mocks.saveConnector).toHaveBeenCalledWith("umls", "umls-secret-key-123"));
      await user.click(await screen.findByRole("button", { name: "补做跳过的部分" }));
      await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledTimes(1));
      // The same conversation, on the line the run was on, as one turn.
      expect(mocks.dispatch).toHaveBeenCalledWith("session-a", expect.stringContaining("UMLS"), expect.stringMatching(/^web-/), "answer");
      // The strip is about the last turn; the follow-up is a new one, so it goes away.
      await waitFor(() => expect(document.querySelector("[data-connector-need]")).toBeNull());
      expect(document.body.textContent).not.toContain("umls-secret-key-123");
    });

    it("is not shown for a conversation whose run left nothing out, and asks the server nothing then", async () => {
      mocks.listRuns.mockResolvedValue([{ ...finished, connectorNeeds: undefined }]);
      const { frame } = await openTask();
      emit(frame, { type: "evimed.runtime-ui.booted", seq: 3 });
      await waitFor(() => expect(mocks.listRuns).toHaveBeenCalled());
      expect(document.querySelector("[data-connector-need]")).toBeNull();
      expect(mocks.connectors).not.toHaveBeenCalled();
    });
  });

  it("refreshes the adjacent project on a validated native same-session settlement", async () => {
    const { frame } = await openTask();
    const settled = vi.fn();
    window.addEventListener("evimed:conversation-settled", settled);
    try {
      emit(frame, { type: "evimed.runtime-ui.turn-settled", seq: 3, sessionId: "session-other" });
      expect(settled).not.toHaveBeenCalled();
      emit(frame, { type: "evimed.runtime-ui.turn-settled", seq: 4, sessionId: "session-a" });
      expect(settled).toHaveBeenCalledTimes(1);
      emit(frame, { type: "evimed.runtime-ui.turn-settled", seq: 4, sessionId: "session-a" });
      expect(settled).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("evimed:conversation-settled", settled); }
  });

  it("keeps the task when the reader opens a delegated child's view inside the frame", async () => {
    mocks.listRuns.mockResolvedValue([run]);
    const { frame } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.booted", seq: 3 });
    await waitFor(() => expect(mocks.listRuns).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.session", seq: 4, sessionId: "child-1", subagent: true, rootSessionId: "session-a" });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a");
    // Another task inside the frame is a navigation, and its run is looked up.
    emit(frame, { type: "evimed.runtime-ui.session", seq: 5, sessionId: "session-b" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-b"));
  });

  it("answers the frame's @ menu with the project's parsed sources, by the request's id", async () => {
    mocks.listSources.mockResolvedValue({ items: [{ id: "src_kb1", revision: 1, projectId: "default", createdAt: "", updatedAt: "", deletedAt: null,
      payload: { paths: ["文献/老年房颤.pdf"], status: "complete", outputs: {} } }], nextCursor: null });
    const { frame, sent } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.kb-query", seq: 3, requestId: "r1", query: "房颤" });
    await waitFor(() => expect(sent("kb-result")).toHaveLength(1));
    expect(sent("kb-result")[0]).toMatchObject({ requestId: "r1", ok: true, items: [{ id: "src_kb1", title: "老年房颤.pdf" }], frameId: "frame-a" });
    // A request id the frame could not have minted is not answered.
    emit(frame, { type: "evimed.runtime-ui.kb-query", seq: 4, requestId: "bad id!", query: "x" });
    mocks.listSources.mockRejectedValue(new Error("offline"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent("kb-result")).toHaveLength(1);
  });

  it("offers the kernel's conversation search to the shell while the frame is ready, answered by request id", async () => {
    const hook = renderHook(() => useRuntimeSessionSearch());
    expect(hook.result.current.available).toBe(false);
    expect(await hook.result.current.search("阿司匹林")).toEqual({ ok: false, items: [], hasMore: false, error: "search_unavailable" });
    const { frame, sent, unmount } = await openTask();
    await waitFor(() => expect(hook.result.current.available).toBe(true));
    const pending = hook.result.current.search("  阿司匹林  ");
    await waitFor(() => expect(sent("search")).toHaveLength(1));
    const request = sent("search")[0];
    expect(request).toMatchObject({ query: "阿司匹林", frameId: "frame-a" });
    emit(frame, { type: "evimed.runtime-ui.search-result", seq: 3, requestId: "someone-else", ok: true, items: [] });
    emit(frame, { type: "evimed.runtime-ui.search-result", seq: 4, requestId: request.requestId, ok: true, hasMore: true, items: [
      { sessionId: "session-b", title: "老年房颤抗凝", snippet: "……阿司匹林……" }, { sessionId: "bad id!", title: "x", snippet: "y" },
    ] });
    expect(await pending).toEqual({ ok: true, hasMore: true, items: [{ sessionId: "session-b", title: "老年房颤抗凝", snippet: "……阿司匹林……" }] });
    const waiting = hook.result.current.search("华法林");
    unmount();
    expect(await waiting).toMatchObject({ ok: false, error: "search_unavailable" });
    await waitFor(() => expect(hook.result.current.available).toBe(false));
  });

  it("follows a branch of a finished turn as a task of its own, saying where it came from", async () => {
    const { frame } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.session", seq: 3, sessionId: "session-fork", forkedFrom: "session-a" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-fork"));
    expect(JSON.parse(screen.getByTestId("state").textContent!)).toMatchObject({ forkedFrom: "session-a", conversationProjectId: "default" });
  });

  it("opens the event or the item a conversation came from when its chip is pressed, and nothing that is not a public id", async () => {
    const { frame } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.open-item", seq: 3, itemId: "../../account" });
    emit(frame, { type: "evimed.runtime-ui.open-item", seq: 4, itemId: "K7Q2M9X4T1B8" });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a");
    emit(frame, { type: "evimed.runtime-ui.open-item", seq: 5, itemId: "k7q2m9x4t1b8" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/frontier/items/k7q2m9x4t1b8"));
  });

  // VCR remediation F3: a link in a reply to a result page is clicked in the frame, which names the study and the tab; the shell spells the address.
  it("opens the 虚拟临床研究 result a reply linked to by a study id and one of the seven tabs, and nothing else the frame could spell", async () => {
    const { frame } = await openTask();
    for (const [seq, fields] of [
      [3, { studyId: "../../account", tab: "matching" }], [4, { studyId: "std_1", tab: "chat" }], [5, { studyId: "std_1", tab: "../matching" }],
      [6, { studyId: "std 1", tab: "matching" }], [7, { studyId: "std_1" }], [8, { tab: "matching" }], [9, { studyId: "x".repeat(161), tab: "matching" }],
      [10, { studyId: "std_1", tab: "models" }], [11, { studyId: 7, tab: "matching" }], [12, { studyId: "std_1", tab: ["matching"] }],
    ] as const) emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq, ...fields });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a");
    emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq: 13, studyId: "std_1", tab: "matching", path: "/app/files", url: "https://evil.example" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/virtual-research/std_1/matching"));
    emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq: 14, studyId: "std_1", tab: "overview" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/virtual-research\/std_1$/));
    emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq: 15, studyId: "std_2", tab: "patients" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/virtual-research/std_2/patients"));
  });

  // 2026-11-02: the reply said an E-value of 3.0 and the page 2.22, the newest comparison of the study; the link now names the comparison.
  it("opens the comparison tab on the saved comparison the reply cited, and names one for no other tab", async () => {
    const { frame } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq: 3, studyId: "std_1", tab: "comparator", object: "cmp_3a" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/virtual-research\/std_1\/comparator$/));
    expect(screen.getByTestId("search")).toHaveTextContent("?object=cmp_3a");
    emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq: 4, studyId: "std_1", tab: "trial", object: "cmp_3a" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/virtual-research\/std_1\/trial$/));
    expect(screen.getByTestId("search")).toBeEmptyDOMElement();
    emit(frame, { type: "evimed.runtime-ui.open-vcr-result", seq: 5, studyId: "std_1", tab: "comparator", object: "../x" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/virtual-research\/std_1\/comparator$/));
    expect(screen.getByTestId("search")).toBeEmptyDOMElement();
  });

  it("opens a file the frame names in the shell's reader, and nothing it could spell as an escape", async () => {
    const { frame } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.open-artifact", seq: 3, runId: "run-1", path: "../../etc/passwd" });
    emit(frame, { type: "evimed.runtime-ui.open-artifact", seq: 4, runId: "run-1", path: "/etc/passwd" });
    emit(frame, { type: "evimed.runtime-ui.open-artifact", seq: 5, runId: "run 1", path: "deliverables/a.md" });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a");
    emit(frame, { type: "evimed.runtime-ui.open-artifact", seq: 6, runId: "run-1", path: "deliverables/evidence/clinical-evidence-report.md", anchor: "CLM-002" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/runs/run-1/files/deliverables/evidence/clinical-evidence-report.md"));
    expect(screen.getByText("run file reader")).toBeInTheDocument();
  });

  // 2026-10-07 plan §2.3: the frame's file card names a run's file; the shell has it copied into this project's knowledge base and says what happened.
  it("has the control plane copy the file the frame names, and says so — and copies nothing the frame could spell as an escape", async () => {
    mocks.saveToKnowledgeBase.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
    mocks.saveToKnowledgeBase.mockResolvedValue({ path: "knowledge-base/chat/report-1a2b3c4d.md", duplicate: false, sourceId: "src_a" });
    const { frame } = await openTask();
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 3, runId: "run-1", path: "../../etc/passwd" });
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 4, runId: "run-1", path: "/etc/passwd" });
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 5, runId: "run 1", path: "deliverables/a.md" });
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 6, runId: "run-1", path: "a\\b.md" });
    expect(mocks.saveToKnowledgeBase).not.toHaveBeenCalled();
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 7, runId: "run-1", path: "deliverables/evidence/clinical-evidence-report.md", destination: "somewhere" });
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith("已存入知识库，正在读取"));
    expect(mocks.saveToKnowledgeBase).toHaveBeenCalledTimes(1);
    // Only the path reaches the control plane: the frame's own idea of a destination is never read.
    expect(mocks.saveToKnowledgeBase).toHaveBeenCalledWith("deliverables/evidence/clinical-evidence-report.md");
    // The same file again is not a second document, and a refusal says why.
    mocks.saveToKnowledgeBase.mockResolvedValueOnce({ path: "knowledge-base/chat/report-1a2b3c4d.md", duplicate: true, sourceId: "src_a" });
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 8, runId: "run-1", path: "deliverables/evidence/clinical-evidence-report.md" });
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith("这份文件已经在知识库里"));
    mocks.saveToKnowledgeBase.mockRejectedValueOnce(new WebApiError("x", { status: 415, code: "source_format_unsupported" }));
    emit(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 9, runId: "run-1", path: "deliverables/data.sav" });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("没能存入知识库：")));
  });
});

describe("opening a task", () => {
  it("respects Retry-After when polling is limited and stops polling a running runtime", async () => {
    vi.useFakeTimers();
    mocks.status
      .mockRejectedValueOnce(new WebApiError("Wait", { status: 429, code: "command_rate_limited", retryAfterSeconds: 12 }))
      .mockResolvedValueOnce({ running: false, provider: "docker", startStage: "kernel" })
      .mockResolvedValue({ running: true, provider: "docker", startStage: null });
    mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(11_999); });
    expect(mocks.status).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.status).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(mocks.status).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(mocks.status).toHaveBeenCalledTimes(3);
  });
  // 2026-09-23 UI plan §2.2 #3: the step list (准备环境 · 启动内核 · 载入界面 ·
  // 打开对话) and its five-second sentences described the machinery, named the
  // kernel, and made every project switch read as a restart.
  it("opens quietly: the conversation's title and one line, whatever the runtime is doing, then simply the conversation", async () => {
    vi.useFakeTimers();
    rememberConversationTitles([{ sessionId: "session-a", title: "ASPREE试验主要结论" } as WebAgentRun]);
    let resolveFrame!: (value: typeof binding) => void;
    mocks.create.mockImplementation(() => new Promise(resolve => { resolveFrame = resolve; }));
    // A cold runtime: the control plane reports the environment, then the kernel.
    let reported: Record<string, unknown> = { running: false, provider: "docker", startStage: "environment", startError: null };
    mocks.status.mockImplementation(async () => reported);
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const cover = () => screen.getByRole("status");
    const machinery = /准备环境|同步文件|启动内核|载入界面|打开对话|内核|研究环境/;
    expect(cover()).toHaveTextContent("ASPREE试验主要结论");
    expect(cover()).toHaveTextContent("正在打开");
    expect(cover()).not.toHaveTextContent(machinery);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    reported = { running: false, provider: "agentbay", startStage: "sync", startError: null };
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    // Still the same two lines: nothing is added after a while, or per moment.
    expect(cover().querySelectorAll("p")).toHaveLength(2);
    expect(cover()).not.toHaveTextContent(machinery);
    await act(async () => { resolveFrame(binding); await vi.advanceTimersByTimeAsync(0); });
    const frame = view.container.querySelector("iframe")!;
    emit(frame, { type: "evimed.runtime-ui.booted" });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(cover()).toHaveTextContent("正在打开");
    const navigateCommand = post.mock.calls.find(([data]) => data.type === "evimed.runtime-ui.navigate")![0];
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: navigateCommand.requestId, ok: true, sessionId: "session-a" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole("status")).toBeNull();
    view.unmount();
  });

  it("opens a conversation it has no name for with the one line alone", async () => {
    mocks.create.mockImplementation(() => new Promise(() => {}));
    mount(null, "/app/chat/session-unlisted");
    const cover = await screen.findByRole("status");
    expect(cover).toHaveTextContent(/^正在打开$/);
  });

  it("says a slot cap is a slot cap, with the action that frees one, never as a slow start", async () => {
    mocks.create.mockImplementation(() => new Promise(() => {}));
    mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: null, startError: null });
    mocks.start.mockRejectedValue(new WebApiError("Too many running runtimes for this user; limit is 2.", { status: 429, code: "runtime_limit_exceeded" }));
    mount(null, "/app/chat/session-a");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("你同时进行的任务已达上限，先结束一个再试。");
    expect(alert).not.toHaveTextContent(/冷启动|90 秒/);
    // A concurrency ceiling: no quota page lifts it, so none is offered, and
    // the run ledger it used to point at is gone. Freeing a slot is done in
    // the conversation that holds it, which the sentence says.
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /额度|用量/ })).toBeNull();
  });

  it("does not fail a retry on a refusal an earlier attempt left on the status", async () => {
    // The status still reports the earlier refusal; this attempt's own start
    // is what answers, and it succeeded.
    mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: null,
      startError: { code: "runtime_limit_exceeded", status: 429, at: new Date().toISOString() } });
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["loading", "acknowledgement"] as const)("keeps an opening document during background %s and accepts its eventual acknowledgement", async stage => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    const { container } = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    if (stage === "acknowledgement") emit(frame, { type: "evimed.runtime-ui.ready" });
    visibility.mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(95_000); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelector("iframe")).toBe(frame);
    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(0); });
    if (stage === "loading") emit(frame, { type: "evimed.runtime-ui.ready" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const commands = navigations(post);
    expect(commands).toHaveLength(1);
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: commands[0].requestId, ok: true, sessionId: "session-a" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("still expires a genuinely stalled download after its remaining foreground time and offers a fresh opening", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { container } = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
    visibility.mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(mocks.release).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(10_000); });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(9_999); });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("alert")).toHaveTextContent("打开超时，请重试");
    await act(async () => { screen.getByRole("button", { name: "重试" }).click(); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelector("iframe")).not.toBeNull();
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it("keeps a cached conversation's unfinished frame while the reader visits another page", async () => {
    vi.useFakeTimers();
    const { container } = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const frame = container.querySelector("iframe")!;
    await act(async () => { screen.getByText("Knowledge").click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(95_000); });
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.release).not.toHaveBeenCalled();
    await act(async () => { screen.getByText("Back").click(); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelector("iframe")).toBe(frame);
  });

  it("waits out a slow start that keeps moving, and gives up only on a moment that stalls", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let resolveFrame!: (value: typeof binding) => void;
    mocks.create.mockImplementation(() => new Promise(resolve => { resolveFrame = resolve; }));
    let reported: Record<string, unknown> = { running: false, provider: "docker", startStage: "environment", startError: null };
    mocks.status.mockImplementation(async () => reported);
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    // A cold runtime past the old single 30 s deadline is still a start.
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(screen.queryByRole("alert")).toBeNull();
    // A new moment restarts the count. (Each advance is its own act scope: a
    // state update inside one lands only when the scope exits.)
    reported = { running: false, provider: "docker", startStage: "kernel", startError: null };
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    await act(async () => { await vi.advanceTimersByTimeAsync(80_000); });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { resolveFrame(binding); await vi.advanceTimersByTimeAsync(0); });
    const frame = view.container.querySelector("iframe")!;
    // The download: the bridge booting is progress and restarts the count.
    emit(frame, { type: "evimed.runtime-ui.booted" });
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    emit(frame, { type: "evimed.runtime-ui.booted", seq: 2 });
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    expect(screen.queryByRole("alert")).toBeNull();
    // Nothing more for a whole minute: that moment has stalled.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("打开超时，请重试");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    // The reader gets one sentence; which moment stalled goes to the console.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"interface"'), { projectId: "default" });
    view.unmount();
  });

  it("gives up on a runtime that does not start within its own allowance, in one sentence", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.create.mockImplementation(() => new Promise(() => {}));
    mocks.start.mockImplementation(() => new Promise(() => {}));
    mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: "kernel", startError: null });
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(89_000); });
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("打开超时，请重试");
    expect(screen.getByRole("alert")).not.toHaveTextContent(/内核|90 秒/);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"kernel"'), { projectId: "default" });
    view.unmount();
  });

  it("resumes the conversation the account last had open, without walking the ledger", async () => {
    mocks.me.mockResolvedValue({ lastSessionId: "session-last" });
    mocks.listRuns.mockResolvedValue([{ sessionId: "session-from-ledger" }]);
    mocks.warm.mockReset();
    mount();
    // The runtime starts while the lookup decides which task to open: the
    // frame, mounted and told to open nothing yet, starts it itself — as the
    // opening, which is the start that may make room — so no warm-up races it.
    expect(mocks.start).toHaveBeenCalledWith({ projectId: "default", opening: true });
    expect(mocks.warm).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-last"));
    expect(mocks.listRuns).not.toHaveBeenCalled();
  });

  it("discards a late resume answer after the current project changes", async () => {
    const { useProjectStore } = await import("@/lib/projects");
    let oldAnswer!: (value: object) => void;
    mocks.me.mockImplementation((options?: { projectId?: string }) => options?.projectId === "default"
      ? new Promise(resolve => { oldAnswer = resolve; }) : Promise.resolve({ lastSessionId: "session-project-b" }));
    const view = mount();
    await act(async () => { useProjectStore.setState({ currentId: "project-b" }); testNavigate(testPath, { replace: true, state: { conversationProjectId: "project-b" } }); });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-project-b"));
    await act(async () => { oldAnswer({ lastSessionId: "session-old-project" }); });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-project-b");
    expect(mocks.me).toHaveBeenCalledWith({ projectId: "project-b" });
    view.unmount();
    useProjectStore.setState({ currentId: "default" });
  });

  it("does not warm the previous project while a direct chat link verifies the destination project", async () => {
    mocks.projectId = "project-a";
    useProjectStore.setState({ currentId: "project-a" });
    mocks.warm.mockClear();
    let verify!: (value: object) => void;
    mocks.me.mockImplementation((options?: { projectId?: string }) => options?.projectId === "project-b"
      ? new Promise(resolve => { verify = resolve; }) : Promise.resolve({}));

    mount(null, "/app/chat/session-b?project=project-b");
    await waitFor(() => expect(mocks.me).toHaveBeenCalledWith({ projectId: "project-b" }));
    expect(mocks.warm).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();

    await act(async () => { verify({ project: { id: "project-b" } }); });
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ projectId: "project-b", opening: true }));
    expect(mocks.warm).not.toHaveBeenCalled();
  });

  it("starts the project's runtime from any page, so the conversation is warm when it is opened", async () => {
    // 2026-09-22: a cold start is six to eight seconds, and a researcher who
    // lands on 知识库 or 科研工具 first used to pay it on reaching the chat.
    mocks.warm.mockReset();
    mount(null, "/app/files");
    expect(screen.getByText("knowledge base")).toBeInTheDocument();
    expect(mocks.warm).toHaveBeenCalledTimes(1);
  });

  it("starts the official Home landing only as an explicit conversation opening", async () => {
    mocks.warm.mockClear();
    mount(null, "/app/home");
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ projectId: "default", opening: true }));
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.warm).not.toHaveBeenCalled();
  });

  it("prefetches a cold project's binding without requesting its document until the explicit start completes", async () => {
    let started!: () => void;
    mocks.start.mockImplementation(() => new Promise<void>(resolve => { started = resolve; }));
    mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: "kernel", startError: null });
    const { container } = mount(null, "/app/chat/session-a?project=default");
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("default"));
    expect(container.querySelector("iframe")).toBeNull();
    expect(mocks.start).toHaveBeenCalledWith({ projectId: "default", opening: true });
    await act(async () => { started(); });
    await waitFor(() => expect(container.querySelector("iframe")?.src).toBe(binding.frameUrl));
  });

  it("opens a warm document on this project's running status and keeps it when its start later completes", async () => {
    let started!: () => void;
    mocks.start.mockImplementation(() => new Promise<void>(resolve => { started = resolve; }));
    const { container } = mount(null, "/app/chat/session-a?project=default");
    await waitFor(() => expect(container.querySelector("iframe")?.src).toBe(binding.frameUrl));
    expect(mocks.status).toHaveBeenCalledWith("default");
    const frame = container.querySelector("iframe");
    await act(async () => { started(); });
    expect(container.querySelector("iframe")).toBe(frame);
  });

  it("ignores a late start and running status from the previous project after switching a cold frame", async () => {
    let startA!: () => void, statusA!: (value: object) => void, statusB!: (value: object) => void;
    mocks.start.mockImplementation(({ projectId }) => new Promise<void>(resolve => { if (projectId === "project-a") startA = resolve; }));
    mocks.status.mockImplementation((projectId: string) => new Promise(resolve => {
      if (projectId === "project-a") statusA = resolve;
      else if (projectId === "project-b") statusB = resolve;
    }));
    mocks.create.mockImplementation(async (projectId: string) => ({ ...binding, frameId: projectId, frameUrl: `https://host.example:8443/__evimed/f/${projectId}/` }));
    const route = (projectId: string) => <MemoryRouter><RuntimeUiFrame projectId={projectId} origin={mocks.profile.uiOrigin} sessionId="same-session-id" /></MemoryRouter>;
    const view = render(route("project-a"));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledWith("project-a"));
    view.rerender(route("project-b"));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledWith("project-b"));
    await act(async () => { startA(); statusA({ running: true }); });
    expect(view.container.querySelector("iframe")).toBeNull();
    await act(async () => { statusB({ running: true }); });
    await waitFor(() => expect(view.container.querySelector("iframe")?.src).toBe("https://host.example:8443/__evimed/f/project-b/"));
  });

  it("requires a fresh binding and start observation after the login changes for the same project id", async () => {
    let oldStart!: () => void, newStart!: () => void;
    mocks.start.mockImplementationOnce(() => new Promise<void>(resolve => { oldStart = resolve; }))
      .mockImplementationOnce(() => new Promise<void>(resolve => { newStart = resolve; }));
    mocks.status.mockResolvedValueOnce({ running: true }).mockResolvedValue({ running: false, startStage: "kernel" });
    const next = { ...binding, frameId: "after-login", frameUrl: "https://host.example:8443/__evimed/f/after-login/" };
    mocks.create.mockResolvedValueOnce(binding).mockResolvedValue(next);
    const view = render(<MemoryRouter><RuntimeUiFrame projectId="default" origin={mocks.profile.uiOrigin} sessionId="session-a" /></MemoryRouter>);
    await waitFor(() => expect(view.container.querySelector("iframe")?.src).toBe(binding.frameUrl));
    await act(async () => { window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT)); });
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    await act(async () => { oldStart(); });
    expect(view.container.querySelector("iframe")).toBeNull();
    await act(async () => { newStart(); });
    await waitFor(() => expect(view.container.querySelector("iframe")?.src).toBe(next.frameUrl));
  });

  it("walks the ledger when the account's answer has no usable last conversation", async () => {
    mocks.me.mockResolvedValue({ lastSessionId: "not a session id!" });
    mocks.listRuns.mockResolvedValue([{ sessionId: "session-from-ledger" }]);
    mount();
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-from-ledger"));
  });
});

it("a new valid navigation recovers automatically after an unknown-session error", async () => {
  const nextBinding = { ...binding, frameId: "frame-b", frameUrl: "https://host.example:8443/__evimed/f/frame-b/" };
  mocks.create.mockResolvedValueOnce(binding).mockResolvedValueOnce(nextBinding);
  const { container } = mount(null, "/app/chat/session-missing");
  await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
  const oldFrame = container.querySelector("iframe")!;
  const sent = vi.spyOn(oldFrame.contentWindow!, "postMessage");
  emit(oldFrame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(sent).toHaveBeenCalled());
  emit(oldFrame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: sent.mock.calls[0][0].requestId, ok: false });
  expect(await screen.findByRole("alert")).toHaveTextContent("这条对话暂时无法打开");
  await userEvent.click(screen.getByRole("button", { name: "Open B" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(container.querySelector("iframe")?.src).toBe(nextBinding.frameUrl));
  const nextFrame = container.querySelector("iframe")!;
  const nextSent = vi.spyOn(nextFrame.contentWindow!, "postMessage");
  emit(nextFrame, { type: "evimed.runtime-ui.ready", frameId: "frame-b" });
  await waitFor(() => expect(nextSent).toHaveBeenCalled());
  const command = nextSent.mock.calls[0][0];
  expect(command.intent).toMatchObject({ kind: "open", sessionId: "session-b" });
  emit(nextFrame, { type: "evimed.runtime-ui.ack", frameId: "frame-b", seq: 2, requestId: command.requestId, ok: true, sessionId: "session-b" });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

/**
 * WP1: the conversation surface is mounted once, by the shell, and leaving it
 * hides it. Production rebuilt it seven times in twenty-five minutes because
 * it sat inside the route, and every rebuild is a container document, a
 * websocket and a kernel handshake (2026-09-20 walk, fact 1).
 */
describe("the conversation surface outlives the route", () => {
  /** An open conversation, and everything the test needs to watch it. */
  async function openConversation(path = "/app/chat/session-a") {
    const view = mount(null, path);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalled());
    const command = post.mock.calls[0][0];
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: command.requestId, ok: true, sessionId: "session-a" });
    return { ...view, frame, post };
  }

  it("keeps the same document and binding across a visit to another page", async () => {
    const { container, frame } = await openConversation();
    await userEvent.click(screen.getByText("Knowledge"));
    await waitFor(() => expect(screen.getByText("knowledge base")).toBeInTheDocument());
    // Hidden, not unmounted: same node, no release, no second binding.
    expect(container.querySelector("iframe")).toBe(frame);
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "hidden");
    expect(mocks.release).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a"));
    expect(container.querySelector("iframe")).toBe(frame);
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "visible");
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  // `/app/chat` and `/app/chat/:id` were two route objects, so the redirect
  // the surface performs on arrival cost a remount of its own (review B §C 3).
  it("opens the resumed conversation on the same route, without a second binding", async () => {
    mocks.me.mockResolvedValue({ lastSessionId: "session-last" });
    const { container } = mount();
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-last"));
    expect(container.querySelector("iframe")).toBe(frame);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  // One frame per project, two at most — the same ceiling a person has on
  // running runtimes (`OPEN_SCIENCE_MAX_RUNNING_RUNTIMES_PER_USER`).
  it("keeps one surface per project, at most two, and releases the least recently used", async () => {
    const { useProjectStore } = await import("@/lib/projects");
    const bindings = ["frame-a", "frame-b", "frame-c"].map((frameId) => ({
      ...binding, frameId, frameUrl: `https://host.example:8443/__evimed/f/${frameId}/`,
    }));
    mocks.create.mockReset();
    for (const value of bindings) mocks.create.mockResolvedValueOnce(value);
    const { container } = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(container.querySelectorAll("iframe")).toHaveLength(1));
    const first = container.querySelector("iframe")!;

    await act(async () => { useProjectStore.setState({ currentId: "project-b" }); testNavigate(testPath, { replace: true, state: { conversationProjectId: "project-b" } }); });
    await waitFor(() => expect(container.querySelectorAll("iframe")).toHaveLength(2));
    // The first project's surface is still there, holding its binding.
    expect(container.querySelectorAll("iframe")[0]).toBe(first);
    expect(mocks.release).not.toHaveBeenCalled();

    await act(async () => { useProjectStore.setState({ currentId: "project-c" }); testNavigate(testPath, { replace: true, state: { conversationProjectId: "project-c" } }); });
    await waitFor(() => expect(mocks.release).toHaveBeenCalledWith("frame-a"));
    await waitFor(() => expect(container.querySelectorAll("iframe")).toHaveLength(2));
    expect(container.querySelector("iframe")).not.toBe(first);
    useProjectStore.setState({ currentId: "default" });
  });

  // 2026-09-23 UI plan §2.2: the third project's runtime used to be started
  // while the surface it displaced was still connected, so the control plane
  // refused it (429) and the retry came seven seconds later.
  describe("a project beyond the two kept", () => {
    afterEach(async () => {
      const { useProjectStore } = await import("@/lib/projects");
      useProjectStore.setState({ currentId: "default" });
    });

    /** Two projects' surfaces kept — the default project's, then project B's, which is on screen. */
    async function twoSurfaces() {
      const { useProjectStore } = await import("@/lib/projects");
      mocks.create.mockReset();
      mocks.create.mockImplementation(async (projectId: string) => ({
        ...binding, frameId: `frame-${projectId}`, frameUrl: `https://host.example:8443/__evimed/f/frame-${projectId}/`,
      }));
      const view = mount(null, "/app/chat/session-a");
      await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(1));
      // A switch, and the admission that follows it a promise later, inside act.
      const switchTo = async (projectId: string) => {
        await act(async () => {
          useProjectStore.setState({ currentId: projectId });
          testNavigate(testPath, { replace: true, state: { conversationProjectId: projectId } });
          await settle();
        });
      };
      await switchTo("project-b");
      await waitFor(() => expect(view.container.querySelectorAll("iframe")).toHaveLength(2));
      return { ...view, switchTo };
    }
    /** Lets promise chains and the timers they set run out (real timers only). */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    /** The cover the host draws while no surface of the current project exists yet. */
    const hostCover = (container: HTMLElement) => container.querySelector("[data-session-surface] > [data-frame-skeleton]");

    it("lets the least recently used surface go and waits for its release before the next project's runtime starts", async () => {
      const { container, switchTo } = await twoSurfaces();
      let confirm!: () => void;
      mocks.release.mockImplementation(() => new Promise<void>((resolve) => { confirm = resolve; }));
      await switchTo("project-c");
      await waitFor(() => expect(mocks.release).toHaveBeenCalledWith("frame-default"));
      // Released, not yet confirmed: nothing of project C has started, and the
      // conversation area says it is opening.
      expect(container.querySelectorAll("iframe")).toHaveLength(1);
      expect(mocks.create).not.toHaveBeenCalledWith("project-c");
      expect(mocks.start).not.toHaveBeenCalledWith(expect.objectContaining({ projectId: "project-c" }));
      expect(hostCover(container)).toHaveTextContent("正在打开");

      await act(async () => { confirm(); await settle(); });
      await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ projectId: "project-c", opening: true }));
      expect(mocks.create).toHaveBeenCalledWith("project-c");
      const startedC = mocks.start.mock.calls.findIndex(([options]) => options?.projectId === "project-c");
      expect(mocks.release.mock.invocationCallOrder[0]).toBeLessThan(mocks.start.mock.invocationCallOrder[startedC]);
      await waitFor(() => expect(container.querySelectorAll("iframe")).toHaveLength(2));
      expect(hostCover(container)).toBeNull();
    });

    it("does not wait on a release that never answers for longer than its bound", async () => {
      await twoSurfaces();
      mocks.release.mockImplementation(() => new Promise<void>(() => {}));
      // Fake from here, so the bound can be walked up to; `switchTo` waits on
      // a real timer and cannot be used past this line.
      vi.useFakeTimers();
      const { useProjectStore } = await import("@/lib/projects");
      await act(async () => { useProjectStore.setState({ currentId: "project-c" }); testNavigate(testPath, { replace: true, state: { conversationProjectId: "project-c" } }); await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.release).toHaveBeenCalledWith("frame-default");
      await act(async () => { await vi.advanceTimersByTimeAsync(4_900); });
      expect(mocks.create).not.toHaveBeenCalledWith("project-c");
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.create).toHaveBeenCalledWith("project-c");
      expect(mocks.start).toHaveBeenCalledWith({ projectId: "project-c", opening: true });

      // Waited on once: the next switch — back to a project it keeps, off the
      // conversation — is admitted at once rather than behind it again.
      await act(async () => { screen.getByText("Knowledge").click(); await vi.advanceTimersByTimeAsync(0); });
      mocks.warm.mockReset();
      await act(async () => { useProjectStore.setState({ currentId: "project-b" }); await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.warm).toHaveBeenCalledWith("project-b", { afterRelease: false });
    });

    it("switching project off the conversation also lets a surface go first, then warms the new project past an earlier refusal", async () => {
      const { container, switchTo } = await twoSurfaces();
      await userEvent.click(screen.getByText("Knowledge"));
      await waitFor(() => expect(screen.getByText("knowledge base")).toBeInTheDocument());
      mocks.warm.mockReset();
      await switchTo("project-c");
      await waitFor(() => expect(mocks.warm).toHaveBeenCalledWith("project-c", { afterRelease: true }));
      expect(mocks.release).toHaveBeenCalledWith("frame-default");
      expect(mocks.release.mock.invocationCallOrder[0]).toBeLessThan(mocks.warm.mock.invocationCallOrder[0]);
      // Off the conversation no frame is built for it; the one kept is B's.
      expect(container.querySelectorAll("iframe")).toHaveLength(1);
      expect(mocks.create).not.toHaveBeenCalledWith("project-c");
    });

    it("lets go of the surface shown longest ago, which is not always the first one mounted", async () => {
      const { container, switchTo } = await twoSurfaces();
      await switchTo("default");
      await waitFor(() => expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "visible"));
      await switchTo("project-c");
      await waitFor(() => expect(mocks.release).toHaveBeenCalledTimes(1));
      expect(mocks.release).toHaveBeenCalledWith("frame-project-b");
      await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("project-c"));
    });

    it("goes back to a project it still keeps at once: nothing let go, and no frame moved in the document (a moved iframe reloads)", async () => {
      const { container, switchTo } = await twoSurfaces();
      const kept = [...container.querySelectorAll("iframe")];
      await switchTo("default");
      await waitFor(() => expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "visible"));
      expect([...container.querySelectorAll("iframe")]).toEqual(kept);
      expect(mocks.release).not.toHaveBeenCalled();
      expect(hostCover(container)).toBeNull();
    });
  });

  // Switching conversation inside a live runtime is not a cold start, and
  // saying so was the whole of 「每次点会话都要冷启动」.
  it("shows no opening cover when only the conversation changes", async () => {
    const { container, frame, post } = await openConversation();
    expect(screen.queryByRole("status")).toBeNull();
    await userEvent.click(screen.getByText("Open B"));
    await waitFor(() => expect(post.mock.calls.filter(([data]) => data.type === "evimed.runtime-ui.navigate")).toHaveLength(2));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("正在打开")).toBeNull();
    expect(container.querySelector("iframe")).toBe(frame);
  });
});

describe("which research tool a conversation runs", () => {
  it("abandons an unresolved selection when opening a new conversation and preserves the draft", async () => {
    let finishFirst!: () => void;
    mocks.putSession.mockImplementationOnce((sessionId: string, choice: object) => new Promise(resolve => {
      finishFirst = () => resolve({ sessionId, ...choice });
    }));
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "adr-analysis", sessionId: "session-a" });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 5, destination: "new-task", draft: "保留草稿" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat"));
    const intent = JSON.parse(screen.getByTestId("state").textContent ?? "{}").runtimeUiIntent;
    await waitFor(() => expect(pendingRuntimeUiIntent("default", intent.sessionId)?.draft).toBe("保留草稿"));
    await act(async () => { finishFirst(); });
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}")).not.toHaveProperty("capabilityId");
    expect(pendingRuntimeUiIntent("default", intent.sessionId)?.draft).toBe("保留草稿");
    view.unmount();
  });

  it("restores the actual binding if a later choice fails after an earlier write", async () => {
    let finishFirst!: () => void;
    let stored = false;
    mocks.listSessions.mockImplementation(async () => stored ? [{ sessionId: "session-a", mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0" }] : []);
    mocks.putSession.mockImplementationOnce((sessionId: string, choice: object) => new Promise(resolve => {
      finishFirst = () => { stored = true; resolve({ sessionId, ...choice }); };
    }));
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "adr-analysis", sessionId: "session-a" });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 5, capabilityId: "not-a-tool", sessionId: "session-a" });
    await act(async () => { finishFirst(); });
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).filter(data => data.type === "evimed.runtime-ui.capability").at(-1)).toMatchObject({ capabilityId: "adr-analysis" }));
    // A tool the list was read and does not offer is not offered a retry: trying again cannot make it appear.
    expect(mocks.toastError).toHaveBeenCalledWith("这项科研工具现在不可用，已保留原来的选择。可以直接提问。");
    expect(mocks.toastError.mock.calls.at(-1)).toHaveLength(1);
    expect(mocks.putSession).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("serializes fast tool picks so the final binding follows the last choice", async () => {
    mocks.listAgents.mockResolvedValue([{ id: "adr-analysis", version: "1.0.0" }, { id: "research-topic-selection", version: "1.0.0" }]);
    let finishFirst!: () => void;
    let storedAgent: string | null = null;
    mocks.listSessions.mockImplementation(async () => storedAgent ? [{ sessionId: "session-a", mode: "specialist", agentId: storedAgent, agentVersion: "1.0.0" }] : []);
    mocks.putSession.mockImplementationOnce((sessionId: string, choice: { agentId: string }) => new Promise(resolve => {
      finishFirst = () => { storedAgent = choice.agentId; resolve({ sessionId, ...choice }); };
    }));
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "adr-analysis", sessionId: "session-a" });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledTimes(1));
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 5, capabilityId: "research-topic-selection", sessionId: "session-a", draft: "我的问题" });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.putSession).toHaveBeenCalledTimes(1);
    await act(async () => { finishFirst(); });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledTimes(2));
    expect(mocks.putSession.mock.calls[1][1]).toMatchObject({ mode: "specialist", agentId: "research-topic-selection" });
    expect(mocks.putSession.mock.calls[1][0]).not.toBe("session-a");
    await waitFor(() => expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}")).toMatchObject({ capabilityId: "research-topic-selection" }));
    await waitFor(() => expect(pendingRuntimeUiIntent("default", mocks.putSession.mock.calls[1][0])?.draft).toBe("我的问题"));
    view.unmount();
  });

  it("waits for the catalogue when a tool is chosen as the home opens", async () => {
    let resolveAgents!: (value: { id: string; version: string }[]) => void;
    mocks.listAgents.mockReturnValueOnce(new Promise(resolve => { resolveAgents = resolve; }));
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "research-topic-selection", sessionId: "session-a", draft: "我的问题" });
    expect(mocks.putSession).not.toHaveBeenCalled();
    await act(async () => { resolveAgents([{ id: "research-topic-selection", version: "1.0.0" }]); });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledWith("session-a", { mode: "specialist", agentId: "research-topic-selection", agentVersion: "1.0.0" }));
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data => data.type === "evimed.runtime-ui.capability" && data.capabilityId === "research-topic-selection")).toBe(true));
    view.unmount();
  });

  it("undoes the optimistic choice and allows retry when the catalogue fails", async () => {
    let rejectAgents!: (error: Error) => void;
    mocks.listAgents.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectAgents = reject; }));
    mocks.listAgents.mockResolvedValueOnce([{ id: "research-topic-selection", version: "1.0.0" }]);
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "research-topic-selection", sessionId: "session-a" });
    await act(async () => { rejectAgents(new Error("unavailable")); });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("科研工具暂时无法选择，已保留原来的选择，请重试。", expect.objectContaining({ action: expect.objectContaining({ label: "重试" }) })));
    expect(post.mock.calls.map(call => call[0]).filter(data => data.type === "evimed.runtime-ui.capability").at(-1)).toMatchObject({ capabilityId: null });
    expect(mocks.putSession).not.toHaveBeenCalled();
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 5, capabilityId: "research-topic-selection", sessionId: "session-a" });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledWith("session-a", { mode: "specialist", agentId: "research-topic-selection", agentVersion: "1.0.0" }));
    view.unmount();
  });

  it("2026-12-12: the failure toast's 重试 runs the same pick again on the conversation it was made in", async () => {
    let rejectAgents!: (error: Error) => void;
    mocks.listAgents.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectAgents = reject; }));
    mocks.listAgents.mockResolvedValue([{ id: "research-topic-selection", version: "1.0.0" }]);
    mocks.listSessions.mockResolvedValue([]);
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "research-topic-selection", sessionId: "session-a" });
    await act(async () => { rejectAgents(new Error("unavailable")); });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("科研工具暂时无法选择，已保留原来的选择，请重试。", expect.anything()));
    const retry = mocks.toastError.mock.calls.at(-1)![1].action.onClick as () => void;
    expect(mocks.putSession).not.toHaveBeenCalled();
    await act(async () => { retry(); });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledWith("session-a", { mode: "specialist", agentId: "research-topic-selection", agentVersion: "1.0.0" }));
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).filter(data => data.type === "evimed.runtime-ui.capability").at(-1))
      .toMatchObject({ capabilityId: "research-topic-selection", sessionId: "session-a" }));
    view.unmount();
  });

  it("tells the frame what the control plane holds, and binds what the frame picks", async () => {
    mocks.listSessions.mockResolvedValue([{ sessionId: "session-a", mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0" }]);
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    // The bound tool reaches the frame, which is what draws the chip.
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data =>
      data.type === "evimed.runtime-ui.capability" && data.capabilityId === "adr-analysis")).toBe(true));

    // The frame picking a different tool binds a fresh conversation, because a
    // binding cannot change once its session has run — and the typed question
    // travels with it.
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "adr-analysis", sessionId: "session-a", draft: "老年房颤该不该抗凝？" });
    await waitFor(() => expect(mocks.listSessions).toHaveBeenCalled());
    // A tool this deployment does not offer is refused rather than bound.
    mocks.putSession.mockClear();
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 5, capabilityId: "not-a-tool", sessionId: "session-a" });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.putSession).not.toHaveBeenCalled();
    view.unmount();
  });

  it("switches to a rebound session in place without showing the new-home cover or re-fetching sessions", async () => {
    mocks.listAgents.mockResolvedValue([{ id: "adr-analysis", version: "1.0.0" }, { id: "research-topic-selection", version: "1.0.0" }]);
    mocks.listSessions.mockResolvedValue([{ sessionId: "session-a", mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0" }]);
    const view = mount(null, "/app/chat/session-a?project=default");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const firstNav = navigations(post)[0];
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: firstNav.requestId, ok: true, sessionId: "session-a" });
    await waitFor(() => expect(post.mock.calls.map(c => c[0]).some(d => d.type === "evimed.runtime-ui.capability" && d.capabilityId === "adr-analysis")).toBe(true));

    // Switching workflows rebinds to a fresh session directly at `/app/chat/<id>?project=default`
    // without covering or hiding the live iframe, and delivers the known capability immediately on ack.
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "research-topic-selection", sessionId: "session-a", draft: "保留草稿" });
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    const reboundNav = navigations(post)[1];
    expect(reboundNav.intent.sessionId).not.toBe("session-a");
    expect(screen.getByTestId("path")).toHaveTextContent(`/app/chat/${reboundNav.intent.sessionId}`);
    expect(screen.queryByRole("textbox", { name: "输入你想做的事" })).toBeNull();
    expect(frame.className).not.toContain("invisible");

    mocks.listSessions.mockClear();
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 5, requestId: reboundNav.requestId, ok: true, sessionId: reboundNav.intent.sessionId });
    await waitFor(() => expect(post.mock.calls.map(c => c[0]).filter(d => d.type === "evimed.runtime-ui.capability").at(-1)).toMatchObject({
      capabilityId: "research-topic-selection",
      sessionId: reboundNav.intent.sessionId,
    }));
    expect(mocks.listSessions).not.toHaveBeenCalled();
    view.unmount();
  });
});

describe("UX-6c / UX-8 / UX-15 the host's side of the research-tool surface", () => {
  async function openBound() {
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    return { view, frame, post };
  }
  const capabilityPosts = (post: { mock: { calls: unknown[][] } }) => post.mock.calls.map(call => call[0] as Record<string, unknown>).filter(data => data.type === "evimed.runtime-ui.capability");

  it("UX-6c: a pick in a conversation whose binding is known is one write and reads no session", async () => {
    mocks.listAgents.mockResolvedValue([{ id: "adr-analysis", version: "1.0.0" }]);
    mocks.listSessions.mockResolvedValue([]);
    const { view, frame, post } = await openBound();
    await waitFor(() => expect(capabilityPosts(post).length).toBeGreaterThan(0));
    mocks.listSessions.mockClear();
    emit(frame, { type: "evimed.runtime-ui.bind-capability", seq: 4, capabilityId: "adr-analysis", sessionId: "session-a" });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledTimes(1));
    expect(mocks.listSessions).not.toHaveBeenCalled();
    await waitFor(() => expect(capabilityPosts(post).at(-1)).toMatchObject({ capabilityId: "adr-analysis", sessionId: "session-a" }));
    view.unmount();
  });

  it("UX-8: a binding that could not be read is told as unknown, never as none, and 重试 asks again", async () => {
    mocks.listSessions.mockRejectedValueOnce(new Error("down"));
    const { view, frame, post } = await openBound();
    await waitFor(() => expect(capabilityPosts(post).at(-1)).toMatchObject({ capabilityId: null, sessionId: "session-a", unknown: true }));
    mocks.listSessions.mockResolvedValue([{ sessionId: "session-a", mode: "specialist", agentId: "adr-analysis", agentVersion: "1.0.0" }]);
    emit(frame, { type: "evimed.runtime-ui.capability-reread", seq: 4, sessionId: "session-a" });
    await waitFor(() => expect(capabilityPosts(post).at(-1)).toMatchObject({ capabilityId: "adr-analysis", sessionId: "session-a" }));
    expect(capabilityPosts(post).at(-1)).not.toHaveProperty("unknown");
    view.unmount();
  });

  it("UX-15: a stop is told to the frame as stopped, and the lists read again", async () => {
    mocks.listRuns.mockResolvedValue([{ id: "run-1", sessionId: "session-a", status: "running", availableActions: [{ kind: "stop", scope: "run", targetId: "run-1" }] }]);
    mocks.cancel.mockResolvedValue({ id: "run-1" });
    const changed = vi.fn();
    window.addEventListener("evimed:runs-changed", changed);
    const { view, frame, post } = await openBound();
    emit(frame, { type: "evimed.runtime-ui.stop-run", seq: 4, runId: "run-1" });
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data => data.type === "evimed.runtime-ui.stop-run-result" && data.ok === true)).toBe(true));
    expect(mocks.cancel).toHaveBeenCalledWith("run-1");
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener("evimed:runs-changed", changed);
    view.unmount();
  });

  it("UX-15: a run that is already over, and a stop that failed, are each told to the frame in their own words", async () => {
    mocks.listRuns.mockResolvedValue([{ id: "run-1", sessionId: "session-a", status: "succeeded", availableActions: [] }]);
    const { view, frame, post } = await openBound();
    emit(frame, { type: "evimed.runtime-ui.stop-run", seq: 4, runId: "run-1" });
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data => data.type === "evimed.runtime-ui.stop-run-result" && data.ok === false && data.reason === "finished")).toBe(true));
    expect(mocks.cancel).not.toHaveBeenCalled();
    mocks.listRuns.mockResolvedValue([{ id: "run-1", sessionId: "session-a", status: "running", availableActions: [{ kind: "stop", scope: "run", targetId: "run-1" }] }]);
    mocks.cancel.mockRejectedValue(new Error("down"));
    emit(frame, { type: "evimed.runtime-ui.stop-run", seq: 5, runId: "run-1" });
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data => data.type === "evimed.runtime-ui.stop-run-result" && data.ok === false && data.reason === undefined)).toBe(true));
    expect(mocks.toastError).toHaveBeenCalled();
    view.unmount();
  });
});

describe("the cover of a new conversation", () => {
  const typed = () => screen.queryByRole("textbox", { name: "输入你想做的事" });
  const open = async (state: unknown, path = "/app/chat") => {
    const { container } = mount(state, path);
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    return container.querySelector("iframe")!;
  };
  const created = { runtimeUiIntent: { kind: "create", sessionId: "session-new", requestId: "request-cover", projectId: "default" } };

  it("queues an explicit cold-home send once and dispatches only after the native session opens", async () => {
    let bindFrame!: (value: typeof binding) => void;
    mocks.create.mockImplementation(() => new Promise(resolve => { bindFrame = resolve; }));
    let accepted!: (value: object) => void;
    mocks.dispatch.mockImplementation(() => new Promise(resolve => { accepted = resolve; }));
    const view = mount(created);
    const box = await screen.findByRole("textbox", { name: "输入你想做的事" });
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    fireEvent.change(box, { target: { value: "cold prompt" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(box).not.toHaveAttribute("readonly");
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(screen.getByText("对话就绪后将发送")).toBeVisible();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    await act(async () => { bindFrame(binding); });
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    expect(navigations(post)[0].intent).not.toHaveProperty("draft");
    const ack = { type: "evimed.runtime-ui.ack", requestId: "request-cover", ok: true, sessionId: "session-new" };
    emit(frame, { ...ack, seq: 2 });
    emit(frame, { ...ack, seq: 3 });
    await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledTimes(1));
    expect(mocks.dispatch).toHaveBeenCalledWith("session-new", "cold prompt", expect.any(String), undefined, "default");
    expect(mocks.putSession).toHaveBeenCalledWith("session-new", { mode: "open-domain" }, "default");
    expect(frame).toHaveAttribute("inert");
    await act(async () => { accepted({ status: "running" }); });
    await waitFor(() => expect(typed()).toBeNull());
    expect(frame).not.toHaveAttribute("inert");
  });

  it("clears an already handed draft and retries an unconfirmed send with the original dispatch id", async () => {
    mocks.dispatch.mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce({ status: "running" });
    const frame = await open(created);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.change(typed()!, { target: { value: "a draft" } });
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)[0].intent.draft).toBe("a draft"));
    fireEvent.change(typed()!, { target: { value: "updated question" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    const clearing = navigations(post)[1];
    expect(clearing.intent).toMatchObject({ kind: "open", sessionId: "session-new", draft: "" });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: clearing.requestId, ok: true, sessionId: "session-new" });
    const retry = await screen.findByRole("button", { name: "重试发送" });
    expect(typed()).toHaveValue("updated question");
    fireEvent.click(retry);
    await waitFor(() => expect(typed()).toBeNull());
    expect(mocks.dispatch.mock.calls).toHaveLength(2);
    expect(mocks.dispatch.mock.calls[1]).toEqual(mocks.dispatch.mock.calls[0]);
    expect(mocks.dispatch.mock.calls[0][1]).toBe("updated question");
  });

  it("keeps an explicit submit through a refused opening and waits for the replacement frame", async () => {
    mocks.dispatch.mockResolvedValue({ status: "running", dispatchStatus: "accepted" });
    const first = await open(created);
    const firstPost = vi.spyOn(first.contentWindow!, "postMessage");
    fireEvent.change(typed()!, { target: { value: "survive the opening failure" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    emit(first, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(firstPost)).toHaveLength(1));
    emit(first, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: false, error: "NAVIGATION_FAILED" });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(typed()).toHaveValue("survive the opening failure");
    expect(screen.getByText("问题已保留，尚未发送")).toBeVisible();
    mocks.create.mockResolvedValue({ ...binding, frameId: "frame-retry", frameUrl: "https://host.example:8443/__evimed/f/frame-retry/" });
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    const next = await screen.findByTitle("对话") as HTMLIFrameElement;
    expect(typed()).toHaveValue("survive the opening failure");
    const post = vi.spyOn(next.contentWindow!, "postMessage");
    emit(next, { type: "evimed.runtime-ui.ready", frameId: "frame-retry" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    emit(next, { type: "evimed.runtime-ui.ack", frameId: "frame-retry", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledTimes(1));
    expect(mocks.dispatch.mock.calls[0][1]).toBe("survive the opening failure");
    await waitFor(() => expect(typed()).toBeNull());
  });

  it("allows the queued question to be withdrawn and edited when the frame never becomes ready", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.create.mockImplementation(() => new Promise(() => {}));
    mocks.start.mockImplementation(() => new Promise(() => {}));
    mocks.status.mockResolvedValue({ running: false, provider: "docker", startStage: "kernel", startError: null });
    mount(created);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.change(typed()!, { target: { value: "still my question" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("打开超时");
    expect(typed()).toHaveValue("still my question");
    fireEvent.click(screen.getByRole("button", { name: "撤回待发送" }));
    expect(typed()).not.toHaveAttribute("readonly");
    fireEvent.change(typed()!, { target: { value: "an edited question" } });
    expect(typed()).toHaveValue("an edited question");
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("keeps the same dispatch id while acceptance is unknown and advances it only after confirmed rejection", async () => {
    mocks.dispatch.mockImplementationOnce(async (sessionId, _text, dispatchId) => ({ sessionId, dispatchId, status: "running", dispatchStatus: "unknown" }))
      .mockImplementationOnce(async (sessionId, _text, dispatchId) => ({ sessionId, dispatchId, status: "failed", dispatchStatus: "rejected" }))
      .mockResolvedValueOnce({ status: "running", dispatchStatus: "accepted" });
    const frame = await open(created);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.change(typed()!, { target: { value: "try this question" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await screen.findByText("正在确认发送结果。可重试查询同一请求。");
    fireEvent.click(screen.getByRole("button", { name: "重试发送" }));
    await screen.findByText("请求未被受理，可以重试发送。");
    expect(mocks.dispatch.mock.calls[1][2]).toBe(mocks.dispatch.mock.calls[0][2]);
    fireEvent.click(screen.getByRole("button", { name: "重试发送" }));
    await waitFor(() => expect(typed()).toBeNull());
    expect(mocks.dispatch.mock.calls[2][2]).not.toBe(mocks.dispatch.mock.calls[0][2]);
  });

  it("discards a queued home prompt if the user leaves before the session is bound", async () => {
    let finishBinding!: () => void;
    mocks.putSession.mockImplementation(() => new Promise<void>(resolve => { finishBinding = resolve; }));
    const frame = await open(created);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.change(typed()!, { target: { value: "stay in this session" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(mocks.putSession).toHaveBeenCalledTimes(1));
    await act(async () => { testNavigate("/app/files"); });
    await act(async () => { finishBinding(); });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("opens an ordinary project with the same home and hands its draft to that project", async () => {
    mocks.projectId = "project-a";
    useProjectStore.setState({ currentId: "project-a" });
    mocks.me.mockResolvedValue({ project: { id: "project-a" }, user: { name: "Alex" } });
    const intent = { runtimeUiIntent: { kind: "create", sessionId: "project-session", requestId: "project-cover", projectId: "project-a" } };
    const frame = await open(intent, "/app/chat?project=project-a");
    await screen.findByRole("heading", { name: "Alex，我能帮你做些什么？" });
    fireEvent.change(typed()!, { target: { value: "项目里的草稿" } });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready", projectId: "project-a" });
    await waitFor(() => expect(navigations(post)[0]).toMatchObject({ projectId: "project-a", intent: { kind: "create", sessionId: "project-session", draft: "项目里的草稿" } }));
    emit(frame, { type: "evimed.runtime-ui.ack", projectId: "project-a", seq: 2, requestId: "project-cover", ok: true, sessionId: "project-session" });
    await waitFor(() => expect(typed()).toBeNull());
  });

  it("keeps home navigation through the native handoff and removes it when the conversation starts", async () => {
    const visibility = vi.fn();
    const view = mount(created, "/app/chat", false, visibility);
    await waitFor(() => expect(visibility).toHaveBeenLastCalledWith(true));
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    emit(frame, { type: "evimed.runtime-ui.home-visibility", seq: 2, visible: true });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(typed()).toBeNull());
    expect(visibility).toHaveBeenLastCalledWith(true);
    emit(frame, { type: "evimed.runtime-ui.home-visibility", seq: 4, visible: false }, "https://other.example");
    expect(visibility).toHaveBeenLastCalledWith(true);
    emit(frame, { type: "evimed.runtime-ui.home-visibility", seq: 4, visible: false });
    expect(visibility).toHaveBeenLastCalledWith(false);
  });

  it("greets the account holder and hands an editable suggested task to the opening conversation", async () => {
    mocks.me.mockResolvedValue({ project: { id: "default" }, user: { name: "Alex" } });
    const frame = await open(created);
    await screen.findByRole("heading", { name: "Alex，我能帮你做些什么？" });
    expect(screen.getByRole("button", { name: "科研工具正在准备" })).toBeDisabled();
    const examples = screen.getByRole("list", { name: "任务建议" });
    expect(within(examples).getAllByRole("button")).toHaveLength(3);
    fireEvent.click(within(examples).getByRole("button", { name: "做预算表" }));
    expect(typed()).toHaveFocus();
    const draft = (typed() as HTMLTextAreaElement).value;
    expect(draft).toContain("12 个月的预算表");
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)[0]).toMatchObject({ intent: { kind: "create", draft } }));
  });

  it("takes text while the conversation opens, sends nothing, and hands it to the composer as a draft", async () => {
    const frame = await open(created);
    fireEvent.change(typed()!, { target: { value: "  总结这份数据" } });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toMatchObject({ type: "evimed.runtime-ui.navigate", intent: { kind: "create", draft: "  总结这份数据" } });
    // The box is not locked after the hand-over: nothing typed there is dropped without a word.
    expect(typed()).not.toHaveAttribute("readonly");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(typed()).toBeNull());
    expect(post).toHaveBeenCalledTimes(1);
  });

  const navigations = (post: { mock: { calls: unknown[][] } }) => post.mock.calls.map((call) => call[0] as any).filter((message) => message.type === "evimed.runtime-ui.navigate");

  it("hands the opened conversation text typed while the opening was acknowledged late, when nothing was typed at the hand-over", async () => {
    const frame = await open(created);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(navigations(post)[0].intent).not.toHaveProperty("draft");
    fireEvent.change(typed()!, { target: { value: "慢线路上打的字" } });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    const [, followUp] = navigations(post);
    expect(followUp).toMatchObject({ intent: { kind: "open", sessionId: "session-new", draft: "慢线路上打的字" } });
    expect(followUp.requestId).not.toBe("request-cover");
    // The text stays in the shell until the frame says it is in the composer.
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: followUp.requestId, ok: true, sessionId: "session-new" });
    await waitFor(() => expect(typed()).toBeNull());
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("hands the opened conversation the keystrokes that came after the hand-over, as the whole draft", async () => {
    const frame = await open(created);
    fireEvent.change(typed()!, { target: { value: "总结" } });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(navigations(post)[0]).toMatchObject({ requestId: "request-cover", intent: { kind: "create", draft: "总结" } });
    fireEvent.change(typed()!, { target: { value: "总结这份数据" } });
    expect(typed()).toHaveValue("总结这份数据");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    expect(navigations(post)[1]).toMatchObject({ intent: { kind: "open", sessionId: "session-new", draft: "总结这份数据" } });
  });

  it("hands the opened conversation an emptied box too, so text deleted after the hand-over does not come back", async () => {
    const frame = await open(created);
    fireEvent.change(typed()!, { target: { value: "写错了的" } });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    fireEvent.change(typed()!, { target: { value: "" } });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    expect(navigations(post)[1]).toMatchObject({ intent: { kind: "open", sessionId: "session-new", draft: "" } });
  });

  it("says so when the composer could not take the follow-up draft", async () => {
    mocks.toastError.mockReset();
    const frame = await open(created);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    fireEvent.change(typed()!, { target: { value: "晚到的字" } });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "request-cover", ok: true, sessionId: "session-new" });
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: navigations(post)[1].requestId, ok: false });
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("重新输入")));
  });

  it("hands over nothing when nothing was typed", async () => {
    const frame = await open(created);
    fireEvent.change(typed()!, { target: { value: "   " } });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0].intent).not.toHaveProperty("draft");
  });

  it("is not there for a conversation that already exists, or a brief that came with its own text", async () => {
    await open(null, "/app/chat/session-a");
    expect(typed()).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("正在打开");
  });

  it("is not there for a brief that came with its own text", async () => {
    await open({ runtimeUiIntent: { ...created.runtimeUiIntent, draft: "已有内容" } });
    expect(typed()).toBeNull();
  });

  it("shows the scheduled-tasks skeleton instead of the conversation home cover when opening panel=schedules", async () => {
    await open({ runtimeUiIntent: { ...created.runtimeUiIntent, panel: "schedules" } });
    expect(typed()).toBeNull();
    const cover = screen.getByRole("status");
    expect(cover).toHaveTextContent("定时任务");
    expect(cover).toHaveTextContent("正在打开");
  });

  it("never flashes the home page or home cover when opening 定时任务 from an already-navigated home session", async () => {
    const homeEvents: boolean[] = [];
    const preparedHome = prepareRuntimeUiIntent({ ...created.runtimeUiIntent, kind: "create" as const, owner: sessionOwner() });
    function GoAutopilot() {
      const go = useNavigate();
      return <button type="button" onClick={() => go("/app/autopilot")}>Open Autopilot</button>;
    }
    const view = render(
      <MemoryRouter initialEntries={[{ pathname: "/app/chat", state: { runtimeUiIntent: preparedHome } }]}>
        <GoAutopilot />
        <PathProbe />
        <SessionFrameHost onHomeChange={(visible) => { homeEvents.push(visible); }} />
        <Routes>
          <Route path="/app/chat/:sessionId?" element={<SessionRoute />} />
          <Route path="/app/autopilot" element={<ScheduledTasksPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    emit(frame, { type: "evimed.runtime-ui.home-visibility", seq: 2, visible: true });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: created.runtimeUiIntent.requestId, ok: true, sessionId: created.runtimeUiIntent.sessionId });
    await waitFor(() => expect(typed()).toBeNull());
    await waitFor(() => expect(frame).not.toHaveClass("invisible"));

    homeEvents.length = 0;
    let sawHomeTextbox = false;
    const observer = new MutationObserver(() => {
      if (view.container.querySelector('textarea[aria-label="输入你想做的事"]')) sawHomeTextbox = true;
    });
    observer.observe(view.container, { childList: true, subtree: true });

    await userEvent.click(screen.getByRole("button", { name: "Open Autopilot" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("定时任务"));
    expect(frame).toHaveClass("invisible");
    expect(homeEvents.every(visible => !visible)).toBe(true);

    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    const schedNav = navigations(post)[1];
    expect((schedNav.intent as { panel?: string }).panel).toBe("schedules");
    emit(frame, { type: "evimed.runtime-ui.home-visibility", seq: 4, visible: true });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 5, requestId: schedNav.requestId, ok: true, sessionId: schedNav.intent.sessionId });
    await waitFor(() => expect(frame).not.toHaveClass("invisible"));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(sawHomeTextbox).toBe(false);
    expect(homeEvents.every(visible => !visible)).toBe(true);
    observer.disconnect();
    view.unmount();
  });
});

describe("循证 GEO in the conversation", () => {
  const project = {
    id: "geo_1", projectId: "default", name: "玛仕度肽注射液", product: { brandName: "信尔美", genericName: "玛仕度肽注射液" },
    coverageDays: 90, engines: ["doubao", "qianwen", "deepseek", "yuanbao", "kimi"], status: "active", steps: {},
    headline: { gvi: { value: null, numerator: null, denominator: null, ciLow: null, ciHigh: null, status: "not_measurable", dataType: "measured", target: null, trend: [] },
      mention: { value: null, numerator: null, denominator: null, ciLow: null, ciHigh: null, status: "not_measurable", dataType: "measured" } },
    alert: { wrongOurs: 0, severe: 0, safety: 0 }, updatedAt: "2026-09-25T00:00:00Z",
  };

  async function openGeoConversation(capability = "geo-insight") {
    geo.listGeoProjects.mockReset(); geo.listGeoProjects.mockResolvedValue([project]);
    geo.patchGeoProject.mockReset(); geo.patchGeoProject.mockResolvedValue({});
    mocks.listSessions.mockResolvedValue([{ sessionId: "session-a", mode: "specialist", agentId: capability, agentVersion: "1.0.0" }]);
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    const geoPosts = () => post.mock.calls.map(call => call[0]).filter(data => data.type === "evimed.runtime-ui.geo");
    return { view, frame, post, geoPosts };
  }

  it("adopts an ordinary-chat GEO binding into its project workflow without remounting the native frame", async () => {
    geo.getGeoProject.mockResolvedValue({ id: "geo_1", projectId: "default", sessionId: "session-a" });
    const { view, frame } = await openGeoConversation();
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo_1/chat/session-a"));
    expect(geo.getGeoProject).toHaveBeenCalledWith("geo_1");
    expect(view.container.querySelector("iframe")).toBe(frame);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("tells the chip the project's coverage window, engines and single-step starters", async () => {
    const { view, geoPosts } = await openGeoConversation("geo-strategy");
    await waitFor(() => expect(geoPosts()).toHaveLength(1));
    const [options] = geoPosts();
    expect(options).toMatchObject({ sessionId: "session-a", controls: true, coverageDays: 90, coverageOptions: [30, 60, 90, 180],
      engines: ["doubao", "qianwen", "deepseek", "yuanbao", "kimi"] });
    expect(options.offered.map((engine: { name: string }) => engine.name)).toEqual(["豆包", "千问", "DeepSeek", "元宝", "Kimi"]);
    expect(options.starters.map((starter: { label: string }) => starter.label))
      .toEqual(["诊断 AI 回答", "修改已有稿件", "制定策略与方案"]);
    expect(options.starters[0].draft).toContain("产品是信尔美。");
    view.unmount();
  });

  it("writes a changed option to the project and tells the chip what the project now holds", async () => {
    const { view, frame, geoPosts } = await openGeoConversation();
    await waitFor(() => expect(geoPosts()).toHaveLength(1));
    emit(frame, { type: "evimed.runtime-ui.geo-options", seq: 4, sessionId: "session-a", coverageDays: 180 });
    await waitFor(() => expect(geo.patchGeoProject).toHaveBeenCalledWith("geo_1", { coverageDays: 180 }));
    await waitFor(() => expect(geoPosts().at(-1)).toMatchObject({ coverageDays: 180 }));
    emit(frame, { type: "evimed.runtime-ui.geo-options", seq: 5, sessionId: "session-a", engines: ["kimi", "doubao", "not-an-engine"] });
    await waitFor(() => expect(geo.patchGeoProject).toHaveBeenLastCalledWith("geo_1", { engines: ["kimi", "doubao"] }));
    // A refused write puts the project's value back in the chip.
    geo.patchGeoProject.mockRejectedValueOnce(new WebApiError("no", { status: 503, code: "geo_unavailable" }));
    emit(frame, { type: "evimed.runtime-ui.geo-options", seq: 6, sessionId: "session-a", coverageDays: 30 });
    await waitFor(() => expect(geoPosts().at(-1)).toMatchObject({ coverageDays: 180 }));
    // Another conversation's change is not this project's to write.
    geo.patchGeoProject.mockClear();
    emit(frame, { type: "evimed.runtime-ui.geo-options", seq: 7, sessionId: "session-z", coverageDays: 60 });
    await act(async () => { await Promise.resolve(); });
    expect(geo.patchGeoProject).not.toHaveBeenCalled();
    view.unmount();
  });

  it("sends a conversation that is not a GEO one no GEO options", async () => {
    const { view, post, geoPosts } = await openGeoConversation("adr-analysis");
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data => data.type === "evimed.runtime-ui.capability")).toBe(true));
    expect(geoPosts()).toHaveLength(0);
    expect(geo.listGeoProjects).not.toHaveBeenCalled();
    view.unmount();
  });

  it("opens this project's GEO tab when the frame asks for one", async () => {
    const { view, frame } = await openGeoConversation();
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 4, destination: "geo", tab: "diagnosis" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo_1/diagnosis"));
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 5, destination: "geo", tab: "../../account" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/geo\/geo_1$/));
    view.unmount();
  });

  it("opens 虚拟临床研究 when the frame asks for it, instead of dropping the destination", async () => {
    const { view, frame } = await openGeoConversation();
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 4, destination: "virtual-research" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/virtual-research$/));
    view.unmount();
  });
});

describe("a scheduled task's card in the conversation", () => {
  // The kernel's `schedule_create` and `schedule_edit` draw a card whose 「打开」 asks the shell for the `autopilot` destination.
  async function openConversationWithCard() {
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalled());
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: post.mock.calls[0][0].requestId, ok: true, sessionId: "session-a" });
    return { view, frame };
  }

  it("opens the scheduled-tasks page", async () => {
    const { view, frame } = await openConversationWithCard();
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 4, destination: "autopilot" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/autopilot$/));
    view.unmount();
  });

  it("opens the materials of the project on screen when the frame's rail asks for the knowledge base, not the account's whole list", async () => {
    const { view, frame } = await openConversationWithCard();
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 4, destination: "knowledge" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/files$/));
    expect(screen.getByTestId("search")).toHaveTextContent(/^\?scope=default$/);
    view.unmount();
  });

  it("leaves the destination `runs` alone: the ledger page it named is gone, and nothing sends it", async () => {
    const { view, frame } = await openConversationWithCard();
    emit(frame, { type: "evimed.runtime-ui.shell-navigate", seq: 4, destination: "runs" });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a");
    view.unmount();
  });
});

describe("虚拟临床研究 in the conversation", () => {
  const requested = (...steps: string[]) => Object.fromEntries(
    ["definition", "evidence", "population", "patients", "comparator", "trial", "matching"].map(step => [step, { status: "none", requested: steps.includes(step) }]));
  const lead = ["read", "write", "run", "export", "manage_members", "manage_study", "manage_data", "review_any", "contact_patients", "read_patient_level"];
  const study = (over: Record<string, unknown> = {}) => ({
    id: "std_1", projectId: "default", name: "EV-201", intendedUse: "exploratory", abilities: lead,
    steps: requested("definition", "evidence", "population", "patients", "comparator", "trial", "matching"), ...over,
  });

  /** `held`: what the project's study reads as; `null` for a project that is no study (the module answers 404). */
  async function openVcrConversation(capability = "vcr-protocol", held: Record<string, unknown> | null = study()) {
    vcr.getVcrHome.mockReset(); vcr.getVcrHome.mockResolvedValue({ studies: [] });
    vcr.getVcrStudyOfProject.mockReset();
    if (held) vcr.getVcrStudyOfProject.mockResolvedValue(held);
    else vcr.getVcrStudyOfProject.mockRejectedValue(new WebApiError("no", { status: 404, code: "vcr_study_not_found" }));
    vcr.patchVcrStudy.mockReset(); vcr.patchVcrStudy.mockResolvedValue({});
    mocks.listSessions.mockResolvedValue([{ sessionId: "session-a", mode: "specialist", agentId: capability, agentVersion: "1.0.0" }]);
    const view = mount(null, "/app/chat/session-a");
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.booted" });
    emit(frame, { type: "evimed.runtime-ui.ready", seq: 2 });
    const command = post.mock.calls.map(call => call[0]).find(data => data.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: command.requestId, ok: true, sessionId: "session-a" });
    const vcrPosts = () => post.mock.calls.map(call => call[0]).filter(data => data.type === "evimed.runtime-ui.vcr");
    return { view, frame, post, vcrPosts };
  }

  it("tells the chip where the study starts, what it is for, and the four task intents of a new study", async () => {
    const { view, vcrPosts } = await openVcrConversation("vcr-analysis");
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    const [options] = vcrPosts();
    expect(options).toMatchObject({ sessionId: "session-a", controls: true, canSetUse: true, start: "auto", intendedUse: "exploratory" });
    expect(options.startOptions).toEqual([]);
    expect(options.useOptions.map((choice: { label: string }) => choice.label)).toEqual(["探索", "研究设计支持", "指定研究分析", "申报准备"]);
    expect(options.starters.map((starter: { label: string }) => starter.label))
      .toEqual(["匹配", "人群与患者", "对照研究", "试验"]);
    view.unmount();
  });

  it("reads a study that was created from one action card as starting there", async () => {
    const { view, vcrPosts } = await openVcrConversation("vcr-protocol", study({ steps: requested("comparator") }));
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    expect(vcrPosts()[0]).toMatchObject({ start: "comparator" });
    view.unmount();
  });

  it("writes a changed option to the study and tells the chip what the study then holds", async () => {
    const { view, frame, vcrPosts } = await openVcrConversation();
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    vcr.getVcrStudyOfProject.mockResolvedValue(study({ steps: requested("trial") }));
    emit(frame, { type: "evimed.runtime-ui.vcr-options", seq: 4, sessionId: "session-a", start: "trial" });
    await waitFor(() => expect(vcr.patchVcrStudy).toHaveBeenCalledWith("std_1", { action: "trial" }));
    await waitFor(() => expect(vcrPosts().at(-1)).toMatchObject({ start: "trial" }));

    vcr.getVcrStudyOfProject.mockResolvedValue(study({ steps: requested("trial"), intendedUse: "design_support" }));
    emit(frame, { type: "evimed.runtime-ui.vcr-options", seq: 5, sessionId: "session-a", intendedUse: "design_support" });
    await waitFor(() => expect(vcr.patchVcrStudy).toHaveBeenLastCalledWith("std_1", { intendedUse: "design_support" }));
    await waitFor(() => expect(vcrPosts().at(-1)).toMatchObject({ intendedUse: "design_support", start: "trial" }));

    // A value that is not one of the choices is never sent.
    vcr.patchVcrStudy.mockClear();
    emit(frame, { type: "evimed.runtime-ui.vcr-options", seq: 6, sessionId: "session-a", start: "everything", intendedUse: "approved" });
    await act(async () => { await Promise.resolve(); });
    expect(vcr.patchVcrStudy).not.toHaveBeenCalled();
    view.unmount();
  });

  it("puts the study's own value back in the chip when the write is refused", async () => {
    const { view, frame, vcrPosts } = await openVcrConversation();
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    vcr.patchVcrStudy.mockRejectedValueOnce(new WebApiError("no", { status: 403, code: "vcr_forbidden" }));
    emit(frame, { type: "evimed.runtime-ui.vcr-options", seq: 4, sessionId: "session-a", intendedUse: "submission_preparation" });
    await waitFor(() => expect(vcrPosts().at(-1)).toMatchObject({ intendedUse: "exploratory" }));
    // Another conversation's change is not this study's to write.
    vcr.patchVcrStudy.mockClear();
    emit(frame, { type: "evimed.runtime-ui.vcr-options", seq: 5, sessionId: "session-z", start: "cohort" });
    await act(async () => { await Promise.resolve(); });
    expect(vcr.patchVcrStudy).not.toHaveBeenCalled();
    view.unmount();
  });

  it("offers a reader only the controls their roles allow, and writes nothing else", async () => {
    const { view, frame, vcrPosts } = await openVcrConversation("vcr-protocol", study({ abilities: ["read", "write"] }));
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    expect(vcrPosts()[0]).toMatchObject({ controls: true, canSetUse: false });
    expect(vcrPosts()[0].startOptions).toHaveLength(0);
    emit(frame, { type: "evimed.runtime-ui.vcr-options", seq: 4, sessionId: "session-a", intendedUse: "design_support" });
    await act(async () => { await Promise.resolve(); });
    expect(vcr.patchVcrStudy).not.toHaveBeenCalled();
    view.unmount();

    const viewer = await openVcrConversation("vcr-protocol", study({ abilities: ["read"] }));
    await waitFor(() => expect(viewer.vcrPosts()).toHaveLength(1));
    expect(viewer.vcrPosts()[0]).toMatchObject({ controls: true, canSetUse: false, startOptions: [] });
    viewer.view.unmount();
  });

  it("gives a project that is not a study the starters alone, with nothing to write options to", async () => {
    const { view, vcrPosts } = await openVcrConversation("vcr-protocol", null);
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    expect(vcrPosts()[0]).toMatchObject({ controls: false, startOptions: [] });
    expect(vcrPosts()[0].starters).toHaveLength(4);
    expect(vcr.patchVcrStudy).not.toHaveBeenCalled();
    view.unmount();
  });

  it("finds the study that 「新建研究」 has just made — a draft the home list leaves out — by its project, so the four starters and the chip's permitted options are there", async () => {
    // The study a conversation belongs to is read by the project; the list (which has no draft in it) is never asked.
    const { view, vcrPosts } = await openVcrConversation("vcr-protocol", study({ status: "draft", name: "未命名研究" }));
    await waitFor(() => expect(vcrPosts()).toHaveLength(1));
    expect(vcr.getVcrStudyOfProject).toHaveBeenCalledWith("default");
    expect(vcr.getVcrHome).not.toHaveBeenCalled();
    expect(vcrPosts()[0]).toMatchObject({ sessionId: "session-a", controls: true, canSetUse: true, start: "auto", intendedUse: "exploratory" });
    expect(vcrPosts()[0].starters.map((starter: { label: string }) => starter.label))
      .toEqual(["匹配", "人群与患者", "对照研究", "试验"]);
    view.unmount();
  });

  it("sends a conversation that is not a 虚拟临床研究 one no options, and asks the module nothing", async () => {
    const { view, post, vcrPosts } = await openVcrConversation("adr-analysis");
    await waitFor(() => expect(post.mock.calls.map(call => call[0]).some(data => data.type === "evimed.runtime-ui.capability")).toBe(true));
    expect(vcrPosts()).toHaveLength(0);
    expect(vcr.getVcrStudyOfProject).not.toHaveBeenCalled();
    view.unmount();
  });
});

// 2026-10-08 (定时任务): the task's page is the other place the resident frame is shown. The page draws an empty pane and asks for the
// frame over it; the shell's host places the same iframe there. These are the properties that make that safe: the document is never
// reloaded, the address is never rewritten under the page, and going back to a chat does not leave the researcher in an execution.
describe("the frame over a task's pane", () => {
  async function openedChat() {
    const view = mount(null, "/app/chat/session-a");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalled());
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: navigations(post)[0].requestId, ok: true, sessionId: "session-a" });
    return { ...view, frame, post };
  }
  beforeEach(() => { taskPane.sessionId = "session-exec"; taskPane.rect = { left: 300, top: 60, width: 700, height: 500 }; });

  it("places the one resident frame over the pane, and opens the execution's conversation without writing it into the address", async () => {
    const { container, frame, post } = await openedChat();
    await userEvent.click(screen.getByText("Task"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/active-research"));
    // The same document, in the same place in the tree, at the pane's rectangle; the host takes no room and no clicks of its own.
    expect(container.querySelector("iframe")).toBe(frame);
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "task");
    await waitFor(() => expect(container.querySelector("[data-task-frame]")).not.toBeNull());
    const box = container.querySelector<HTMLElement>("[data-task-frame]")!;
    expect(box.contains(frame)).toBe(true);
    await waitFor(() => expect(box).toHaveStyle({ left: "300px", top: "60px", width: "700px", height: "500px" }));
    expect(box).not.toHaveClass("hidden");
    expect(container.querySelector("[data-session-surface]")).toHaveClass("pointer-events-none", "overflow-hidden", "supports-[overflow:clip]:overflow-clip");
    expect(mocks.create).toHaveBeenCalledTimes(1); expect(mocks.release).not.toHaveBeenCalled();
    // The frame is asked for that execution's conversation, and the acknowledgement leaves the task's address where it is.
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    const request = navigations(post)[1];
    expect(request.intent).toEqual({ kind: "open", sessionId: "session-exec" });
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: request.requestId, ok: true, sessionId: "session-exec" });
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/active-research");
    expect(screen.getByTestId("state")).toHaveTextContent("null");
  });

  it("passes a created pane session acknowledgement to its owner without changing the page address", async () => {
    const acknowledged = vi.fn(); taskPane.onSessionAcknowledged = acknowledged;
    try {
      const intent = { kind: "create", projectId: "default", requestId: "research-create", sessionId: "session-exec", draft: "/loopx " };
      const { container } = mount({ runtimeUiIntent: intent }, "/app/active-research");
      await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      const frame = container.querySelector("iframe")!; const post = vi.spyOn(frame.contentWindow!, "postMessage");
      emit(frame, { type: "evimed.runtime-ui.ready" });
      await waitFor(() => expect(navigations(post)).toHaveLength(1));
      const request = navigations(post)[0]; expect(request.intent.kind).toBe("create");
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "stale-request", ok: true, sessionId: "wrong" });
      expect(acknowledged).not.toHaveBeenCalled();
      emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: request.requestId, ok: true, sessionId: "actual-session" });
      expect(acknowledged).toHaveBeenCalledWith("research-create", "actual-session");
      expect(screen.getByTestId("path")).toHaveTextContent("/app/active-research");
    } finally { taskPane.onSessionAcknowledged = undefined; }
  });

  it("follows the pane when it moves or changes size, with the same document", async () => {
    const { container, frame } = await openedChat();
    await userEvent.click(screen.getByText("Task"));
    await waitFor(() => expect(container.querySelector("[data-task-frame]")).not.toBeNull());
    const box = container.querySelector<HTMLElement>("[data-task-frame]")!;
    await waitFor(() => expect(box).toHaveStyle({ left: "300px", width: "700px" }));
    // The sidebar closes: the pane is wider and starts further left.
    taskPane.rect = { left: 40, top: 100, width: 960, height: 460 };
    act(() => { window.dispatchEvent(new Event("resize")); });
    await waitFor(() => expect(box).toHaveStyle({ left: "40px", top: "100px", width: "960px", height: "460px" }));
    expect(container.querySelector("iframe")).toBe(frame); expect(mocks.create).toHaveBeenCalledTimes(1);
    // A scroll of anything the pane sits in is heard too.
    taskPane.rect = { left: 40, top: 20, width: 960, height: 460 };
    act(() => { document.dispatchEvent(new Event("scroll")); });
    await waitFor(() => expect(box).toHaveStyle({ top: "20px" }));
  });

  it("hides the frame, without unmounting it, when the page leaves, and is the chat surface again on a chat", async () => {
    const { container, frame, post } = await openedChat();
    await userEvent.click(screen.getByText("Task"));
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: navigations(post)[1].requestId, ok: true, sessionId: "session-exec" });
    await waitFor(() => expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "task"));
    await userEvent.click(screen.getByText("Knowledge"));
    await waitFor(() => expect(screen.getByText("knowledge base")).toBeInTheDocument());
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "hidden");
    expect(container.querySelector("iframe")).toBe(frame);
    await userEvent.click(screen.getByText("Back"));
    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-a"));
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "visible");
    expect(container.querySelector("iframe")).toBe(frame); expect(mocks.create).toHaveBeenCalledTimes(1); expect(mocks.release).not.toHaveBeenCalled();
    // The chat's own conversation is asked for again: the frame is not left on the execution.
    await waitFor(() => expect(navigations(post).at(-1)!.intent).toEqual({ kind: "open", sessionId: "session-a" }));
  });

  it("is not shown at all while the page asks for no conversation: an execution still running in a bounded runtime", async () => {
    taskPane.sessionId = null;
    const { container } = mount(null, "/app/active-research");
    await waitFor(() => expect(screen.getByTestId("task-pane")).toBeInTheDocument());
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "hidden");
    expect(container.querySelector("iframe")).toBeNull(); expect(mocks.create).not.toHaveBeenCalled();
  });

  it("opens the frame when the page first asks for it, on a task page that was the first page of the visit", async () => {
    const { container } = mount(null, "/app/active-research");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    expect(navigations(post)[0].intent).toEqual({ kind: "open", sessionId: "session-exec" });
    expect(container.querySelector("[data-session-surface]")).toHaveAttribute("data-session-surface", "task");
  });

  // A bare /app/chat resumes what the researcher last worked in. That is the ledger's researcher runs, which an execution never is.
  it("goes back to the researcher's last conversation, not the execution, when 新对话 resumes one", async () => {
    mocks.me.mockResolvedValue({ lastSessionId: "session-last" });
    const { container, frame, post } = await openedChat();
    await userEvent.click(screen.getByText("Task"));
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: navigations(post)[1].requestId, ok: true, sessionId: "session-exec" });
    await userEvent.click(screen.getByText("Bare chat"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-last"));
    await waitFor(() => expect(navigations(post).at(-1)!.intent).toEqual({ kind: "open", sessionId: "session-last" }));
    expect(container.querySelector("iframe")).toBe(frame); expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("is not held suspended by a chat that was still looking for its conversation when the researcher left it", async () => {
    let finish!: (value: unknown) => void;
    mocks.me.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { container } = mount(null, "/app/chat");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await userEvent.click(screen.getByText("Task"));
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    expect(navigations(post)[0].intent).toEqual({ kind: "open", sessionId: "session-exec" });
    finish({});
  });
});


describe("conversation project history across global home", () => {
  function ownedProjects() {
    mocks.me.mockImplementation(async ({ projectId }: { projectId?: string } = {}) => ({ project: { id: projectId ?? mocks.projectId } }));
    mocks.create.mockImplementation(async (projectId: string) => ({ ...binding, frameId: `frame-${projectId}`, frameUrl: `https://host.example:8443/__evimed/f/frame-${projectId}/` }));
  }
  async function acknowledge(frame: HTMLIFrameElement, projectId: string, sessionId: string) {
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready", frameId: `frame-${projectId}`, projectId });
    await waitFor(() => expect(post.mock.calls.some(([message]) => message.type === "evimed.runtime-ui.navigate")).toBe(true));
    const command = post.mock.calls.find(([message]) => message.type === "evimed.runtime-ui.navigate")![0];
    emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, frameId: `frame-${projectId}`, projectId, requestId: command.requestId, ok: true, sessionId });
    return post;
  }
  it("covers a resident history transcript until the new home conversation is acknowledged", async () => {
    ownedProjects();
    const view = mount(null, "/app/chat/session-history?project=default");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = await acknowledge(frame, "default", "session-history");
    await userEvent.click(screen.getByText("Home"));
    const draft = await screen.findByRole("textbox", { name: "输入你想做的事" });
    expect(draft).toHaveValue("");
    expect(frame).toHaveAttribute("inert");
    expect(frame).toHaveClass("invisible");
    await waitFor(() => expect(navigations(post)).toHaveLength(2));
    const request = navigations(post)[1];
    expect(request.intent).toMatchObject({ kind: "create" });
    expect(request.intent.sessionId).not.toBe("session-history");
    emit(frame, { type: "evimed.runtime-ui.session", frameId: "frame-default", seq: 3, sessionId: "session-history" });
    expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/chat$/);
    emit(frame, { type: "evimed.runtime-ui.ack", frameId: "frame-default", seq: 4, requestId: request.requestId, ok: true, sessionId: request.intent.sessionId });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(`/app/chat/${request.intent.sessionId}`));
    expect(screen.queryByRole("textbox", { name: "输入你想做的事" })).toBeNull();
    expect(view.container.querySelector("iframe")).toBe(frame);
    expect(frame).not.toHaveAttribute("inert");
  });

  it("does not resume a previous conversation when a new-home route survives a document reload", async () => {
    mocks.me.mockResolvedValue({ lastSessionId: "session-history" });
    const marker = { kind: "create", projectId: "default", sessionId: "abandoned-blank", requestId: "previous-document" };
    const view = mount({ globalAssistant: true, runtimeUiIntent: marker }, "/app/chat?project=default", true);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    expect(navigations(post)[0].intent).toMatchObject({ kind: "create" });
    expect(screen.getByTestId("path")).toHaveTextContent(/^\/app\/chat$/);
  });

  it("Home → native choose B → GEO → Back restores the global conversation and its resident frame", async () => {
    ownedProjects();
    const view = mount(null, "/app/home");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    await acknowledge(frame, "default", "session-global");
    emit(frame, { type: "evimed.runtime-ui.session", seq: 3, frameId: "frame-default", projectId: "default", sessionId: "session-b" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-b"));
    expect(JSON.parse(screen.getByTestId("state").textContent!)).toMatchObject({ globalAssistant: true, conversationProjectId: "default" });
    expect(screen.getByTestId("search")).toHaveTextContent("project=default");
    await userEvent.click(screen.getByText("GEO project"));
    await waitFor(() => expect(useProjectStore.getState().currentId).toBe("geo-project"));
    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(useProjectStore.getState().currentId).toBe("default"));
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-b");
    expect(view.container.querySelectorAll("iframe")[0]).toBe(frame);
    expect(mocks.me).toHaveBeenCalledWith({ projectId: "default" });
  });
  it.each(["new", "fork"])("preserves global scope when the native frame requests %s", async kind => {
    ownedProjects();
    const view = mount(null, "/app/home");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    await acknowledge(frame, "default", "session-global");
    emit(frame, { type: "evimed.runtime-ui.session", seq: 3, frameId: "frame-default", projectId: "default",
      sessionId: kind === "new" ? null : "session-fork", ...(kind === "fork" ? { forkedFrom: "session-global" } : {}) });
    await waitFor(() => expect(JSON.parse(screen.getByTestId("state").textContent!)).toMatchObject({ globalAssistant: true, conversationProjectId: "default" }));
    expect(screen.getByTestId("search")).toHaveTextContent("project=default");
    if (kind === "new") expect(JSON.parse(screen.getByTestId("state").textContent!).runtimeUiIntent).toMatchObject({ kind: "create", projectId: "default" });
    else expect(JSON.parse(screen.getByTestId("state").textContent!)).toMatchObject({ forkedFrom: "session-global" });
  });
  it("ordinary project P → Home → Back/Forward restores each owned project without rebuilding P", async () => {
    ownedProjects();
    mocks.projectId = "project-p";
    useProjectStore.setState({ currentId: "project-p" });
    const view = mount(null, "/app/chat/session-p?project=project-p");
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    await acknowledge(frame, "project-p", "session-p");
    await userEvent.click(screen.getByText("Home"));
    await waitFor(() => expect(useProjectStore.getState().currentId).toBe("default"));
    await userEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(useProjectStore.getState().currentId).toBe("project-p"));
    expect(screen.getByTestId("path")).toHaveTextContent("/app/chat/session-p");
    expect(view.container.querySelectorAll("iframe")[0]).toBe(frame);
    expect(mocks.me).toHaveBeenCalledWith({ projectId: "project-p" });
    await userEvent.click(screen.getByText("Forward"));
    await waitFor(() => expect(useProjectStore.getState().currentId).toBe("default"));
  });
});


describe("exact GEO scope in the existing native frame",()=>{
  it("sends GEO starters for the authorized ordinary primary without a specialist binding or global project discovery",async()=>{
    const scope={kind:"geo" as const,geoProjectId:"geo-shared",sessionId:"shared-root"};
    nativeGeo.start.mockResolvedValue({running:true});nativeGeo.status.mockResolvedValue({running:true});nativeGeo.runs.mockResolvedValue([]);nativeGeo.checks.mockResolvedValue([]);nativeGeo.capability.mockResolvedValue(null);
    geo.listGeoProjects.mockClear();geo.getGeoProject.mockResolvedValue({id:"geo-shared",projectId:"same-id",sessionId:"shared-root",steps:{},status:"active",product:{brandName:"Scoped brand"},engines:["kimi"],coverageDays:90});
    const view=render(<MemoryRouter initialEntries={["/app/geo/geo-shared/chat/shared-root"]}><RuntimeUiFrame projectId="same-id" scope={scope} sessionId="shared-root" origin={mocks.profile.uiOrigin}/></MemoryRouter>);
    await waitFor(()=>expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame=view.container.querySelector("iframe")!,post=vi.spyOn(frame.contentWindow!,"postMessage");
    emit(frame,{type:"evimed.runtime-ui.booted",seq:1,projectId:"same-id"});
    emit(frame,{type:"evimed.runtime-ui.ready",seq:2,projectId:"same-id"});
    await waitFor(()=>expect(post.mock.calls.map(call=>call[0]).some(data=>data.type==="evimed.runtime-ui.navigate")).toBe(true));
    const command=post.mock.calls.map(call=>call[0]).find(data=>data.type==="evimed.runtime-ui.navigate");
    emit(frame,{type:"evimed.runtime-ui.ack",seq:3,projectId:"same-id",requestId:command.requestId,ok:true,sessionId:"shared-root"});
    await waitFor(()=>expect(post.mock.calls.map(call=>call[0]).some(data=>data.type==="evimed.runtime-ui.geo"&&data.sessionId==="shared-root"&&data.starters?.length===3)).toBe(true));
    expect(geo.listGeoProjects).not.toHaveBeenCalled();
    expect(nativeGeo.capability).toHaveBeenCalledWith(scope);
    expect(post.mock.calls.map(call=>call[0]).filter(data=>data.type==="evimed.runtime-ui.capability").at(-1)).toMatchObject({capabilityId:null});
  });
  it("uses module start/status and signs the exact root without owned-project requests",async()=>{
    const scope={kind:"geo" as const,geoProjectId:"geo-shared",sessionId:"shared-root"};
    nativeGeo.start.mockResolvedValue({running:true});nativeGeo.status.mockResolvedValue({running:true});nativeGeo.runs.mockResolvedValue([]);nativeGeo.checks.mockResolvedValue([]);nativeGeo.capability.mockResolvedValue(null);
    render(<MemoryRouter initialEntries={["/app/geo/geo-shared/chat/shared-root"]}><RuntimeUiFrame projectId="same-id" scope={scope} sessionId="shared-root" origin={mocks.profile.uiOrigin}/></MemoryRouter>);
    await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith("same-id",scope));
    expect(nativeGeo.start).toHaveBeenCalledWith(scope);expect(mocks.start).not.toHaveBeenCalled();expect(mocks.status).not.toHaveBeenCalled();
  });
  it("forwards an explicit zero-document selection to the module conversation's source scope",async()=>{
    const scope={kind:"geo" as const,geoProjectId:"geo-shared",sessionId:"shared-root"};
    nativeGeo.start.mockResolvedValue({running:true});nativeGeo.status.mockResolvedValue({running:true});nativeGeo.runs.mockResolvedValue([]);nativeGeo.checks.mockResolvedValue([]);nativeGeo.capability.mockResolvedValue(null);
    nativeGeo.sourceScope.mockReset().mockResolvedValue({sourceScope:[],sourceScopeMode:"selected"});
    const {container}=render(<MemoryRouter initialEntries={["/app/geo/geo-shared/chat/shared-root"]}><RuntimeUiFrame projectId="same-id" scope={scope} sessionId="shared-root" origin={mocks.profile.uiOrigin}/></MemoryRouter>);
    await waitFor(()=>expect(container.querySelector("iframe")).not.toBeNull());
    const frame=container.querySelector("iframe")!;
    emit(frame,{type:"evimed.runtime-ui.ready",projectId:"same-id"});
    emit(frame,{type:"evimed.runtime-ui.source-scope",seq:2,projectId:"same-id",requestId:"scope-none",sessionId:"shared-root",sourceIds:[],sourceScopeMode:"selected"});
    await waitFor(()=>expect(nativeGeo.sourceScope).toHaveBeenCalledWith(scope,[],"selected"));
  });
});

describe("what the frame asks of the shell in a module conversation", () => {
  const scope = { kind: "geo" as const, geoProjectId: "geo-shared", sessionId: "shared-root" };
  const sourceId = `src_${"a".repeat(32)}`;
  async function openScoped(owner: boolean) {
    nativeGeo.start.mockResolvedValue({ running: true }); nativeGeo.status.mockResolvedValue({ running: true }); nativeGeo.checks.mockResolvedValue([]); nativeGeo.capability.mockResolvedValue(null);
    nativeGeo.runs.mockReset().mockResolvedValue([{ id: "run-1", sessionId: "shared-root", status: "running", availableActions: [{ kind: "stop", scope: "run", targetId: "run-1" }] }]);
    nativeGeo.stop.mockReset().mockResolvedValue({ run: { id: "run-1" } });
    mocks.cancel.mockReset(); mocks.locate.mockReset(); mocks.saveToKnowledgeBase.mockReset(); mocks.toastError.mockReset(); mocks.toastSuccess.mockReset();
    const view = render(<MemoryRouter initialEntries={["/app/geo/geo-shared/chat/shared-root"]}><PathProbe /><RuntimeUiFrame projectId="same-id" scope={scope} scopeOwner={owner} sessionId="shared-root" origin={mocks.profile.uiOrigin} /></MemoryRouter>);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    return view.container.querySelector("iframe")!;
  }
  const send = (frame: HTMLIFrameElement, data: Record<string, unknown>) => emit(frame, { projectId: "same-id", ...data });

  it("opens the owner's delivered file in the run's reader, not in a module page that has no such tab", async () => {
    const frame = await openScoped(true);
    send(frame, { type: "evimed.runtime-ui.open-artifact", seq: 2, runId: "run-1", path: "../../etc/passwd" });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo-shared/chat/shared-root");
    send(frame, { type: "evimed.runtime-ui.open-artifact", seq: 3, runId: "run-1", path: "deliverables/geo/article.md", anchor: "CLM-002" });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/app/runs/run-1/files/deliverables/geo/article.md"));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("stops the conversation's own run under the module's authority, for the owner and for a member alike", async () => {
    for (const owner of [true, false]) {
      const frame = await openScoped(owner);
      send(frame, { type: "evimed.runtime-ui.stop-run", seq: 2, runId: "run-1" });
      await waitFor(() => expect(nativeGeo.stop).toHaveBeenCalledWith(scope, "run-1"));
      expect(nativeGeo.runs).toHaveBeenCalledWith(scope);
      expect(mocks.cancel).not.toHaveBeenCalled();
      // A run of another conversation is not stopped from this one.
      send(frame, { type: "evimed.runtime-ui.stop-run", seq: 3, runId: "run-other" });
      await waitFor(() => expect(nativeGeo.runs).toHaveBeenCalledTimes(2));
      expect(nativeGeo.stop).toHaveBeenCalledTimes(1);
      expect(mocks.toastError).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("looks up the owner's quotations and opens the owner's sources and knowledge base copy", async () => {
    const frame = await openScoped(true);
    mocks.locate.mockResolvedValue({ sourceId, title: "说明书", status: "verified", page: 3 });
    mocks.saveToKnowledgeBase.mockResolvedValue({ path: "knowledge-base/chat/a.md", duplicate: false, sourceId });
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    send(frame, { type: "evimed.runtime-ui.source-citations", seq: 2, requestId: "cite-1", references: [{ sourceId, quote: "每周一次皮下注射" }] });
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "evimed.runtime-ui.source-citations-result", requestId: "cite-1", ok: true, items: [expect.objectContaining({ sourceId })] }), expect.any(String)));
    expect(mocks.locate).toHaveBeenCalledWith(sourceId, "每周一次皮下注射");
    send(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 3, runId: "run-1", path: "deliverables/geo/article.md" });
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith("已存入知识库，正在读取"));
    expect(mocks.saveToKnowledgeBase).toHaveBeenCalledWith("deliverables/geo/article.md", { projectId: "same-id" });
    send(frame, { type: "evimed.runtime-ui.open-source", seq: 4, sourceId, page: 3 });
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(`/app/files/${sourceId}`));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("never reads a member's own projects for the owner's file, source or knowledge base: the list is not drawn and the rest is said", async () => {
    const frame = await openScoped(false);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    send(frame, { type: "evimed.runtime-ui.source-citations", seq: 2, requestId: "cite-1", references: [{ sourceId, quote: "每周一次皮下注射" }] });
    await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "evimed.runtime-ui.source-citations-result", requestId: "cite-1", ok: false }), expect.any(String)));
    expect(mocks.locate).not.toHaveBeenCalled();
    send(frame, { type: "evimed.runtime-ui.open-artifact", seq: 3, runId: "run-1", path: "deliverables/geo/article.md" });
    send(frame, { type: "evimed.runtime-ui.save-to-knowledge-base", seq: 4, runId: "run-1", path: "deliverables/geo/article.md" });
    send(frame, { type: "evimed.runtime-ui.open-source", seq: 5, sourceId });
    expect(screen.getByTestId("path")).toHaveTextContent("/app/geo/geo-shared/chat/shared-root");
    expect(mocks.saveToKnowledgeBase).not.toHaveBeenCalled();
    expect(mocks.toastError.mock.calls.map(([text]) => text)).toEqual(["这份内容在项目所有者的资料里，请在对话右侧查看。", "只有项目所有者可以把这份文件存入知识库。", "这份内容在项目所有者的资料里，请在对话右侧查看。"]);
  });
});

 it('keeps a resident frame when a result page returns an equivalent GEO scope descriptor',async()=>{
  const props={projectId:'same-id',scope:{kind:'geo' as const,geoProjectId:'geo-shared',sessionId:'shared-root'},sessionId:'shared-root',origin:mocks.profile.uiOrigin};
  nativeGeo.start.mockResolvedValue({running:true}); nativeGeo.status.mockResolvedValue({running:true}); nativeGeo.runs.mockResolvedValue([]); nativeGeo.checks.mockResolvedValue([]);
  const view=render(<MemoryRouter><RuntimeUiFrame {...props}/></MemoryRouter>);
  await waitFor(()=>expect(view.container.querySelector('iframe')).not.toBeNull());
  const frame=view.container.querySelector('iframe'); const created=mocks.create.mock.calls.length;
  view.rerender(<MemoryRouter><RuntimeUiFrame {...props} scope={{...props.scope}}/></MemoryRouter>);
  expect(view.container.querySelector('iframe')).toBe(frame);
  await act(async()=>{await Promise.resolve();});
  expect(mocks.create).toHaveBeenCalledTimes(created);
 });

 it('does not downgrade an invalid supplied module scope to owned-project authority',async()=>{
  const scope={kind:'geo' as const,geoProjectId:'',sessionId:'shared-root'};
  nativeGeo.start.mockResolvedValue({running:true}); nativeGeo.status.mockResolvedValue({running:true});
  render(<MemoryRouter><RuntimeUiFrame projectId="same-id" scope={scope} sessionId="shared-root" origin={mocks.profile.uiOrigin}/></MemoryRouter>);
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith('same-id',scope));
  expect(nativeGeo.start).toHaveBeenCalledWith(scope);
  expect(mocks.start).not.toHaveBeenCalled();
 });

it("does not replay an acknowledged history draft on remount of the same session", async () => {
  const state = { runtimeUiIntent: { kind: "open", owner: sessionOwner(), projectId: "default", sessionId: "session-a", requestId: "private-history", draft: "unsent private draft" } };
  const first = mount(state, "/app/chat/session-a");
  await waitFor(() => expect(first.container.querySelector("iframe")).not.toBeNull());
  const frame = first.container.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  emit(frame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(post).toHaveBeenCalled());
  expect(post.mock.calls[0][0].intent.draft).toBe("unsent private draft");
  expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}").runtimeUiIntent).toEqual({ kind: "open", projectId: "default", sessionId: "session-a", requestId: "private-history" });
  emit(frame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: "private-history", ok: true, sessionId: "session-a" });
  await waitFor(() => expect(screen.getByTestId("state")).not.toHaveTextContent("runtimeUiIntent"));
  first.unmount();
  const second = mount(state, "/app/chat/session-a");
  await waitFor(() => expect(second.container.querySelector("iframe")).not.toBeNull());
  const nextFrame = second.container.querySelector("iframe")!;
  const nextPost = vi.spyOn(nextFrame.contentWindow!, "postMessage");
  emit(nextFrame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(nextPost).toHaveBeenCalled());
  expect(nextPost.mock.calls[0][0].intent).toMatchObject({ kind: "open", sessionId: "session-a" });
  expect(nextPost.mock.calls[0][0].intent).not.toHaveProperty("draft");
});

it("keeps a committed intent while the frame is unavailable and a same-session navigation drops state", async () => {
  const { pendingRuntimeUiIntent } = await import("@/lib/runtimeUiNavigation");
  mocks.profile.uiOrigin = "";
  let resolveMe: ((value: object) => void) | null = null;
  mocks.me.mockImplementation(() => new Promise(resolve => { resolveMe = resolve; }));
  const state = { runtimeUiIntent: { kind: "open", owner: sessionOwner(), projectId: "default", sessionId: "session-a", requestId: "pending-before-frame", draft: "keep this draft" } };
  const view = mount(state, "/app/chat/session-a");
  await waitFor(() => expect(pendingRuntimeUiIntent("default", "session-a")?.draft).toBe("keep this draft"));
  expect(view.container.querySelector("iframe")).toBeNull();
  act(() => testNavigate("/app/chat/session-a?from=result"));
  expect(screen.getByTestId("state")).not.toHaveTextContent("runtimeUiIntent");
  mocks.profile.uiOrigin = "https://host.example:8443";
  await act(async () => { (resolveMe as unknown as (value: object) => void)({}); });
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  const frame = view.container.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  emit(frame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(post).toHaveBeenCalled());
  expect(post.mock.calls[0][0].intent.draft).toBe("keep this draft");
});

it("does not send A's draft or revision to B for the same project and session", async () => {
  const state = { runtimeUiIntent: prepareRuntimeUiIntent({ kind: "open", owner: sessionOwner(), projectId: "default", sessionId: "session-a", requestId: "old-account", draft: "account A private draft", resultRevision: { referenceId: `rr_${"a".repeat(64)}` } }) };
  window.dispatchEvent(new StorageEvent("storage", { key: "open-science:web-session-sync", newValue: '{"kind":"started"}' }));
  const view = mount(state, "/app/chat/session-a", true);
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  const frame = view.container.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  emit(frame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(post).toHaveBeenCalled());
  expect(post.mock.calls[0][0].intent).toMatchObject({ kind: "open", sessionId: "session-a" });
  expect(post.mock.calls[0][0].intent).not.toHaveProperty("draft");
  expect(post.mock.calls[0][0].intent).not.toHaveProperty("resultRevision");
});

describe("native acknowledgement of overlapping same-session drafts", () => {
  function draft(requestId: string, text: string) {
    return { runtimeUiIntent: prepareRuntimeUiIntent({ kind: "open", owner: sessionOwner(), projectId: "default", sessionId: "session-a", requestId, draft: text }) };
  }
  async function openPair() {
    const first = draft("request-a", "First draft");
    const second = draft("request-b", "Second draft");
    const view = mount(first, "/app/chat/session-a?result=first", true);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const sent = () => post.mock.calls.map(([message]) => message).filter(message => message.type === "evimed.runtime-ui.navigate");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(sent()).toHaveLength(1));
    act(() => testNavigate("/app/chat/session-a?result=second", { state: second }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map(message => message.intent.draft)).toEqual(["First draft", "Second draft"]);
    const ack = (requestId: string, seq: number, sessionId = "session-a", ok = true) =>
      emit(frame, { type: "evimed.runtime-ui.ack", requestId, seq, sessionId, ok });
    return { frame, sent, ack, view };
  }

  it.each([["request-a", "request-b"], ["request-b", "request-a"]])("retires both drafts when %s is acknowledged before %s", async (first, second) => {
    const { sent, ack } = await openPair();
    ack(first, 2);
    if (first === "request-a") {
      expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}").runtimeUiIntent.requestId).toBe("request-b");
      expect(screen.getByTestId("search")).toHaveTextContent("result=second");
    }
    ack(second, 3);
    await waitFor(() => expect(screen.getByTestId("state")).not.toHaveTextContent("runtimeUiIntent"));
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("search")).toHaveTextContent("result=first");
    expect(sent().map(message => message.intent.draft)).toEqual(["First draft", "Second draft"]);
  });

  it("ignores a forged acknowledgement and leaves an older failed draft eligible for retry", async () => {
    const { frame, sent, ack } = await openPair();
    emit(frame, { type: "evimed.runtime-ui.ack", requestId: "request-a", seq: 2, sessionId: "session-a", ok: true }, "https://elsewhere.example");
    ack("forged-id", 3);
    ack("request-a", 4, "other-session");
    ack("request-a", 5, "session-a", false);
    expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}").runtimeUiIntent.requestId).toBe("request-b");
    ack("request-b", 6);
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(sent().map(message => message.intent.draft)).toEqual(["First draft", "Second draft", "First draft"]));
  });

  it("does not send the same pending draft twice if Back arrives before its acknowledgement", async () => {
    const { sent, ack } = await openPair();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("search")).toHaveTextContent("result=first");
    expect(sent()).toHaveLength(2);
    ack("request-a", 2);
    await waitFor(() => expect(screen.getByTestId("state")).not.toHaveTextContent("runtimeUiIntent"));
    ack("request-b", 3);
    expect(sent()).toHaveLength(2);
  });
});


it("does not activate or deliver a prepared draft until the guarded navigation commits", async () => {
  function GuardedNative() {
    const blocker = useBlocker(({ nextLocation }) => Boolean(nextLocation.state?.runtimeUiIntent));
    return <>
      <PathProbe />
      <RuntimeUiFrame projectId="default" sessionId="session-a" origin={mocks.profile.uiOrigin} />
      {blocker.state === "blocked" && <>
        <button onClick={() => blocker.reset()}>Cancel opening</button>
        <button onClick={() => blocker.proceed()}>Proceed with opening</button>
      </>}
    </>;
  }
  const NativeRequest = globalThis.Request;
  vi.stubGlobal("Request", class extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init ? { ...init, signal: undefined } : init);
    }
  });
  try {
    const router = createMemoryRouter([{ path: "/app/chat/:sessionId", element: <GuardedNative /> }], { initialEntries: ["/app/chat/session-a"] });
    const view = render(<RouterProvider router={router} />);
    await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
    const frame = view.container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    const drafts = () => post.mock.calls.map(([command]) => command.intent?.draft).filter(Boolean);
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(post).toHaveBeenCalled());
    const intent = { kind: "open", projectId: "default", sessionId: "session-a", owner: sessionOwner(), requestId: "guarded-private", draft: "Protected pending draft" } as const;
    const state = { runtimeUiIntent: prepareRuntimeUiIntent(intent) };
    expect(JSON.stringify(state)).not.toContain(intent.draft);
    await act(() => router.navigate("/app/chat/session-a?result=next", { state }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel opening" }));
    expect(pendingRuntimeUiIntent("default", "session-a")).toBeNull();
    expect(drafts()).toEqual([]);
    await act(() => router.navigate("/app/chat/session-a?result=next", { state }));
    await userEvent.click(screen.getByRole("button", { name: "Proceed with opening" }));
    expect(router.state.location.state).toEqual(state);
    await waitFor(() => expect(pendingRuntimeUiIntent("default", "session-a")).toEqual(intent));
    const currentFrame = view.container.querySelector("iframe")!;
    const currentPost = currentFrame === frame ? post : vi.spyOn(currentFrame.contentWindow!, "postMessage");
    if (currentFrame !== frame) emit(currentFrame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(currentPost.mock.calls.map(([command]) => command.intent?.draft).filter(Boolean)).toEqual([intent.draft]));
  } finally {
    vi.stubGlobal("Request", NativeRequest);
  }
});

it("ignores a ready message when the frame window is unavailable", async () => {
  vi.useFakeTimers();
  const view = mount(null, "/app/chat?project=default", true);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const frame = view.container.querySelector("iframe")!;
  Object.defineProperty(frame, "contentWindow", { configurable: true, value: null });
  emit(frame, { type: "evimed.runtime-ui.ready" }, mocks.profile.uiOrigin, null);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers retry if a ready frame cannot receive its opening", async () => {
  vi.useFakeTimers();
  const view = mount(null, "/app/chat?project=default", true);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const frame = view.container.querySelector("iframe")!;
  expect(frame).toBeInTheDocument();
  const frameWindow = frame.contentWindow!;
  let reads = 0;
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => reads++ === 0 ? frameWindow : null });
  emit(frame, { type: "evimed.runtime-ui.ready" }, mocks.profile.uiOrigin, frameWindow);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.getByRole("alert")).toHaveTextContent("这条对话暂时无法打开");
  expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
});

it("warns without recovering content when a document has only the opaque history marker", async () => {
  const marker = { kind: "open", projectId: "default", sessionId: "session-a", requestId: "from-before-reload" };
  const view = mount({ runtimeUiIntent: marker }, "/app/chat/session-a", true);
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  const frame = view.container.querySelector("iframe")!;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  emit(frame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(post).toHaveBeenCalled());
  expect(post.mock.calls[0][0].intent).not.toHaveProperty("draft");
  expect(mocks.toastError).toHaveBeenCalledWith("上次尚未完成的对话请求未恢复。若有尚未交给对话的草稿，请重新输入。");
});

it("retries a failed current native delivery in a new frame with the same prepared draft", async () => {
  const intent = { kind: "open", projectId: "default", sessionId: "session-a", owner: sessionOwner(), requestId: "retry-native-failure", draft: "Retry the same draft" } as const;
  const state = { runtimeUiIntent: prepareRuntimeUiIntent(intent) };
  const view = mount(state, "/app/chat/session-a", true);
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  const firstFrame = view.container.querySelector("iframe")!;
  const firstWindow = firstFrame.contentWindow!;
  const firstPost = vi.spyOn(firstWindow, "postMessage");
  emit(firstFrame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(firstPost.mock.calls[0]?.[0].intent.draft).toBe(intent.draft));
  emit(firstFrame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: intent.requestId, ok: false });
  await userEvent.click(await screen.findByRole("button", { name: "重试" }));
  await waitFor(() => expect(view.container.querySelector("iframe")).not.toBeNull());
  const secondFrame = view.container.querySelector("iframe")!;
  expect(secondFrame).not.toBe(firstFrame);
  const secondPost = vi.spyOn(secondFrame.contentWindow!, "postMessage");
  emit(secondFrame, { type: "evimed.runtime-ui.ready" });
  await waitFor(() => expect(secondPost.mock.calls[0]?.[0]).toMatchObject({ requestId: intent.requestId, intent: { draft: intent.draft } }));
  emit(secondFrame, { type: "evimed.runtime-ui.ack", seq: 2, requestId: intent.requestId, sessionId: intent.sessionId, ok: true }, mocks.profile.uiOrigin, firstWindow);
  expect(screen.getByTestId("state")).toHaveTextContent(intent.requestId);
  emit(secondFrame, { type: "evimed.runtime-ui.ack", seq: 3, requestId: intent.requestId, sessionId: intent.sessionId, ok: true });
  await waitFor(() => expect(screen.getByTestId("state")).not.toHaveTextContent(intent.requestId));
});

it("replaces a visited legacy history entry with only its locator and keeps the rest of its Router state", async () => {
  const marker = { kind: "open", projectId: "default", sessionId: "session-a", requestId: "legacy-back" };
  const legacy = { runtimeUiIntent: { ...marker, owner: "old-document", draft: "Old inline draft", references: [{ id: "source", title: "Old reference" }] }, extra: "keep" };
  render(<MemoryRouter initialEntries={[
    { pathname: "/app/chat/session-a", search: "?result=old", state: legacy },
    "/app/chat/session-a?result=current",
  ]} initialIndex={1}><PathProbe /><SessionFrameHost /><Routes><Route path="/app/chat/:sessionId" element={<SessionRoute />} /></Routes></MemoryRouter>);
  await userEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}")).toMatchObject({ runtimeUiIntent: marker, extra: "keep" }));
  expect(screen.getByTestId("search")).toHaveTextContent("result=old");
  await userEvent.click(screen.getByRole("button", { name: "Forward" }));
  expect(screen.getByTestId("search")).toHaveTextContent("result=current");
  await userEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(JSON.parse(screen.getByTestId("state").textContent ?? "{}")).toMatchObject({ runtimeUiIntent: marker, extra: "keep" });
});

// UX-reference-never-blocks (E8 §24): saving the optional reference must not stop the conversation from opening.
describe("UX-reference-never-blocks", () => {
  it("opens the conversation when the reference cannot be saved, and says the reference was not attached", async () => {
    references.put.mockReset().mockRejectedValue(new WebApiError("down", { status: 503, code: null }));
    const state = { runtimeUiIntent: { kind: "create", sessionId: "session-ref", requestId: "request-ref", projectId: "default", originReference: { kind: "frontier-event", id: "evt0123456789ab", title: "一条事件" } } };
    const { container } = mount(state, "/app/chat");
    await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    const frame = container.querySelector("iframe")!;
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    emit(frame, { type: "evimed.runtime-ui.ready" });
    await waitFor(() => expect(navigations(post)).toHaveLength(1));
    expect(references.put).toHaveBeenCalled();
    expect(navigations(post)[0].intent).toMatchObject({ kind: "create", sessionId: "session-ref" });
    expect(mocks.toastError).toHaveBeenCalledWith("引用没有附上，对话已打开。");
    expect(screen.queryByText("无法保存引用，请重试")).toBeNull();
  });
});
