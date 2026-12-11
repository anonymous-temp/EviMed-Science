import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { matchRoutes, MemoryRouter, Navigate, Outlet, useLocation, useNavigate, useRoutes, type RouteObject } from "react-router";
import { StrictMode, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { SIMULATED_WALLET_PAGES } from "@evimed/domain";

// The shell's auth gate and the lazily loaded pages are not what this is
// about; what is, is where every address people have bookmarked ends up
// (2026-09-16 review, D5).
vi.mock("./layout/AppShell", () => ({ AppShell: () => <Outlet /> }));

// `/app/runs?run=<id>` is resolved through the ledger, which is a request; the
// lookup is stubbed so this file stays about addresses.
const findRunSession = vi.fn<(runId: string) => Promise<{ kind: "found"; sessionId: string } | { kind: "missing" } | { kind: "unreadable" }>>();
vi.mock("@/lib/runLocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runLocation")>()),
  findRunSession: (runId: string) => findRunSession(runId),
}));

const { routes } = await import("./router");
const api = await import("@/lib/apiClient");

function Landed() {
  const location = useLocation();
  const navigate = useNavigate();
  return <>
    <p data-testid="landed">{`${location.pathname}${location.search}`}</p>
    <p data-testid="return-to">{(location.state as { returnTo?: string } | null)?.returnTo ?? ""}</p>
    <button onClick={() => navigate(-1)}>Back</button>
  </>;
}

/** The real route table, with every page that is not itself a redirect or
 *  the 404 replaced by a probe that says where the browser ended up. */
function probed(list: RouteObject[]): RouteObject[] {
  return list.map((route) => {
    const element = route.element as ReactElement | undefined;
    const type = element?.type as { name?: string } | string | undefined;
    const keep = element?.type === Navigate || (typeof type === "function" && ["RootEntry", "ChatRedirect", "RunRedirect", "MemoryMapRedirect", "EvimedCollectionsRedirect", "NotFound", "Outlet"].includes((type as { name: string }).name));
    const replaced = route.children ? <Outlet /> : keep ? element : <Landed />;
    return route.children
      ? { ...route, element: replaced, children: probed(route.children) } as RouteObject
      : { ...route, element: replaced } as RouteObject;
  });
}

// `useRoutes` inside a `MemoryRouter` rather than `createMemoryRouter`: a data
// router builds a fetch `Request` with an AbortSignal jsdom's does not satisfy.
function Table() {
  return useRoutes(probed(routes));
}

function landOn(path: string) {
  render(<MemoryRouter initialEntries={[path]}><Table /></MemoryRouter>);
}

describe("EviMed beta entry", () => {
  it("exchanges the platform session once before replacing the entry, even if Science already has a session", async () => {
    let confirm!: () => void;
    const exchange = vi.spyOn(api, "loginEvimedWeb").mockReturnValue(new Promise<void>(done => { confirm = done; }));
    const existing = vi.spyOn(api, "fetchWebMe").mockImplementation(() => { throw new Error("Do not select the existing Science session"); });
    try {
      render(<StrictMode><MemoryRouter initialEntries={["/app/files", "/#evimed-beta"]} initialIndex={1}><Table /></MemoryRouter></StrictMode>);
      expect(screen.getByRole("status")).toHaveTextContent("正在验证 EviMed 账号");
      expect(screen.queryByTestId("landed")).toBeNull();
      expect(exchange).toHaveBeenCalledTimes(1);
      await act(async () => confirm());
      expect(await screen.findByTestId("landed")).toHaveTextContent("/app/home");
      await userEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(await screen.findByTestId("landed")).toHaveTextContent("/app/files");
      expect(existing).not.toHaveBeenCalled();
    } finally {
      exchange.mockRestore();
      existing.mockRestore();
    }
  });

  it("holds the entry on failure and retries with the current platform cookie", async () => {
    const exchange = vi.spyOn(api, "loginEvimedWeb").mockRejectedValueOnce(new Error("expired")).mockResolvedValueOnce();
    try {
      landOn("/#evimed-beta");
      expect(await screen.findByRole("heading", { name: "暂时无法验证 EviMed 账号" })).toBeInTheDocument();
      expect(screen.queryByTestId("landed")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "重试" }));
      expect(await screen.findByTestId("landed")).toHaveTextContent("/app/home");
      expect(exchange).toHaveBeenCalledTimes(2);
    } finally { exchange.mockRestore(); }
  });

  it.each(["/", "/#evimed-beta-extra", "/?entry=evimed-beta"])("leaves an ordinary root link alone (%s)", async path => {
    const exchange = vi.spyOn(api, "loginEvimedWeb").mockResolvedValue();
    try {
      landOn(path);
      expect(await screen.findByTestId("landed")).toHaveTextContent("/app/home");
      expect(exchange).not.toHaveBeenCalled();
    } finally { exchange.mockRestore(); }
  });
});

