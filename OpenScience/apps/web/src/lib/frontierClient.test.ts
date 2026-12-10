import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebApiError } from "./apiClient";
import {
  addFrontierFollow,
  fetchFrontierOpsTags,
  fetchFrontierTag,
  fetchFrontierNotificationSwitch,
  setFrontierNotificationSwitch,
  fetchFrontierDaily,
  fetchFrontierWeekly,
  fetchFrontierEvent,
  fetchFrontierItem,
  fetchFrontierForYou,
  fetchFrontierHot,
  fetchFrontierHotBoard,
  fetchFrontierSources,
  fetchFrontierDigestSwitch,
  fetchFrontierStatus,
  frontierAbsence,
  frontierErrorMessage,
  frontierItemGone,
  frontierOffered,
  hideFrontierItem,
  listFrontierDailies,
  listFrontierFollows,
  listFrontierItems,
  listFrontierTags,
  operateFrontierItem,
  parseFacts,
  parseFrontierItem,
  parseFrontierItemDetail,
  parseFrontierEditorDiagnostics,
  saveFrontierItemToLibrary,
  setFrontierDigestSwitch,
  starFrontierItem,
  undoFrontierTagChange,
} from "./frontierClient";
import { rawFrontierItem as rawItem } from "@/components/frontier/__fixtures__/frontierItems";

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
const requested = () => fetchMock.mock.calls.map(([input, init]) => ({ url: String(input), method: init?.method ?? "GET" }));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("the items list", () => {
  it("asks with every filter named and the page size bounded", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { items: [rawItem()], nextCursor: "c2", version: 41, mode: "keyword" } }));
    const page = await listFrontierItems({
      view: "all", lane: "safety", province: "JS", specialties: ["pharmacy", "oncology"], tag: "hcc", evidence: "rct", unread: true, window: "7d", q: " 司美格鲁肽 ", starred: true, cursor: "c1", limit: 500,
    });
    const url = new URL(requested()[0].url, "http://localhost");
    expect(url.pathname).toBe("/api/frontier/items");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      view: "all", by: "timeline", lane: "safety", province: "JS", specialty: "pharmacy,oncology", tag: "hcc", evidence: "rct", unread: "1", window: "7d", q: "司美格鲁肽", starred: "1", cursor: "c1", limit: "50",
    });
    expect(page).toMatchObject({ nextCursor: "c2", version: "41", mode: "keyword", restarted: false });
    expect(page.items).toHaveLength(1);
  });

  it("omits unrestricted province and preserves a province search's explicit sort", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { items: [], nextCursor: null } }));
    await listFrontierItems({ view: "all", province: "", q: "通知" });
    await listFrontierItems({ view: "all", province: "BT", q: "通知", sort: "time" });
    const [unrestricted, provincial] = requested().map((call) => new URL(call.url, "http://localhost").searchParams);
    expect(unrestricted.has("province")).toBe(false);
    expect(unrestricted.has("sort")).toBe(false);
    expect(provincial.get("province")).toBe("BT");
    expect(provincial.get("sort")).toBe("time");
  });

  it("reads the list id and each item's slot the server served (contract C); an older server's page has neither", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { items: [{ ...rawItem({ id: "a1" }), slot: "editorial" }, { ...rawItem({ id: "a2" }), slot: null }],
      nextCursor: null, version: 3, mode: "list", listId: "0f8fad5b-d9cb-469f-a165-70867728950e" } }));
    const page = await listFrontierItems({ view: "selected" });
    expect(page.listId).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(page.slots).toEqual({ a1: "editorial", a2: null });
    fetchMock.mockResolvedValue(reply(200, { data: { items: [rawItem()], nextCursor: null, version: 3, mode: "list" } }));
    expect((await listFrontierItems({ view: "selected" })).listId).toBeNull();
  });

  it("starts over from page one when the cursor has gone stale, and says it did", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(400, { error: "The cursor no longer matches.", code: "invalid_cursor" }))
      .mockResolvedValueOnce(reply(200, { data: { items: [rawItem()], nextCursor: null, version: 42, mode: "list" } }));
    const page = await listFrontierItems({ view: "selected", province: "JS", cursor: "stale" });
    expect(page.restarted).toBe(true);
    expect(page.items).toHaveLength(1);
    const [first, second] = requested().map((call) => new URL(call.url, "http://localhost").searchParams);
    expect(first.get("cursor")).toBe("stale");
    expect(second.has("cursor")).toBe(false);
    expect(first.get("province")).toBe("JS");
    expect(second.get("province")).toBe("JS");
  });

  it("does not hide an invalid cursor on page one: there is nothing to restart from", async () => {
    fetchMock.mockResolvedValue(reply(400, { error: "bad", code: "invalid_cursor" }));
    await expect(listFrontierItems({ view: "selected" })).rejects.toBeInstanceOf(WebApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("a search whose words matched nothing", () => {
  it("is read as related, and a list or a matching search is not", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(200, { data: { items: [rawItem()], nextCursor: null, version: 1, mode: "hybrid", related: true } }))
      .mockResolvedValueOnce(reply(200, { data: { items: [rawItem()], nextCursor: null, version: 1, mode: "keyword", related: false } }))
      .mockResolvedValueOnce(reply(200, { data: { items: [rawItem()], nextCursor: null, version: 1, mode: "list" } }));
    expect((await listFrontierItems({ q: "没有这个词" })).related).toBe(true);
    expect((await listFrontierItems({ q: "司美格鲁肽" })).related).toBe(false);
    expect((await listFrontierItems({})).related).toBe(false);
  });
});

describe("an item that is gone", () => {
  it("is told from a failed read by its code, and its words do not ask for a refresh", () => {
    const gone = new WebApiError("No such item.", { status: 404, code: "frontier_item_not_found" });
    expect(frontierItemGone(gone)).toBe(true);
    expect(frontierItemGone(new WebApiError("off", { status: 404, code: "frontier_not_enabled" }))).toBe(false);
    expect(frontierItemGone(new WebApiError("down", { status: 502 }))).toBe(false);
    expect(frontierItemGone(new Error("network"))).toBe(false);
    expect(frontierErrorMessage(gone)).toBe("这条动态已不再提供。");
  });
});

describe("reading an item", () => {
  it("retains known publisher provinces on feed and detail items", async () => {
    const source = { id: "js-nhc", name: "江苏省卫生健康委员会" };
    const item = rawItem({ source: { ...source, province: "JS", provinceLabel: "江苏" } });
    fetchMock.mockResolvedValue(reply(200, { data: { item } }));
    expect((await fetchFrontierItem("js-notice")).source).toMatchObject({ province: "JS", provinceLabel: "江苏" });
    expect(parseFrontierItem(item)?.source).toMatchObject({ province: "JS", provinceLabel: "江苏" });
    expect(parseFrontierItem(rawItem({ source: { ...source, province: "ZZ", provinceLabel: "江苏" } }))?.source)
      .toMatchObject({ province: null, provinceLabel: null });
    expect(parseFrontierItem(rawItem({ source }))?.source).not.toHaveProperty("province");
  });

  it("keeps only the fields a card renders: the editorial total, never a dimension's number or a model name", () => {
    const item = parseFrontierItem(rawItem({ score: 86, scoreBand: "high" }))!;
    expect([item.score, item.scoreBand]).toEqual([86, "high"]);
    const text = JSON.stringify(item);
    expect(text).not.toMatch(/scoreTotal|"scores"|87|29|deepseek/i);
    expect(item.levels).toEqual({ authority: "high", impact: "high", novelty: "medium", relevance: "low" });
  });

  it("reads a score only as a whole 0–100 with a known band, and never on a safety alert", () => {
    expect([parseFrontierItem(rawItem())!.score, parseFrontierItem(rawItem())!.scoreBand]).toEqual([null, null]);
    expect(parseFrontierItem(rawItem({ score: 64.4, scoreBand: "medium" }))).toMatchObject({ score: 64, scoreBand: "medium" });
    expect(parseFrontierItem(rawItem({ score: 140, scoreBand: "high" }))).toMatchObject({ score: null, scoreBand: null });
    expect(parseFrontierItem(rawItem({ score: "80", scoreBand: "gold" }))).toMatchObject({ score: null, scoreBand: null });
    expect(parseFrontierItem(rawItem({ score: 90, scoreBand: "high", safetyAlert: true }))).toMatchObject({ score: null, scoreBand: null });
  });

  it("counts the other institutions from the server, and a server that sends no count named them all", () => {
    const mentions = [{ sourceId: "mhra", sourceName: "英国 MHRA", url: "https://mhra.example.org/1" }];
    expect(parseFrontierItem(rawItem({ alsoReportedBy: mentions, alsoReportedCount: 7 }))!.alsoReportedCount).toBe(7);
    expect(parseFrontierItem(rawItem({ alsoReportedBy: mentions }))!.alsoReportedCount).toBe(1);
    expect(parseFrontierItem(rawItem())!.alsoReportedCount).toBe(0);
  });

  it("drops an item without a readable link, and never keeps a script link", () => {
    expect(parseFrontierItem(rawItem({ url: "javascript:alert(1)" }))).toBeNull();
    expect(parseFrontierItem(rawItem({ url: "/relative/path" }))).toBeNull();
    const item = parseFrontierItem(rawItem({ openAccess: { status: "gold", pdfUrl: "javascript:alert(1)" }, source: { id: "x", name: "X", homepage: "data:text/html,hi" } }))!;
    expect(item.openAccess).toEqual({ status: "gold", pdfUrl: null });
    expect(item.source.homepage).toBeNull();
  });

  it("reads whether the source's content is the platform's own, and only a true says so", () => {
    expect(parseFrontierItem(rawItem({ source: { id: "evimed-evidence", name: "EviMed 证据中心", platformProduced: true } }))!.source.platformProduced).toBe(true);
    for (const value of [false, "true", 1, null, undefined]) {
      expect(parseFrontierItem(rawItem({ source: { id: "nejm", name: "NEJM", platformProduced: value } }))!.source.platformProduced).toBe(false);
    }
    expect(parseFrontierItem(rawItem({ source: { id: "nejm", name: "NEJM" } }))!.source.platformProduced).toBe(false);
  });

  it("drops what a card cannot stand without, and fills words the server left out", () => {
    expect(parseFrontierItem(rawItem({ id: "" }))).toBeNull();
    expect(parseFrontierItem(rawItem({ source: { id: "x" } }))).toBeNull();
    expect(parseFrontierItem(rawItem({ timelineAt: "not a time", visibleAt: null, publishedAt: null }))).toBeNull();
    const item = parseFrontierItem(rawItem({
      flags: [{ key: "preprint" }, { key: "press-release", label: "企业新闻稿·数据未发表" }, { key: "made-up-flag" }],
      levels: { authority: "very-high", impact: 30 },
      datePrecision: "sometime",
    }))!;
    expect(item.flags).toEqual([
      { key: "preprint", label: "未经同行评议" },
      { key: "press-release", label: "企业新闻稿·数据未发表" },
    ]);
    expect(item.levels).toEqual({ authority: null, impact: null, novelty: null, relevance: null });
    expect(item.datePrecision).toBe("instant");
  });
});

describe("status", () => {
  it("reads versions as strings, so a number and its string are one version", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: {
      enabled: true, audience: "all", plugin: { state: "unreachable", lastPullAt: "2026-09-22T02:42:00.000Z" },
      lastPublishedAt: null, sources: { total: 753, enabled: 267, planned: 486 }, counts: { today: 40, selectedToday: 18 },
      personalization: "off", versions: { content: 12, hot: null, daily: 3 },
    } }));
    const status = await fetchFrontierStatus();
    expect(status.versions).toEqual({ content: "12", hot: null, daily: "3" });
    expect(status.sources.enabled).toBe(267);
    expect(status.plugin.state).toBe("unreachable");
  });

  it("reads what the deployment offers, and a server that does not say offers nothing", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { data: { personalization: "available",
      capabilities: { saveToLibrary: true, abstractZh: "yes", forYou: true, hot: true } } }));
    const status = await fetchFrontierStatus();
    expect(status.personalization).toBe("available");
    expect(status.capabilities).toEqual({ saveToLibrary: true, abstractZh: false, forYou: true, hot: true, daily: false });
    fetchMock.mockResolvedValueOnce(reply(200, { data: {} }));
    expect((await fetchFrontierStatus()).capabilities).toEqual({ saveToLibrary: false, abstractZh: false, forYou: false, hot: false, daily: false });
  });
});

