import type { TabItem } from "@/components/ui/Tabs";

/**
 * What the page is showing. `weekly` is the 简报 tab's second period, `daily` its first. 与我相关 is the first entry of 关注
 * (`?view=following&follow=foryou`, owner 2026-10-25: 「那就是订阅关注吧」); an older `?view=foryou` opens it.
 */
export type PageView = "selected" | "hot" | "daily" | "all" | "following" | "weekly" | "zones" | "track";

/**
 * The peer views (owner, 2026-10-25): the three lists of items, which share 「筛选」, first — everyone's selection, everything, the
 * reader's own — then the ranking of events, the issues and the zones, each with its few controls.
 */
export const FRONTIER_VIEWS: readonly TabItem<PageView>[] = [
  { value: "selected", label: "精选" },
  { value: "all", label: "全部" },
  { value: "following", label: "关注" },
  { value: "hot", label: "热榜" },
  // 「大事记」, not 「追踪」: approvals, guideline releases and congresses as dated events — 「追踪」 sounded like 「关注」, the reader's own
  // follows, one tab to its left (2026-12-11, information scent).
  { value: "track", label: "大事记" },
  { value: "daily", label: "简报" },
  { value: "zones", label: "证据专区" },
];

/** One destination builder for ordinary navigation and modified-click links in the sidebar. */
export function frontierViewParams(params: URLSearchParams, view: PageView): URLSearchParams {
  const updated = new URLSearchParams(params);
  if (view === "selected") updated.delete("view"); else updated.set("view", view);
  for (const name of ["q", "day", "week", "window", "sort", "follow", "item", "scope", "zoneSpecialty", "request", "segment", "agency", "guidelineSpecialty", "libraryView", "rank", "classification", "factoryTopic", "factoryReview", "platformView", "standard", "platformZone", "catalogueKind"]) updated.delete(name);
  return updated;
}

/** The content heading names the selected destination; the module is already named in the workbench. */
export const FRONTIER_TITLES: Record<PageView, string> = {
  selected: "精选动态", all: "全部动态", following: "我的关注", hot: "动态热榜",
  track: "进展追踪", daily: "每日简报", weekly: "每周简报", zones: "证据专区",
};
