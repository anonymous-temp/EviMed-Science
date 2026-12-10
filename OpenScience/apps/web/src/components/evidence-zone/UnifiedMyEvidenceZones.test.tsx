import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { WebApiError } from "@/lib/apiClient";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT } from "@/lib/sessionLifecycle";
import { topicDirectory, topicZone } from "@/components/frontier/__fixtures__/zoneDirectory";
import type { ZoneDirectoryState } from "@/components/frontier/EvidenceZoneDirectory";
import { UnifiedMyEvidenceZones, type UnifiedMyEvidenceZonesProps } from "./UnifiedMyEvidenceZones";

const api = vi.hoisted(() => ({ request: vi.fn(), links: vi.fn() }));
vi.mock("@/lib/evimedEvidenceZoneClient", async original => ({ ...await original<typeof import("@/lib/evimedEvidenceZoneClient")>(), evidenceZoneRequest: api.request }));
vi.mock("@/lib/evidenceZoneLinkClient", async original => ({ ...await original<typeof import("@/lib/evidenceZoneLinkClient")>(), fetchEvidenceZoneLinks: api.links }));

const native = topicZone({ id: "native", title: "主题追踪专区", kind: "user", owned: true, following: true });
const sourceOwn = { id: "own", title: "本人证据专区", describe: "心血管证据", logoRef: "safe-logo", cardCount: 8 };
const sourceFollowed = { id: "followed", title: "关注的证据专区", describe: "内分泌指南", cardCount: 3 };
const from = { to: "/app/frontier?view=zones&scope=mine", label: "证据专区" };
function state(over: Partial<ZoneDirectoryState> = {}): ZoneDirectoryState {
  return { view: "mine", directory: topicDirectory("mine", [native], { userZones: { count: 1, max: 30 } }), loading: false, error: null,
    canCreate: true, busy: null, filtered: false, follow: vi.fn(), retry: vi.fn(), ...over };
}
function Where() { const location = useLocation(); return <output aria-label="返回上下文">{JSON.stringify(location.state)}</output>; }
function mount(over: Partial<UnifiedMyEvidenceZonesProps> = {}) {
  const props: UnifiedMyEvidenceZonesProps = { scope: "owned", state: state(), query: "", from, onCreate: vi.fn(), onClearFilters: vi.fn(), onDiscover: vi.fn(), ...over };
  const renderTree = (next = props) => <MemoryRouter initialEntries={[from.to]}><Routes>
    <Route path="/app/frontier" element={<UnifiedMyEvidenceZones {...next} />} />
    <Route path="*" element={<Where />} />
  </Routes></MemoryRouter>;
  const view = render(renderTree());
  return { ...view, props, rerenderProps: (next: Partial<UnifiedMyEvidenceZonesProps>) => view.rerender(renderTree({ ...props, ...next })) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  window.dispatchEvent(new Event(WEB_SESSION_STARTED_EVENT));
  vi.clearAllMocks();
  api.request.mockImplementation(async operation => operation === "mine" ? [sourceOwn] : operation === "following" ? [sourceFollowed] : {});
  api.links.mockResolvedValue({ links: [] });
});

it("lists only owned evidence with topics, deduplicating sources and explicit associations", async () => {
  api.request.mockImplementation(async operation => operation === "mine" ? [sourceOwn, { id: "linked", title: "关联的证据专区" }]
    : [sourceFollowed, sourceOwn]);
  api.links.mockResolvedValue({ links: [{ zoneId: "native", topicId: "linked" }] });
  mount();
  expect(await screen.findByRole("link", { name: sourceOwn.title })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: native.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
  expect(api.request.mock.calls.map(([operation]) => operation)).toEqual(["mine"]);
  expect(screen.getAllByRole("link", { name: sourceOwn.title })).toHaveLength(1);
  expect(screen.queryByRole("link", { name: "关联的证据专区" })).not.toBeInTheDocument();
  expect(screen.getByText("我创建的")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: `取消关注${sourceOwn.title}` })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: sourceOwn.title }).closest("li")?.querySelector("img[width='64']")).toHaveAttribute("src", "/api/evimed-evidence-zone/logo/safe-logo");
  expect(screen.getByText("8 条证据")).toBeInTheDocument();
});