describe("the safety rail and the knowledge base", () => {
  it("asks for safety alerts by their own filter, from every lane", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { items: [], nextCursor: null, version: 1, mode: "list" } }));
    await listFrontierItems({ view: "all", safety: true, window: "7d", limit: 50 });
    const params = new URL(requested()[0].url, "http://localhost").searchParams;
    expect(params.get("safety")).toBe("1");
    expect(params.has("lane")).toBe(false);
  });

  it("reads which copy was saved, and why a record stands where a PDF was expected", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { saved: { kind: "md", path: "knowledge-base/frontier/a.md", note: "开放获取全文暂时下载不了，先存了题录和链接。" } } }));
    await expect(saveFrontierItemToLibrary("item", "project")).resolves.toEqual({ kind: "md", path: "knowledge-base/frontier/a.md",
      note: "开放获取全文暂时下载不了，先存了题录和链接。" });
    expect(requested()[0]).toEqual({ url: expect.stringContaining("/api/frontier/items/item/save-to-library"), method: "POST" });
  });
});

describe("the daily's switch", () => {
  const preferences = { quietHours: { start: "22:00", end: "08:00" }, digestTime: "08:00",
    switches: { notify: true, question: true, review: true, frontier: true }, channels: ["in-app", "feishu"], revision: 4 };

  it("reads on unless the inbox says off, and a server that has not stored it reads as on", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { data: preferences }));
    await expect(fetchFrontierDigestSwitch()).resolves.toBe(true);
    fetchMock.mockResolvedValueOnce(reply(200, { data: { ...preferences, switches: { notify: true, question: true, review: true } } }));
    await expect(fetchFrontierDigestSwitch()).resolves.toBe(true);
    fetchMock.mockResolvedValueOnce(reply(200, { data: { ...preferences, switches: { ...preferences.switches, frontier: false } } }));
    await expect(fetchFrontierDigestSwitch()).resolves.toBe(false);
  });

  it("writes through the inbox's own route, with everything else as it was", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(200, { data: preferences }))
      .mockResolvedValueOnce(reply(200, { data: { ...preferences, switches: { ...preferences.switches, frontier: false }, revision: 5 } }));
    await expect(setFrontierDigestSwitch(false)).resolves.toBe(false);
    const [, patch] = fetchMock.mock.calls;
    expect(String(patch[0])).toContain("/api/inbox/preferences");
    expect(patch[1]?.method).toBe("PATCH");
    expect(JSON.parse(String(patch[1]?.body))).toEqual({ quietHours: preferences.quietHours, digestTime: "08:00",
      switches: { notify: true, question: true, review: true, frontier: false }, channels: ["in-app", "feishu"], expectedRevision: 4 });
  });
});