describe("every address people already have still arrives", () => {
  it.each([
    ["/", "/app/home"],
    ["/app", "/app/home"],
    ["/live", "/app/chat"],
    ["/live/session-42", "/app/chat/session-42"],
    // The run ledger page was deleted on 2026-09-20; its addresses resolve to
    // the conversation the run happened in, or to the surface itself.
    ["/runs", "/app/chat"],
    ["/app/runs", "/app/chat"],
    ["/files", "/app/files"],
    ["/sources", "/app/files?tab=sources"],
    // The computational notebook was deleted on 2026-09-19; its addresses
    // land on the files it sat beside.
    ["/notebooks", "/app/files"],
    ["/memory", "/app/memory"],
    ["/agents", "/app/home"],
    ["/settings", "/app/account?tab=appearance"],
    ["/app/sources", "/app/files?tab=sources"],
    ["/app/notebooks", "/app/files"],
    ["/app/capsules", "/app/memory/overview"],
    // 科研工具 and the plugin market were retired on 2026-11-08: their addresses land on the assistant and on what is added.
    ["/app/capabilities", "/app/home"],
    ["/app/extensions", "/app/extensions/installed"],
    ["/app/extensions/installed", "/app/extensions/installed"],
    // 「记忆地图」 was a tab of its own until 2026-10-27: it is part of 总览 now, and an old address goes there with what it can carry over.
    ["/app/memory/map", "/app/memory/overview"],
    ["/app/memory/map?view=graph", "/app/memory/overview?explore=graph"],
    ["/app/memory/map?view=topics&project=prj_1&q=%E7%96%B3&open=record%3Aa1", "/app/memory/overview?explore=topics&project=prj_1&q=%E7%96%B3&open=record%3Aa1"],
    ["/app/memory/map?view=time&focus=memory%3Aa1&part=you", "/app/memory/overview"],
    ["/app/memory/map?view=activity&look=1&range=90d", "/app/memory/overview?look=1&range=90d"],
    ["/app/settings", "/app/account?tab=appearance"],
    // 运维 left 设置 for a page of its own (`AccountPage` sends the section's old address, `?tab=ops`, there: its own test).
    ["/app/ops", "/app/ops"],
    ["/app/chat/session-7", "/app/chat/session-7"],
    ["/app/inbox", "/app/inbox"],
    // 知识库: the list with its scope, type and search in the address, and one document on a page of its own, which
    // carries the list it was opened from, the tab and the page of its original.
    ["/app/files?scope=paper-1&kind=table&q=%E7%96%B3", "/app/files?scope=paper-1&kind=table&q=%E7%96%B3"],
    ["/app/files/src_1a2b?scope=shared&tab=original&page=5", "/app/files/src_1a2b?scope=shared&tab=original&page=5"],
    ["/app/files?view=collections&category=drugs&page=2", "/app/files?view=collections&category=drugs&page=2"],
    ["/app/collections", "/app/files?view=collections&category=literature"],
    ["/app/collections/guidelines?page=2&detail=record%2Bone", "/app/files?view=collections&category=guidelines&page=2&detail=record%2Bone"],
    ["/app/collections/drugs?page=3&q=discard&language=en", "/app/files?view=collections&category=drugs&page=3"],
    ["/app/collections/trials", "/app/files?view=collections&category=literature"],
    // 前沿动态 and one of its events, with the view in the address (a daily
    // notification links to `?view=daily&day=…`).
    ["/app/frontier", "/app/frontier"],
    ["/app/frontier/zone-matching-demo?tab=rules", "/app/frontier?view=zones&scope=recommended"],
    ["/app/frontier?view=daily&day=2026-09-21", "/app/frontier?view=daily&day=2026-09-21"],
    ["/app/frontier/events/ev1", "/app/frontier/events/ev1"],
    // Source compatibility entries resolve explicit associations inside EvidenceZoneEntry.
    ["/app/evidence-zone", "/app/evidence-zone"],
    ["/app/evidence-zone?zone=provider-1&cardId=card-2&cardType=academic", "/app/evidence-zone?zone=provider-1&cardId=card-2&cardType=academic"],
    ["/app/frontier/zones/native-1", "/app/frontier/zones/native-1"],
    // 虚拟临床研究: the module's home, one study (总览 or a named tab).
    ["/app/virtual-research", "/app/virtual-research"],
    ["/app/virtual-research/std_1", "/app/virtual-research/std_1"],
    ["/app/virtual-research/std_1/population", "/app/virtual-research/std_1/population"],
    // A study package is read on the study's own address, never at a route of
    // its own.
    ["/app/virtual-research/std_1?package=exp_2", "/app/virtual-research/std_1?package=exp_2"],
    // 循证 GEO: the projects, one project (概览 or a named tab), one answer.
    ["/app/geo", "/app/geo"],
    ["/app/geo/geo_1", "/app/geo/geo_1"],
    ["/app/geo/geo_1/diagnosis", "/app/geo/geo_1/diagnosis"],
    ["/app/geo/geo_1/answers/snap_1", "/app/geo/geo_1/answers/snap_1"],
    // 设置, and the simulated wallet's commerce pages under it: where the
    // control plane's commerce links point on a deployment whose wallet is simulated.
    ["/app/account?tab=usage", "/app/account?tab=usage"],
    ...Object.values(SIMULATED_WALLET_PAGES).map((path): [string, string] => [path, path]),
  ])("%s lands on %s", async (from, to) => {
    landOn(from);
    expect(await screen.findByTestId("landed")).toHaveTextContent(new RegExp(`^${to.replace(/[?]/g, "\\?")}$`));
  });

  it("an address that never existed says so rather than landing somewhere", async () => {
    landOn("/app/no-such-page");
    expect(await screen.findByText("页面不存在")).toBeInTheDocument();
    expect(screen.queryByTestId("landed")).toBeNull();
  });

  // What a Feishu card, a pushed notice and an old bookmark carry is a run id.
  it("opens a link that names a run in the conversation that run happened in", async () => {
    findRunSession.mockResolvedValue({ kind: "found", sessionId: "ses_7" });
    landOn("/app/runs?run=run_1");
    expect(await screen.findByTestId("landed")).toHaveTextContent("/app/chat/ses_7");
    expect(findRunSession).toHaveBeenCalledWith("run_1");
  });

  // UX-11: a missing run and an unreadable ledger are told apart, and neither lands on an empty conversation.
  it("says 「找不到这次运行」 with a way on for a run nothing can be found for", async () => {
    findRunSession.mockResolvedValue({ kind: "missing" });
    landOn("/app/runs?run=run_gone");
    expect(await screen.findByText("找不到这次运行")).toBeInTheDocument();
    expect(screen.getByText("它可能已被删除或属于其他账号")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "新建对话" })).toHaveAttribute("href", "/app/chat");
    expect(screen.queryByTestId("landed")).toBeNull();
  });

  it("says 「这次运行的记录暂时读不到」 with 重试 when the ledger could not be read, and retries", async () => {
    findRunSession.mockResolvedValueOnce({ kind: "unreadable" });
    landOn("/app/runs?run=run_1");
    expect(await screen.findByText("这次运行的记录暂时读不到")).toBeInTheDocument();
    expect(screen.queryByTestId("landed")).toBeNull();
    findRunSession.mockResolvedValueOnce({ kind: "found", sessionId: "ses_9" });
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("landed")).toHaveTextContent("/app/chat/ses_9");
  });
});