it("lists only followed non-owned sources, using both ownership ids and provider ownership flags", async () => {
  api.request.mockImplementation(async operation => operation === "mine" ? [sourceOwn]
    : [sourceOwn, sourceFollowed, sourceFollowed, { id: "flagged-owned", title: "标记为自己创建的专区", isMine: true }]);
  mount({ scope: "following", state: state({ directory: topicDirectory("mine", []) }) });
  expect(await screen.findByRole("link", { name: sourceFollowed.title })).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: sourceFollowed.title })).toHaveLength(1);
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "标记为自己创建的专区" })).not.toBeInTheDocument();
  expect(screen.queryByText("我创建的")).not.toBeInTheDocument();
});

it("waits for ownership before displaying source follows without a self-follow flash", async () => {
  const owned = deferred<unknown[]>();
  api.request.mockImplementation(async operation => operation === "mine" ? owned.promise : [sourceOwn, sourceFollowed]);
  mount({ scope: "following", state: state({ directory: topicDirectory("mine", []) }) });
  await waitFor(() => expect(api.request).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
  expect(screen.queryByText("还没有关注专区")).not.toBeInTheDocument();
  await act(async () => owned.resolve([sourceOwn]));
  expect(await screen.findByRole("link", { name: sourceFollowed.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
});

it("switches personal scopes without showing owned source rows in the follows view", async () => {
  const following = deferred<unknown[]>();
  api.request.mockImplementation(async operation => operation === "mine" ? [sourceOwn] : following.promise);
  const view = mount({ state: state({ directory: topicDirectory("mine", []) }) });
  await screen.findByRole("link", { name: sourceOwn.title });
  await act(async () => view.rerenderProps({ scope: "following" }));
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  await act(async () => following.resolve([sourceOwn, sourceFollowed]));
  expect(await screen.findByRole("link", { name: sourceFollowed.title })).toBeInTheDocument();
  await act(async () => view.rerenderProps({ scope: "owned" }));
  expect(screen.getByRole("link", { name: sourceOwn.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
});

it("offers discovery when follows are empty even if the account has owned zones", async () => {
  api.request.mockImplementation(async () => [sourceOwn]);
  const view = mount({ scope: "following", state: state({ directory: topicDirectory("mine", []) }) });
  await screen.findByText("还没有关注专区");
  expect(screen.queryByRole("button", { name: "新建专区" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "发现专区" }));
  expect(view.props.onDiscover).toHaveBeenCalledOnce();
});

it("keeps an evidence zone visible when its associated topic is not in the filtered topic list", async () => {
  api.links.mockResolvedValue({ links: [{ zoneId: "filtered-out", topicId: "own" }] });
  mount({ state: state({ filtered: true }), query: "心血管" });
  expect(await screen.findByRole("link", { name: sourceOwn.title })).toHaveAttribute("href", `/app/evidence-zone?view=zones&scope=owned&q=${encodeURIComponent("心血管")}&zone=own`);
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
});

it("keeps source evidence accessible when its cached native row is hidden by a failed refresh", async () => {
  api.links.mockResolvedValue({ links: [{ zoneId: "native", topicId: "own" }] });
  mount({ state: state({ error: "主题暂时无法加载" }) });
  expect(await screen.findByRole("link", { name: sourceOwn.title })).toBeInTheDocument();
  expect(screen.getByText("主题暂时无法加载")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: native.title })).not.toBeInTheDocument();
});

it("searches original zone titles and descriptions without changing the saved list or refetching", async () => {
  api.request.mockResolvedValue([sourceOwn, { ...sourceFollowed, id: "other-owned" }]);
  const view = mount({ query: "心血管" });
  await screen.findByRole("link", { name: sourceOwn.title });
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
  view.rerenderProps({ query: "内分泌" });
  expect(screen.getByRole("link", { name: sourceFollowed.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  expect(api.request).toHaveBeenCalledTimes(1);
});

it("does not show an empty native directory alongside existing evidence zones", async () => {
  mount({ state: state({ directory: topicDirectory("mine", []) }) });
  await screen.findByRole("link", { name: sourceOwn.title });
  expect(screen.queryByText(/还没有自己的专区/)).not.toBeInTheDocument();
  expect(screen.queryByText("还没有创建专区")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "主题追踪" })).not.toBeInTheDocument();
});

it("waits for all reads before offering one empty state and one create action", async () => {
  const read = deferred<unknown[]>();
  api.request.mockImplementation(async operation => operation === "mine" ? read.promise : []);
  const view = mount({ state: state({ directory: topicDirectory("mine", []) }) });
  expect(screen.queryByText("还没有创建专区")).not.toBeInTheDocument();
  await act(async () => read.resolve([]));
  expect(await screen.findByText("还没有创建专区")).toBeInTheDocument();
  const create = screen.getAllByRole("button", { name: "新建专区" });
  expect(create).toHaveLength(1);
  await userEvent.click(create[0]);
  expect(view.props.onCreate).toHaveBeenCalledOnce();
});

it("clears a combined empty search through the existing filter reset", async () => {
  const view = mount({ query: "no-match", state: state({ directory: topicDirectory("mine", []), filtered: true }) });
  await screen.findByText("没有找到匹配的专区");
  await userEvent.click(screen.getByRole("button", { name: "清除搜索" }));
  expect(view.props.onClearFilters).toHaveBeenCalledOnce();
});

it("keeps native follows usable while source ownership fails, and retries locally before showing source follows", async () => {
  api.request.mockImplementation(async operation => { if (operation === "mine") throw new Error("Owned read unavailable"); return [sourceFollowed]; });
  mount({ scope: "following", state: state({ directory: topicDirectory("mine", [{ ...native, owned: false }]) }) });
  await screen.findByRole("button", { name: "重新加载" });
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: native.title })).toBeInTheDocument();
  expect(screen.queryByText("还没有关注专区")).not.toBeInTheDocument();
  api.request.mockImplementation(async operation => operation === "mine" ? [sourceOwn] : [sourceFollowed]);
  await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(await screen.findByRole("link", { name: sourceFollowed.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
});

it("shows login recovery locally without hiding topic tracking", async () => {
  api.request.mockRejectedValue(new WebApiError("Session expired", { status: 401, code: "evimed_search_reauth_required" }));
  mount();
  const login = await screen.findByRole("link", { name: "重新登录" });
  expect(login).toHaveAttribute("href", `/login?reauth=evimed&next=${encodeURIComponent(from.to)}`);
  expect(screen.getByRole("link", { name: native.title })).toBeInTheDocument();
});

it("keeps unassociated source destinations reachable when association lookup fails", async () => {
  api.links.mockRejectedValue(new Error("Links unavailable"));
  mount();
  expect(await screen.findByRole("link", { name: sourceOwn.title })).toHaveAttribute("href", "/app/evidence-zone?view=zones&scope=owned&zone=own");
  expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: native.title })).toBeInTheDocument();
});

it("does not briefly show a duplicated source while its association is still loading", async () => {
  const links = deferred<{ links: { zoneId: string; topicId: string }[] }>();
  api.request.mockResolvedValue([sourceOwn, { ...sourceFollowed, id: "other-owned" }]);
  api.links.mockReturnValue(links.promise);
  mount();
  await waitFor(() => expect(api.request).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("link", { name: native.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  await act(async () => links.resolve({ links: [{ zoneId: "native", topicId: "own" }] }));
  expect(await screen.findByRole("link", { name: sourceFollowed.title })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
});

it("retains the original follow operation and refreshes the personal source directory", async () => {
  let followed = true;
  api.request.mockImplementation(async operation => {
    if (operation === "unfollow") { followed = false; return {}; }
    return operation === "mine" ? [sourceOwn] : followed ? [sourceFollowed] : [];
  });
  mount({ scope: "following", state: state({ directory: topicDirectory("mine", [{ ...native, owned: false }]) }) });
  await userEvent.click(await screen.findByRole("button", { name: `取消关注${sourceFollowed.title}` }));
  await waitFor(() => expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument());
  expect(api.request).toHaveBeenCalledWith("unfollow", { id: "followed" });
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: native.title })).toBeInTheDocument();
});

it.each(["owned", "following"] as const)("preserves the %s scope and search without forwarding retired specialty filters", async scope => {
  const directoryScope = scope === "owned" ? "owned" : "mine";
  const query = scope === "owned" ? "心血管" : "内分泌";
  const expectedFrom = { to: `/app/frontier?view=zones&scope=${directoryScope}&q=${encodeURIComponent(query)}&zoneSpecialty=cardiology`, label: "证据专区" };
  const zone = scope === "owned" ? sourceOwn : sourceFollowed;
  mount({ scope, query, from: expectedFrom });
  const link = await screen.findByRole("link", { name: zone.title });
  expect(link).toHaveAttribute("href", `/app/evidence-zone?view=zones&scope=${directoryScope}&q=${encodeURIComponent(query)}&zone=${zone.id}`);
  await userEvent.click(link);
  expect(JSON.parse(screen.getByLabelText("返回上下文").textContent ?? "null")).toEqual({ evidenceFrom: expectedFrom });
});

it("clears account-owned records immediately and ignores late old-account responses", async () => {
  const old = deferred<unknown[]>(), current = deferred<unknown[]>();
  let reads = 0;
  api.request.mockImplementation(async operation => operation === "mine" ? ++reads === 1 ? old.promise : current.promise : []);
  mount({ state: state({ directory: topicDirectory("mine", []) }) });
  const oldSignal = api.request.mock.calls.find(([operation]) => operation === "mine")?.[2] as AbortSignal;
  act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
  expect(oldSignal.aborted).toBe(true);
  await act(async () => old.resolve([sourceOwn]));
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  await act(async () => current.resolve([{ id: "current", title: "当前账号专区" }]));
  expect(await screen.findByRole("link", { name: "当前账号专区" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
});

it("removes already loaded source rows while the next account is still loading", async () => {
  const current = deferred<unknown[]>();
  mount({ state: state({ directory: topicDirectory("mine", []) }) });
  await screen.findByRole("link", { name: sourceOwn.title });
  api.request.mockReturnValue(current.promise);
  act(() => window.dispatchEvent(new Event(WEB_SESSION_ENDED_EVENT)));
  expect(screen.queryByRole("link", { name: sourceOwn.title })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: sourceFollowed.title })).not.toBeInTheDocument();
  await act(async () => current.resolve([]));
  expect(await screen.findByText("还没有创建专区")).toBeInTheDocument();
});

it("preserves native follow controls and never deduplicates unrelated equal ids", async () => {
  const follow = vi.fn().mockResolvedValue(undefined);
  api.request.mockImplementation(async operation => operation === "following" ? [{ ...sourceOwn, id: "native" }] : []);
  mount({ scope: "following", state: state({ follow, directory: topicDirectory("mine", [{ ...native, owned: false }]) }) });
  await screen.findByRole("link", { name: sourceOwn.title });
  await userEvent.click(within(screen.getByRole("list", { name: "我的专区" })).getByRole("button", { name: `取消关注“${native.title}”` }));
  expect(follow).toHaveBeenCalledWith(expect.objectContaining({ id: "native" }));
  expect(screen.getByRole("link", { name: sourceOwn.title })).toBeInTheDocument();
});