describe("the routes of the second wave", () => {
  it("answer null, not an error, where the route does not exist yet or the module is off", async () => {
    fetchMock.mockImplementation(async () => reply(404, { error: "Frontier route not found.", code: "not_found" }));
    await expect(fetchFrontierHot()).resolves.toBeNull();
    await expect(fetchFrontierForYou()).resolves.toBeNull();
    await expect(listFrontierDailies()).resolves.toBeNull();
    await expect(fetchFrontierDaily("2026-09-21")).resolves.toBeNull();
    await expect(saveFrontierItemToLibrary("item", "project")).resolves.toBeNull();
    fetchMock.mockImplementation(async () => reply(404, { error: "off", code: "frontier_not_enabled" }));
    await expect(fetchFrontierHot()).resolves.toBeNull();
  });

  it("read the daily archive with the schedule the server publishes by, and take no schedule that is not a clock and a zone", async () => {
    const day = { day: "2026-10-07", title: "头条", itemCount: 12, generatedAt: null };
    fetchMock.mockResolvedValueOnce(reply(200, { data: { dailies: [day], schedule: { time: "07:30", timeZone: "Asia/Shanghai" } } }));
    await expect(listFrontierDailies()).resolves.toEqual({ publication: null, dailies: [day], schedule: { time: "07:30", timeZone: "Asia/Shanghai" } });
    // A server that names none, or names something that is not a time of day, promises no time.
    fetchMock.mockResolvedValueOnce(reply(200, { data: { dailies: [day] } }));
    await expect(listFrontierDailies()).resolves.toEqual({ publication: null, dailies: [day], schedule: null });
    fetchMock.mockResolvedValueOnce(reply(200, { data: { dailies: [], schedule: { time: "7:30", timeZone: "Asia/Shanghai" } } }));
    await expect(listFrontierDailies()).resolves.toEqual({ publication: null, dailies: [], schedule: null });
    fetchMock.mockResolvedValueOnce(reply(200, { data: { dailies: [], schedule: { time: "24:10", timeZone: "UTC" } } }));
    await expect(listFrontierDailies()).resolves.toEqual({ publication: null, dailies: [], schedule: null });
  });

  it("still fail loudly on a real failure", async () => {
    fetchMock.mockResolvedValue(reply(500, { error: "boom", code: "internal_error" }));
    await expect(fetchFrontierHot()).rejects.toBeInstanceOf(WebApiError);
  });

  it("keeps an event's own 404 apart from a route that is missing", async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { error: "gone", code: "frontier_event_not_found" }));
    const missing = await fetchFrontierEvent("e1").catch((error: unknown) => error);
    expect(frontierAbsence(missing)).toBeNull();
    fetchMock.mockResolvedValueOnce(reply(404, { error: "no route", code: "not_found" }));
    expect(frontierAbsence(await fetchFrontierEvent("e1").catch((error: unknown) => error))).toBe("not-offered");
    fetchMock.mockResolvedValueOnce(reply(404, { error: "off", code: "frontier_not_enabled" }));
    expect(frontierAbsence(await fetchFrontierEvent("e1").catch((error: unknown) => error))).toBe("off");
  });

  it("reads a day or a week the server published no issue for as an empty day, and any other 404 as what it is", async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { error: "No issue for that date.", code: "frontier_daily_not_found" }));
    await expect(fetchFrontierDaily("2026-10-05")).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(reply(404, { error: "No issue for that date.", code: "frontier_weekly_not_found" }));
    await expect(fetchFrontierWeekly("2026-09-28")).resolves.toBeNull();
    // A daily's code is not a weekly's absence, and a failure stays a failure.
    fetchMock.mockResolvedValueOnce(reply(404, { error: "No issue for that date.", code: "frontier_weekly_not_found" }));
    await expect(fetchFrontierDaily("2026-10-05")).rejects.toBeInstanceOf(WebApiError);
    fetchMock.mockResolvedValueOnce(reply(500, { error: "boom", code: "internal_error" }));
    await expect(fetchFrontierDaily("2026-10-05")).rejects.toBeInstanceOf(WebApiError);
  });

  it("reads the hot list in rank order, each row with its shown heat, change, badge and trend", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { window: "current", takenAt: "2026-09-23T14:40:00.000Z", since: "2026-09-20T14:40:00.000Z", events: [
      { rank: 1, id: "ev1", title: "口服 PCSK9 抑制剂硬终点结果公布", latest: "企业公布定价", sourceCount72h: 6, reportCount: 9, primary: "paper",
        lastAt: "2026-09-22T06:00:00.000Z", firstAt: "2026-09-21T06:00:00.000Z", heat: 38, rankChange: 2, badge: "rising",
        trend: [{ at: "2026-09-22T14:40:00.000Z", heat: 20 }, { at: "not a time", heat: 30 }, { at: "2026-09-23T14:40:00.000Z", heat: 38 }], period: null },
      { id: "ev2", title: "医保目录初审名单公示", sourceCount72h: 9, reportCount: 11, primary: "official", heat: 12.7, rankChange: "new", badge: "爆", trend: null },
      { title: "no id" },
    ] } }));
    const events = await fetchFrontierHot();
    expect(events?.map((event) => [event.rank, event.id, event.primary, event.hasPrimary])).toEqual([[1, "ev1", "paper", true], [2, "ev2", "official", true]]);
    expect(events?.[0]).toMatchObject({ heat: 38, rankChange: 2, badge: "rising", firstAt: "2026-09-21T06:00:00.000Z", period: null,
      trend: [{ at: "2026-09-22T14:40:00.000Z", heat: 20 }, { at: "2026-09-23T14:40:00.000Z", heat: 38 }] });
    // A badge outside the two is not shown; no trend is 「暂无走势」.
    expect(events?.[1]).toMatchObject({ heat: 13, rankChange: "new", badge: null, trend: null });
    expect(requested()[0].url).toBe("/api/frontier/hot");
  });

  it("reads a week's ranking with the time it was taken and each row's period", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { window: "week", takenAt: "2026-09-23T14:41:00.000Z", since: "2026-09-16T14:41:00.000Z", events: [
      { rank: 1, id: "ev1", title: "司美格鲁肽心衰结果", sourceCount72h: 0, reportCount: 14, primary: null, hasPrimary: false, heat: null, rankChange: null,
        badge: null, trend: null, period: { institutions: 9, reports: 14, hoursOnList: 31, bestRank: 2 } },
    ] } }));
    const board = await fetchFrontierHotBoard("week");
    expect(requested()[0].url).toBe("/api/frontier/hot?window=week");
    expect(board).toMatchObject({ window: "week", takenAt: "2026-09-23T14:41:00.000Z", since: "2026-09-16T14:41:00.000Z" });
    expect(board?.events[0].period).toEqual({ institutions: 9, reports: 14, hoursOnList: 31, bestRank: 2 });
    expect(board?.events[0].heat).toBeNull();
  });

  it("reads the event page's side column: the heat, the first-hand material, the institutions by kind, the trend", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { event: { id: "ev1", title: "不饱和磷脂脂质体实现亲水药物超缓释", heat: 38, hasPrimary: true, primary: "paper",
      institutions72h: { total: 2, byType: [{ type: "journal", label: "期刊", count: 1 }, { type: "media", label: "媒体", count: 1 }, { type: "x", count: 1 }] },
      trend: [{ at: "2026-09-23T10:00:00.000Z", heat: 31 }, { at: "2026-09-23T11:00:00.000Z", heat: 38 }], items: [], related: [] } } }));
    const event = await fetchFrontierEvent("ev1");
    expect(event).toMatchObject({ heat: 38, hasPrimary: true, primary: "paper",
      institutions72h: { total: 2, byType: [{ type: "journal", label: "期刊", count: 1 }, { type: "media", label: "媒体", count: 1 }] } });
    expect(event.trend).toHaveLength(2);
    fetchMock.mockResolvedValue(reply(200, { data: { event: { id: "ev2", title: "旧服务器的事件", items: [], related: [] } } }));
    expect(await fetchFrontierEvent("ev2")).toMatchObject({ heat: null, hasPrimary: false, primary: null, institutions72h: { total: 0, byType: [] }, trend: null });
  });

  it("reads the zones an item belongs to: an id and a name each, once, three at most; none is an empty list", () => {
    const zones = [{ id: "z1", title: "GLP-1 受体激动剂减重" }, { id: "z1", title: "重复" }, { id: "z2", title: " 心血管结局 " }, { id: "", title: "无编号" }, { id: "z3" }, 7, { id: "z4", title: "第三个" }, { id: "z5", title: "第四个" }];
    expect(parseFrontierItemDetail(rawItem({ zones }))!.zones).toEqual([{ id: "z1", title: "GLP-1 受体激动剂减重" }, { id: "z2", title: "心血管结局" }, { id: "z4", title: "第三个" }]);
    expect(parseFrontierItemDetail(rawItem({}))!.zones).toEqual([]);
    expect(parseFrontierItemDetail(rawItem({ zones: "z1" }))!.zones).toEqual([]);
  });

  it("reads the questions of an item and of an event's first-hand report: three at most, short, each once; none is an empty list", async () => {
    const item = parseFrontierItemDetail(rawItem({ ask: ["这个结果适用于中国患者吗？", " 和标准治疗比差别在哪？ ", "这个结果适用于中国患者吗？", 7, "", "安全性数据有哪些？", "第四个问题？", "字".repeat(61)] }))!;
    expect(item.ask).toEqual(["这个结果适用于中国患者吗？", "和标准治疗比差别在哪？", "安全性数据有哪些？"]);
    expect(parseFrontierItemDetail(rawItem({}))!.ask).toEqual([]);
    expect(parseFrontierItemDetail(rawItem({ ask: "一个问题？" }))!.ask).toEqual([]);
    fetchMock.mockResolvedValue(reply(200, { data: { event: { id: "ev1", title: "事件", items: [], related: [],
      ask: { itemId: "a1b2c3d4e5f60718", title: "一手报告", questions: ["问题一？", "问题二？"], extra: 1 } } } }));
    expect((await fetchFrontierEvent("ev1")).ask).toEqual({ itemId: "a1b2c3d4e5f60718", title: "一手报告", questions: ["问题一？", "问题二？"] });
    for (const ask of [null, undefined, { itemId: "a1b2c3d4e5f60718", title: "T", questions: [] }, { title: "T", questions: ["问题？"] }, "text"]) {
      fetchMock.mockResolvedValue(reply(200, { data: { event: { id: "ev1", title: "事件", items: [], related: [], ask } } }));
      expect((await fetchFrontierEvent("ev1")).ask).toBeNull();
    }
  });

  it("reads the daily's header and footer: the items it shows, the minutes to read them, the issues on either side", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { daily: { day: "2026-09-23", sections: [], safety: [], markdown: "# 日报", itemCount: 52,
      readingMinutes: 9, previousDay: "2026-09-22", nextDay: null } } }));
    expect(await fetchFrontierDaily("2026-09-23")).toMatchObject({ itemCount: 52, readingMinutes: 9, previousDay: "2026-09-22", nextDay: null });
    fetchMock.mockResolvedValue(reply(200, { data: { daily: { day: "2026-09-21", sections: [], safety: [], markdown: "", itemCount: 3 } } }));
    expect(await fetchFrontierDaily("2026-09-21")).toMatchObject({ readingMinutes: 1, previousDay: null, nextDay: null });
  });

  it("reads the reader's own followed zones off an issue: their items and week categories, dropping what is not a zone with an item", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { daily: { day: "2026-09-23", sections: [], safety: [], markdown: "", followedZones: [
      { zoneId: "ez_1", slug: "glp1-weight", zoneTitle: "GLP-1 减重", entries: [
        { item: { ...rawItem({ id: "z1" }), slot: "personal" }, category: "guideline", categoryLabel: "指南与共识" },
        { item: rawItem({ id: "z2" }) },
        { item: { title: "not an item" }, category: "evidence" },
      ] },
      { zoneId: "ez_2", zoneTitle: "空专区", entries: [] },
      { zoneTitle: "no id", entries: [{ item: rawItem({ id: "z3" }) }] },
    ] } } }));
    const daily = await fetchFrontierDaily("2026-09-23");
    expect(daily?.followedZones).toHaveLength(1);
    expect(daily?.followedZones?.[0]).toMatchObject({ zoneId: "ez_1", slug: "glp1-weight", zoneTitle: "GLP-1 减重" });
    expect(daily?.followedZones?.[0].entries.map((entry) => [entry.item.id, entry.category, entry.categoryLabel])).toEqual([["z1", "guideline", "指南与共识"], ["z2", "evidence", ""]]);
    // The zone items are served in the issue's list, so a click on one is attributed.
    expect(daily?.slots).toMatchObject({ z1: "personal", z2: null });
    fetchMock.mockResolvedValue(reply(200, { data: { daily: { day: "2026-09-21", sections: [], safety: [], markdown: "" } } }));
    expect((await fetchFrontierDaily("2026-09-21"))?.followedZones).toEqual([]);
  });

  it("reads each reason's topic alone, what 「与我相关」 groups by", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { state: "available", basis: "vector", items: [
      { item: rawItem(), reason: { text: "因为你在做：SGLT2 抑制剂与心衰", topic: "SGLT2 抑制剂与心衰", memoryId: "m1" } },
      { item: rawItem({ id: "b2" }), reason: { text: "因为你关注：心内科临床", memoryId: "m2" } },
    ] } }));
    const forYou = await fetchFrontierForYou();
    expect(forYou?.items.map((entry) => entry.reason.topic)).toEqual(["SGLT2 抑制剂与心衰", null]);
    expect(forYou?.paused).toBe(false);
  });

  it("reads up to eight items, a question's reason with no memory, and a reader whose memory is off", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { state: "available", basis: "vector", items: Array.from({ length: 10 }, (_, index) => ({
      item: rawItem({ id: `fy${index}` }), reason: { text: "因为你问过：替尔泊肽与心衰", topic: "替尔泊肽与心衰", memoryId: null, source: "question" },
    })) } }));
    const forYou = await fetchFrontierForYou();
    expect(forYou?.items).toHaveLength(8);
    expect(forYou?.items[0].reason).toEqual({ text: "因为你问过：替尔泊肽与心衰", topic: "替尔泊肽与心衰", memoryId: null });
    fetchMock.mockResolvedValue(reply(200, { data: { state: "off", basis: null, paused: true, items: [] } }));
    expect(await fetchFrontierForYou()).toEqual({ state: "off", basis: null, paused: true, items: [], listId: null, onboarding: false });
  });

  it("reads what was served: the list id, each entry's slot, the onboarding flag; a slot it does not know is none", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { state: "available", basis: null, onboarding: true, listId: "0f8fad5b-d9cb-469f-a165-70867728950e", items: [
      { item: rawItem({ id: "fy1" }), reason: { text: "安全警示", topic: "安全警示" }, slot: "must-see", propensity: 1 },
      { item: rawItem({ id: "fy2" }), reason: { text: "精选", topic: "精选" }, slot: "sponsored" },
    ] } }));
    const forYou = await fetchFrontierForYou();
    expect([forYou?.listId, forYou?.onboarding]).toEqual(["0f8fad5b-d9cb-469f-a165-70867728950e", true]);
    expect(forYou?.items.map((entry) => entry.slot)).toEqual(["must-see", null]);
  });
});