describe("知识库's addresses", () => {
  it("has the list and one document on one route, /app/files/:sourceId?, so choosing a document never remounts the list", () => {
    const leaf = (path: string) => matchRoutes(routes, path)?.at(-1);
    expect(leaf("/app/files")?.route.path).toBe("files/:sourceId?");
    expect(leaf("/app/files/src_1a2b")?.route.path).toBe("files/:sourceId?");
    expect(leaf("/app/files/open")?.route.path).toBe("files/open");
    expect(leaf("/app/files/src_1a2b")?.params).toEqual({ sourceId: "src_1a2b" });
    // An id with a slash in it is not a second path segment.
    expect(leaf("/app/files/a/b")?.route.path).toBe("*");
  });

  it("replaces a bookmarked collection reader while preserving its safe source", async () => {
    const origin = "/app/frontier?view=hot#latest";
    render(<MemoryRouter initialEntries={["/app/home", {
      pathname: "/app/collections/guidelines", search: "?page=2&detail=record-one", state: { returnTo: origin },
    }]} initialIndex={1}><Table /></MemoryRouter>);
    expect(await screen.findByTestId("landed")).toHaveTextContent("/app/files?view=collections&category=guidelines&page=2&detail=record-one");
    expect(screen.getByTestId("return-to")).toHaveTextContent(origin);
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("landed")).toHaveTextContent(/^\/app\/home$/);
  });

  it.each(["https://example.org/outside", "//example.org/outside", "/app/../outside"])("drops an unsafe collection return origin: %s", async (returnTo) => {
    render(<MemoryRouter initialEntries={[{ pathname: "/app/collections/drugs", search: "?detail=record-one", state: { returnTo } }]}><Table /></MemoryRouter>);
    expect(await screen.findByTestId("landed")).toHaveTextContent("/app/files?view=collections&category=drugs&detail=record-one");
    expect(screen.getByTestId("return-to")).toBeEmptyDOMElement();
  });
});