describe("the sources list", () => {
  it("reads each feed with the institution a reader knows it by and its selected items of 30 days", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { sources: [
      { id: "openfda-drug-enforcement-api", name: "openFDA 药品召回（enforcement）API", displayName: "FDA", selected30d: 7 },
      { id: "nejm", name: "新英格兰医学杂志 NEJM" },
    ] } }));
    const listing = await fetchFrontierSources();
    expect(requested()).toEqual([{ url: "/api/frontier/sources", method: "GET" }]);
    expect(listing.sources.map((source) => [source.name, source.displayName, source.selected30d])).toEqual([
      ["openFDA 药品召回（enforcement）API", "FDA", 7], ["新英格兰医学杂志 NEJM", "新英格兰医学杂志 NEJM", 0],
    ]);
  });

  it("requests just the chosen province and carries its publisher labels", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { sources: [
      { id: "js-nhc", name: "江苏省卫生健康委员会", province: "JS", provinceLabel: "江苏" },
    ] } }));
    const listing = await fetchFrontierSources("JS");
    expect(requested()).toEqual([{ url: "/api/frontier/sources?province=JS", method: "GET" }]);
    expect(listing.sources).toMatchObject([{ id: "js-nhc", province: "JS", provinceLabel: "江苏" }]);
  });
});

describe("searching by time", () => {
  it("requests time order for dated feeds and explicit time searches", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { items: [], nextCursor: null, version: 1, mode: "keyword" } }));
    await listFrontierItems({ view: "all", q: "司美格鲁肽", sort: "time" });
    await listFrontierItems({ view: "all", q: "司美格鲁肽", sort: "relevance" });
    await listFrontierItems({ view: "all", sort: "time" });
    const sorts = requested().map((call) => new URL(call.url, "http://localhost").searchParams.get("sort"));
    expect(sorts).toEqual(["time", null, "time"]);
  });
});

describe("state changes", () => {
  it("post to the item's own action and read back the reader's state", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { state: { starred: true, hidden: false, read: true } } }));
    await expect(starFrontierItem("item/1")).resolves.toEqual({ starred: true, hidden: false, read: true });
    await hideFrontierItem("item/1");
    expect(requested()).toEqual([
      { url: "/api/frontier/items/item%2F1/star", method: "POST" },
      { url: "/api/frontier/items/item%2F1/hide", method: "POST" },
    ]);
  });

  it("send the reason of a hide when there is one, and nothing but an empty body when there is not", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { state: { starred: false, hidden: true, read: false } } }));
    await hideFrontierItem("item-1");
    await hideFrontierItem("item-1", "promotional");
    expect(fetchMock.mock.calls.map(([, init]) => init?.body)).toEqual(["{}", JSON.stringify({ reason: "promotional" })]);
  });
});

describe("whether the module is offered", () => {
  it("is off unless /api/me says so in so many words", () => {
    const me = { user: { id: "u", name: "u" }, project: { id: "p", name: "p" }, projects: [] };
    expect(frontierOffered(null)).toBe(false);
    expect(frontierOffered(me)).toBe(false);
    expect(frontierOffered({ ...me, features: { frontier: "yes" } } as never)).toBe(false);
    expect(frontierOffered({ ...me, features: { frontier: true } } as never)).toBe(true);
  });
});

describe("follows and operator actions", () => {
  it("reads a follow back from the envelope and posts exactly the declared fields", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { follow: { id: 7, kind: "specialty", key: "cardiology", label: "心血管", muted: false, createdAt: "x" } } }));
    await expect(addFrontierFollow({ kind: "specialty", key: "cardiology", label: "心血管" }))
      .resolves.toEqual({ id: "7", kind: "specialty", key: "cardiology", label: "心血管", muted: false });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ kind: "specialty", key: "cardiology", label: "心血管", muted: false });
    fetchMock.mockImplementation(async () => reply(200, { data: { follows: [{ id: "7", kind: "specialty", key: "cardiology", label: "心血管" }, { id: "8", kind: "unknown", key: "x" }] } }));
    await expect(listFrontierFollows()).resolves.toEqual([{ id: "7", kind: "specialty", key: "cardiology", label: "心血管", muted: false }]);
  });

  it("is not asked to follow typed words: the server answers those with a zone and no follow, so the kind is refused at compile time", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { follow: null, zone: { id: "ez_1" } } }));
    // @ts-expect-error a typed follow (kind "query") is a zone of the reader's own now, made through the zone editor
    await expect(addFrontierFollow({ kind: "query", key: "长新冠", label: "长新冠" })).rejects.toMatchObject({ status: 502 });
  });

  it("names the operator action in the path and sends the reason", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { item: { id: "a1" } } }));
    await operateFrontierItem("a1", "withdraw", "来源更正");
    expect(requested()).toEqual([{ url: "/api/frontier/ops/items/a1/withdraw", method: "POST" }]);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ reason: "来源更正" });
  });
});