describe("虚拟临床研究's addresses", () => {
  /** The leaf route an address resolves to, and its parameters. */
  function leaf(path: string) {
    const matches = matchRoutes(routes, path) ?? [];
    const last = matches.at(-1);
    return { path: last?.route.path, params: last?.params ?? {} };
  }

  it("names a study's tab in the address, and 总览 when none is named", () => {
    expect(leaf("/app/virtual-research")).toMatchObject({ path: "virtual-research" });
    expect(leaf("/app/virtual-research/std_1")).toMatchObject({ path: "virtual-research/:studyId/:tab?", params: { studyId: "std_1" } });
    expect(leaf("/app/virtual-research/std_1").params.tab).toBeUndefined();
    expect(leaf("/app/virtual-research/std_1/trial")).toMatchObject({
      path: "virtual-research/:studyId/:tab?",
      params: { studyId: "std_1", tab: "trial" },
    });
  });

  it("loads each page as its own chunk", () => {
    const pages = ["virtual-research", "virtual-research/std_1/overview"].map((path) => {
      const found = (matchRoutes(routes, `/app/${path}`) ?? []).at(-1);
      return (found?.route.element as ReactElement | undefined)?.type as { $$typeof?: symbol } | undefined;
    });
    for (const type of pages) expect(String(type?.$$typeof)).toBe("Symbol(react.lazy)");
  });
});