describe("the card's facts on the wire", () => {
  it("keeps words, numbers, yes/no, lists and small records, and drops what a card cannot show", () => {
    expect(parseFacts({
      journal: "NEJM", impact_factor: 78.5, open: true, tags: ["a", "", 3, "b"], trial_facts: { phase: "PHASE3", nested: { x: 1 }, enrollment: 500 },
      "Bad Key": "x", empty: "  ", infinite: Number.POSITIVE_INFINITY, deep: [["x"]],
    })).toEqual({ journal: "NEJM", impact_factor: 78.5, open: true, tags: ["a", "b"], trial_facts: { phase: "PHASE3", enrollment: 500 } });
    expect(parseFacts(null)).toEqual({});
    expect(Object.keys(parseFacts(Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`key_${index}`, index])))).length).toBe(12);
  });
});



it("sends the owned follow as a scoped feed filter", async () => {
  fetchMock.mockResolvedValue(reply(200, { data: { items: [], nextCursor: null, version: 1, mode: "list" } }));
  await listFrontierItems({ view: "all", follow: "7" });
  expect(new URL(requested()[0].url, "http://localhost").searchParams.get("follow")).toBe("7");
});

it("weekly and safety settings preserve each other, quiet hours, channels and legacy defaults", async () => {
  const current = { quietHours: { start: "23:00", end: "07:00" }, digestTime: "09:30", channels: ["in-app", "feishu"], revision: 7,
    switches: { notify: true, question: true, review: true, frontier: false, frontierWeekly: false, frontierSafety: true } };
  fetchMock.mockResolvedValueOnce(reply(200, { data: { ...current, switches: { frontier: false } } }));
  await expect(fetchFrontierNotificationSwitch("frontierWeekly")).resolves.toBe(false);
  fetchMock.mockResolvedValueOnce(reply(200, { data: current })).mockResolvedValueOnce(reply(200, { data: { ...current, switches: { ...current.switches, frontierWeekly: true } } }));
  await expect(setFrontierNotificationSwitch("frontierWeekly", true)).resolves.toBe(true);
  expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual({ quietHours: current.quietHours, digestTime: current.digestTime, channels: current.channels,
    switches: { ...current.switches, frontierWeekly: true }, expectedRevision: 7 });
});


it("parses bounded editor diagnostics without arbitrary model or error content", () => {
  expect(parseFrontierEditorDiagnostics({})).toBeNull();
  const raw = { schemaVersion: 1, outcome: "title-only", attempts: 2, inputSha256: "a".repeat(64),
    editorVersion: "policy:v2", checkedAt: "2026-10-20T00:00:00Z", reason: "private error", answer: "private answer",
    fields: { title_zh: ["language", "private answer", "language"], summary_zh: ["number"] } };
  const parsed = parseFrontierItem(rawItem({ editorDiagnostics: raw }));
  expect(parsed?.editorDiagnostics).toEqual({ schemaVersion: 1, outcome: "title-only", attempts: 2,
    inputSha256: "a".repeat(64), editorVersion: "policy:v2", checkedAt: "2026-10-20T00:00:00Z", reason: null,
    fields: { title_zh: ["language"], summary_zh: ["number"] } });
  expect(JSON.stringify(parsed?.editorDiagnostics)).not.toContain("private");
});

describe("the reader's blocks (contract B)", () => {
  const full = () => rawItem({
    id: "x-post-1",
    channel: "x", platform: "x",
    author: { name: "Arena.ai", handle: "@arena", url: "https://x.com/arena", role: "organisation" },
    thumb: { id: "a".repeat(64), url: "https://tracker.example/a.png", width: 1200, height: 675, alt: "排行榜" },
    lead: "Arena 宣布模型登顶开源榜首。",
    reason: "可据此权衡 Agent 场景的性价比。",
    score: 74, scoreBand: "high",
    body: { zh: "第一段\n\n第二段", original: "First\n\nSecond", zhKind: "translation", complete: false },
    media: [
      { id: "a".repeat(64), url: "/api/frontier/media/aaa", width: 1200, height: 675, alt: "排行榜" },
      { id: "a".repeat(64), url: "/api/frontier/media/aaa" },
      { id: "../../etc/passwd" },
      { id: "b".repeat(64), width: -3, height: "x" },
    ],
    quoted: { author: { name: "DeepSeek", handle: "deepseek_ai" }, text: "Big news", translation: "重大消息", url: "javascript:alert(1)" },
    metrics: { likes: 12, reposts: null, replies: -1, views: 9000.4 },
    topics: [{ slug: "cardiology", name: "心血管", group: "specialty" }],
    tags: [{ slug: "eval", name: "#评测" }, { slug: "eval", name: "重复" }, { slug: "agent", name: "Agent" }, { name: "无 slug" }, "旧的字符串", { slug: "a b/c", name: "坏 slug" }, { slug: "deepseek", name: "DeepSeek" }, { slug: "llm", name: "大模型" }, { slug: "fifth", name: "第五个" }],
    scoreParts: { authority: 24, impact: 22, novelty: 14, relevance: 14 },
    sameEvent: { itemId: "selected-1", title: "精选收录的那一篇" },
    followups: { eventId: "ev1", more: true, rows: [
      { itemId: "f1", title: "后续报道", sourceName: "Arena", at: "2026-10-20T02:00:00Z", relation: "follows" },
      { itemId: "x-post-1", title: "自己", sourceName: "Arena", at: "2026-10-20T02:00:00Z", relation: "same-event" },
      { itemId: "f2", title: "没有时间", sourceName: "Arena", at: "not a time" },
      { itemId: "f3", title: "同事件", sourceName: "", at: "2026-10-19T02:00:00Z", relation: "planet" },
    ] },
  });

  it("reads every block of a full item, each field by field", () => {
    const item = parseFrontierItemDetail(full())!;
    expect(item.channel).toBe("x");
    expect(item.platform).toBe("x");
    expect(item.author).toEqual({ name: "Arena.ai", handle: "arena", url: "https://x.com/arena", role: "organisation" });
    expect(item.lead).toBe("Arena 宣布模型登顶开源榜首。");
    expect(item.reason).toBe("可据此权衡 Agent 场景的性价比。");
    expect(item.score).toBe(74);
    expect(item.body).toEqual({ zh: "第一段\n\n第二段", original: "First\n\nSecond", zhKind: "translation", complete: false, source: null });
    expect(item.quoted).toEqual({ author: { name: "DeepSeek", handle: "deepseek_ai" }, text: "Big news", translation: "重大消息", url: null });
    expect(item.metrics).toEqual({ likes: 12, reposts: null, replies: null, views: 9000 });
    // Tags are slug and name, each once, at most four; the older string tags and the retired topics are not read.
    expect(item.tags).toEqual([{ slug: "eval", name: "评测" }, { slug: "agent", name: "Agent" }, { slug: "deepseek", name: "DeepSeek" }, { slug: "llm", name: "大模型" }]);
    expect("topics" in item).toBe(false);
    expect(item.scoreParts).toEqual({ authority: 24, impact: 22, novelty: 14, relevance: 14 });
    expect(item.sameEvent).toEqual({ itemId: "selected-1", title: "精选收录的那一篇" });
    expect(item.followups).toEqual({ eventId: "ev1", more: true, rows: [
      { itemId: "f1", title: "后续报道", sourceName: "Arena", at: "2026-10-20T02:00:00Z", relation: "follows" },
      { itemId: "f3", title: "同事件", sourceName: "", at: "2026-10-19T02:00:00Z", relation: "same-event" },
    ] });
  });

  it("serves every image from this deployment's own proxy, by id, once — never from an address the response named", () => {
    const item = parseFrontierItemDetail(full())!;
    expect(item.media).toEqual([
      { id: "a".repeat(64), url: `/api/frontier/media/${"a".repeat(64)}`, width: 1200, height: 675, alt: "排行榜" },
      { id: "b".repeat(64), url: `/api/frontier/media/${"b".repeat(64)}`, width: null, height: null, alt: null },
    ]);
    expect(item.thumb?.url).toBe(`/api/frontier/media/${"a".repeat(64)}`);
  });

  it("leaves out what the server did not fill, and makes nothing up in its place", () => {
    const item = parseFrontierItemDetail(rawItem({ summary: "列表里的导读" }))!;
    expect(item).toMatchObject({
      lead: "列表里的导读", body: null, media: [], quoted: null, metrics: null, tags: [], scoreParts: null, sameEvent: null, followups: null,
      channel: null, platform: null, author: null, thumb: null,
    });
    // A body the server did not call incomplete is complete; a Chinese text with no kind is not called a translation.
    expect(parseFrontierItemDetail(rawItem({ body: { zh: "中文", original: null } }))!.body).toEqual({ zh: "中文", original: null, zhKind: null, complete: true, source: null });
    expect(parseFrontierItemDetail(rawItem({ body: { zh: " ", original: "" } }))!.body).toBeNull();
    // An outlet or a platform this build does not know is not shown under a made-up name.
    expect(parseFrontierItem(rawItem({ channel: "podcast", platform: "myspace", author: { handle: "nobody" } }))).toMatchObject({ channel: null, platform: null, author: null });
  });

  it("reads which text a body is, and nothing it does not name", () => {
    const source = (value: unknown) => parseFrontierItemDetail(rawItem({ body: { zh: "## 方法\n\n正文", original: null, zhKind: "original-zh", source: value } }))!.body!.source;
    expect(["body", "abstract", "excerpt"].map(source)).toEqual(["body", "abstract", "excerpt"]);
    expect([undefined, null, "full", "ABSTRACT", 3].map(source)).toEqual([null, null, null, null, null]);
    // The heading marker is the text's own: the client keeps it for the reader to set, and never strips or adds one.
    expect(parseFrontierItemDetail(rawItem({ body: { zh: "## 方法\n\n正文", source: "body" } }))!.body!.zh).toBe("## 方法\n\n正文");
  });

  it("does not point an item at itself as the one the occurrence selected", () => {
    expect(parseFrontierItemDetail(rawItem({ id: "self-1", sameEvent: { itemId: "self-1", title: "自己" } }))!.sameEvent).toBeNull();
  });

  it("reads the detail route through the same parser", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { item: full() } }));
    const item = await fetchFrontierItem("x-post-1");
    expect(requested()[0].url).toBe("/api/frontier/items/x-post-1");
    expect(item.followups?.rows).toHaveLength(2);
  });

  it("names a channel group in the list's query, and an event's order in the event's", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { items: [], nextCursor: null } }));
    await listFrontierItems({ view: "all", channel: "social" });
    expect(new URL(requested()[0].url, "http://localhost").searchParams.get("channel")).toBe("social");
    await listFrontierItems({ view: "all" });
    expect(new URL(requested()[1].url, "http://localhost").searchParams.has("channel")).toBe(false);
    fetchMock.mockImplementation(async () => reply(200, { data: { event: { id: "ev1", title: "事件", items: [], related: [] } } }));
    await fetchFrontierEvent("ev1", "asc");
    expect(requested()[2].url).toBe("/api/frontier/events/ev1?order=asc");
    await fetchFrontierEvent("ev1");
    expect(requested()[3].url).toBe("/api/frontier/events/ev1");
  });
});

describe("an item's specialties, tags and score parts (2026-10-23)", () => {
  it("reads a retired specialty as its successor or not at all, each once, at most two", () => {
    const item = parseFrontierItem(rawItem({ specialties: [{ key: "surgery-anesthesia", label: "外科与麻醉" }, { key: "geriatrics", label: "老年" }, "general-surgery", { key: "oncology" }, { key: "cardiology" }] }))!;
    expect(item.specialties).toEqual([{ key: "general-surgery", label: "普通外科" }, { key: "oncology", label: "肿瘤" }]);
  });

  it("reads the score's tier from the server, or from the fixed tiers, and its parts only when all four are within their maxima", () => {
    expect(parseFrontierItem(rawItem({ score: 86, scoreBand: undefined }))!.scoreBand).toBe("high");
    expect(parseFrontierItem(rawItem({ score: 72, scoreBand: undefined }))!.scoreBand).toBe("medium");
    expect(parseFrontierItem(rawItem({ score: 86, scoreParts: { authority: 31, impact: 25, novelty: 18, relevance: 12 } }))!.scoreParts).toBeNull();
    expect(parseFrontierItem(rawItem({ score: 86, scoreParts: { authority: 30, impact: 25, novelty: 18 } }))!.scoreParts).toBeNull();
    // A safety alert carries no score, and so no parts.
    expect(parseFrontierItem(rawItem({ safetyAlert: true, score: 90, scoreParts: { authority: 30, impact: 30, novelty: 15, relevance: 15 } }))).toMatchObject({ score: null, scoreParts: null, scoreBand: null });
  });

  it("reads 「可能改变实践」 as a reason or as nothing", () => {
    expect(parseFrontierItem(rawItem())!.practice).toBeNull();
    expect(parseFrontierItem(rawItem({ practice: { reason: " 国内首个获批 " } }))!.practice).toEqual({ reason: "国内首个获批" });
    for (const bad of [{ reason: "" }, { reason: "   " }, { reason: 7 }, {}, "yes", null, []]) expect(parseFrontierItem(rawItem({ practice: bad }))!.practice).toBeNull();
  });
});