describe("循证 GEO's addresses", () => {
  /** The routes an address resolves to, outermost first, and its parameters. */
  function chain(path: string) {
    const matches = matchRoutes(routes, path) ?? [];
    return { paths: matches.map((match) => match.route.path), index: matches.at(-1)?.route.index === true, params: matches.at(-1)?.params ?? {} };
  }

  it("makes a project one layout over its tabs: 概览 when none is named, a tab by its name in the address", () => {
    expect(chain("/app/geo").paths.at(-1)).toBe("geo");
    // The project is a layout route; the tab is its child, so the band above the tabs is one component for all eight.
    expect(chain("/app/geo/geo_1")).toMatchObject({ paths: expect.arrayContaining(["geo/:geoId"]), index: true, params: { geoId: "geo_1" } });
    expect(chain("/app/geo/geo_1").params.tab).toBeUndefined();
    expect(chain("/app/geo/geo_1/sources")).toMatchObject({ paths: ["/app", undefined, "geo/:geoId", ":tab"], params: { geoId: "geo_1", tab: "sources" } });
    expect(chain("/app/geo/geo_1/evidence").params).toMatchObject({ tab: "evidence" });
  });

  it("addresses a GEO conversation under the same authorized project layout", () => {
    expect(chain("/app/geo/geo_1/chat/ses_1")).toMatchObject({
      paths: ["/app", undefined, "geo/:geoId", "chat/:sessionId?"],
      params: { geoId: "geo_1", sessionId: "ses_1" },
    });
    expect(chain("/app/geo/geo_1/chat").params.tab).toBeUndefined();
  });

  it("opens one answer inside the project's layout, not as a tab called 「answers」", () => {
    expect(chain("/app/geo/geo_1/answers/snap_9")).toMatchObject({
      paths: ["/app", undefined, "geo/:geoId", "answers/:snapshotId"],
      params: { geoId: "geo_1", snapshotId: "snap_9" },
    });
  });

  it("loads the layout and the answer each as its own chunk", () => {
    const element = (path: string) => {
      const matches = matchRoutes(routes, path) ?? [];
      return matches.map((match) => (match.route.element as ReactElement | null | undefined)?.type as { $$typeof?: symbol } | undefined);
    };
    const layout = element("/app/geo/g")[2];
    expect(String(layout?.$$typeof)).toBe("Symbol(react.lazy)");
    const answer = element("/app/geo/g/answers/s")[3];
    expect(String(answer?.$$typeof)).toBe("Symbol(react.lazy)");
    expect(String(element("/app/geo")[2]?.$$typeof)).toBe("Symbol(react.lazy)");
  });
});

describe("the simulated wallet's addresses", () => {
  /** The leaf route an address resolves to, and its parameters. */
  function leaf(path: string) {
    const last = (matchRoutes(routes, path) ?? []).at(-1);
    return { route: last?.route, params: last?.params ?? {} };
  }

  // The addresses are the domain's (`SIMULATED_WALLET_PAGES`): the control plane
  // serves them as commerce links, so a page it names must be a page here.
  it("opens every page the domain names on the one wallet route, by the page's own name", () => {
    const pages = Object.entries(SIMULATED_WALLET_PAGES);
    expect(pages.map(([name]) => name).sort()).toEqual(["orders", "recharge"]);
    for (const [name, path] of pages) {
      const found = leaf(path);
      expect(found.route?.path, path).toBe("account/simulated/:page");
      expect(found.params.page, path).toBe(name);
    }
  });

  it("loads the page as its own chunk, and leaves 设置 at its own address", () => {
    const type = (leaf(SIMULATED_WALLET_PAGES.recharge).route?.element as ReactElement | undefined)?.type as { $$typeof?: symbol } | undefined;
    expect(String(type?.$$typeof)).toBe("Symbol(react.lazy)");
    expect(leaf("/app/account").route?.path).toBe("account");
  });
});