describe("the tag tree", () => {
  it("asks for a specialty's popular tags and for the tags a search names", async () => {
    fetchMock.mockImplementation(async () => reply(200, { data: { tags: [{ slug: "hcc", name: "肝细胞癌", count: 34 }, { slug: "", name: "坏的" }, { slug: "nash", name: "#非酒精性脂肪肝", count: -1, specialties: ["gastroenterology", "geriatrics"] }] } }));
    expect(await listFrontierTags({ specialties: ["oncology", "gastroenterology"] })).toEqual([
      { slug: "hcc", name: "肝细胞癌", count: 34, specialties: [] },
      { slug: "nash", name: "非酒精性脂肪肝", count: 0, specialties: ["gastroenterology"] },
    ]);
    await listFrontierTags({ q: " 肝 ", limit: 8 });
    const [popular, search] = requested().map((call) => new URL(call.url, "http://localhost"));
    expect(popular.pathname).toBe("/api/frontier/tags");
    expect(Object.fromEntries(popular.searchParams)).toEqual({ specialty: "oncology,gastroenterology", limit: "24" });
    expect(Object.fromEntries(search.searchParams)).toEqual({ q: "肝", limit: "8" });
  });

  it("reads nothing where the server has no tag tree yet", async () => {
    fetchMock.mockImplementation(async () => reply(404, { error: "Not found.", code: "not_found" }));
    expect(await listFrontierTags({ q: "肝" })).toEqual([]);
    expect(await fetchFrontierTag("hcc")).toBeNull();
  });

  it("reads one tag, the one a merged slug became, and nothing for a tag that is not there", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { data: { tag: {
      slug: "hcc", name: "肝细胞癌", nameEn: "Hepatocellular Carcinoma", specialties: [{ key: "oncology", label: "肿瘤" }],
      broader: { slug: "liver-cancer", name: "肝癌" }, narrower: [], count30d: 34,
    }, mergedFrom: "liver-cell-cancer" } }));
    expect(await fetchFrontierTag("liver-cell-cancer")).toEqual({
      slug: "hcc", name: "肝细胞癌", nameEn: "Hepatocellular Carcinoma", specialties: [{ key: "oncology", label: "肿瘤" }],
      broader: { slug: "liver-cancer", name: "肝癌" }, narrower: [], count30d: 34, mergedFrom: "liver-cell-cancer",
    });
    fetchMock.mockResolvedValueOnce(reply(404, { error: "No such tag.", code: "frontier_tag_not_found" }));
    expect(await fetchFrontierTag("gone")).toBeNull();
  });

  it("follows a tag by its slug", async () => {
    fetchMock.mockResolvedValue(reply(200, { data: { follow: { id: "9", kind: "tag", key: "hcc", label: "肝细胞癌", muted: false } } }));
    expect(await addFrontierFollow({ kind: "tag", key: "hcc", label: "肝细胞癌" })).toEqual({ id: "9", kind: "tag", key: "hcc", label: "肝细胞癌", muted: false });
  });

  it("reads the operators' view of the tree, and takes a change back", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { data: {
      specialties: [{ key: "oncology", label: "肿瘤", tags: [{ slug: "hcc", name: "肝细胞癌", state: "active", count30d: 34, origin: "seed" }] }],
      candidates: [{ slug: "car-t", name: "CAR-T 细胞治疗", count30d: 5, sources30d: 3, firstSeen: "2026-10-20T02:00:00Z" }],
      changes: [{ id: 7, at: "2026-10-22T02:00:00Z", action: "merge", tag: { slug: "liver-cell-cancer", name: "肝细胞性肝癌" }, other: { slug: "hcc", name: "肝细胞癌" }, reason: "同义", undoable: true }],
    } }));
    const tree = await fetchFrontierOpsTags();
    expect(tree.specialties[0].tags[0]).toEqual({ slug: "hcc", name: "肝细胞癌", state: "active", count30d: 34, origin: "seed" });
    expect(tree.candidates).toEqual([{ slug: "car-t", name: "CAR-T 细胞治疗", count30d: 5, sources30d: 3, firstSeen: "2026-10-20T02:00:00Z" }]);
    expect(tree.changes[0]).toMatchObject({ id: "7", action: "merge", undoable: true, other: { slug: "hcc", name: "肝细胞癌" } });
    fetchMock.mockResolvedValueOnce(reply(200, { data: { ok: true } }));
    await undoFrontierTagChange("7");
    expect(requested().at(-1)).toEqual({ url: "/api/frontier/ops/tags/changes/7/undo", method: "POST" });
  });
});

describe("an item's genre and 「AI 要点」 (ct-write 2026-10-24)", () => {
  it("reads the server's genre, and code's own answer where a server sends none", async () => {
    const { parseFrontierItem } = await import("./frontierClient");
    const base = { id: "g1", titleRaw: "T", url: "https://example.com/1", source: { name: "S" }, timelineAt: "2026-10-24T00:00:00.000Z" };
    expect(parseFrontierItem({ ...base, genre: "policy", genreLabel: "政策法规" })).toMatchObject({ genre: "policy", genreLabel: "政策法规" });
    expect(parseFrontierItem({ ...base, genre: "made-up" })).toMatchObject({ genre: "news", genreLabel: "医学新闻" });
    expect(parseFrontierItem({ ...base, platform: "x" })).toMatchObject({ genre: "social", genreLabel: "社交动态" });
    expect(parseFrontierItem({ ...base, sourceType: "journal" })).toMatchObject({ genre: "paper", genreLabel: "研究论文" });
  });

  it("reads a brief field by field and drops what has no words", async () => {
    const { parseFrontierBrief } = await import("./frontierClient");
    expect(parseFrontierBrief(null)).toBeNull();
    expect(parseFrontierBrief({ genre: "paper", points: [{ key: "design", label: "设计" }] })).toBeNull();
    expect(parseFrontierBrief({ genre: "made-up", points: [{ key: "a", label: "A", text: "x" }] })).toBeNull();
    expect(parseFrontierBrief({ genre: "paper", points: [{ key: "design", label: "设计与对象", text: "随机试验。" }, { key: "results", label: "主要结果", items: ["一", 2, ""] }],
      quote: { label: "作者结论", text: "It works.", zh: "有效。" }, about: { publicId: "p1", title: "Original" } })).toEqual({
      genre: "paper",
      points: [{ key: "design", label: "设计与对象", text: "随机试验。", items: [] }, { key: "results", label: "主要结果", text: null, items: ["一"] }],
      quote: { label: "作者结论", text: "It works.", zh: "有效。" },
      about: { publicId: "p1", title: "Original" },
    });
  });
});

describe("a congress hub's counts (owner, 2026-10-27)", () => {
  const hub = (over: Record<string, unknown>) => ({
    congress: { id: "esmo-2026", code: "ESMO 2026", name: "欧洲肿瘤内科学会年会", nameEn: "ESMO", start: "2026-10-23", end: "2026-10-27", status: "ongoing" },
    days: [], listId: "l1", ...over,
  });

  it("reads what the congress holds and how many of them the days list", async () => {
    const { parseFrontierCongressHub } = await import("./frontierClient");
    expect(parseFrontierCongressHub(hub({ itemCount: 624, listedCount: 400 }))).toMatchObject({ itemCount: 624, listedCount: 400 });
  });

  it("takes the two as one number from a server that sends only the count, and never lists more than it holds", async () => {
    const { parseFrontierCongressHub } = await import("./frontierClient");
    expect(parseFrontierCongressHub(hub({ itemCount: 57 }))).toMatchObject({ itemCount: 57, listedCount: 57 });
    expect(parseFrontierCongressHub(hub({ itemCount: 5, listedCount: 9 }))).toMatchObject({ itemCount: 5, listedCount: 5 });
  });
});
