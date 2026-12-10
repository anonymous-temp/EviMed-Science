import type { ReactNode } from "react";
import type { FrontierHotBoard, FrontierHotWindow } from "@/lib/frontierClient";
import type { PageActionPlan } from "@/components/layout/HeaderActions";
import type { ToolbarAction, ToolbarFilter, ToolbarProps, ToolbarSearch, ToolbarToken } from "@/components/ui/Toolbar";
import { feedFilters, tagToken, type ChosenTag, type FrontierFilterValue, type HotTags } from "./FrontierFilters";
import { hotWindowFilter } from "./FrontierHot";

import { FRONTIER_VIEWS, type PageView } from "./FrontierViews";
export { FRONTIER_VIEWS, FRONTIER_TITLES, frontierViewParams, type PageView } from "./FrontierViews";

/**
 * The page's own action: only 证据专区 has one, 「新建专区」 for a reader who may make a zone. It is the header's primary and not the
 * toolbar's (DESIGN.md 「页面结构」 rule 3): on a phone the toolbar is under the title, and the walk read it there as a second
 * primary below the header's row.
 */
export function frontierHeaderActions(view: PageView, onCreate: (() => void) | null): PageActionPlan | undefined {
  return view === "zones" && onCreate ? { primary: { id: "create-zone", label: "新建专区", onSelect: onCreate } } : undefined;
}

/** What the 关注 view has open: the ranked 与我相关, the whole of the follows, one follow (its id) or one followed zone. */
export type FollowChoice = { kind: "foryou" } | { kind: "all" } | { kind: "follow"; id: string } | { kind: "zone"; id: string };

/**
 * One set of control declarations for the workbench sidebar and the page's search header.
 * Feed dimensions, saved state and applied tags live in the sidebar's filter disclosure.
 * View-specific controls (ranking window, briefing period, tracking segment and zone scope)
 * become vertical secondary choices; specialty multi-selection and follow actions keep their
 * existing panels. The search and issue actions are rendered by the content header.
 * On phones the followed-content list is available through the same sidebar controls.
 */
export function frontierToolbar({
  view, onView, filters, onFilters, showWindow, searching, search, tag, hotTags, specialtyFollow, hot, following, issue, zones, track, onClear, onReset,
}: {
  view: PageView;
  onView: (view: PageView) => void;
  /** The feed's filter values and how they change (`FrontierFilters`). */
  filters: FrontierFilterValue;
  onFilters: (change: Partial<FrontierFilterValue>) => void;
  showWindow: boolean;
  searching: boolean;
  search: ToolbarSearch;
  /** The chosen tag, for its token and its 「关注」. */
  tag: ChosenTag | null;
  /** 专科's 热门标签. */
  hotTags: HotTags;
  /** A chosen specialty's 「关注」 in the panel. */
  specialtyFollow?: (key: string) => ToolbarAction | null;
  hot: {
    window: FrontierHotWindow;
    /** The ranking on screen, for the time it was taken. */
    board: FrontierHotBoard | null;
    /** Whether the server stamps its rankings, so that 本周 and 本月 mean something. */
    windows: boolean;
    onWindow: (window: FrontierHotWindow) => void;
  };
  /** The 关注 view: whether its list has filters to offer, the token of a narrowed follow, and the list of follows for a phone's sheet. */
  following: {
    feed: boolean;
    token: ToolbarToken | null;
    followList: ((close: () => void) => ReactNode) | undefined;
  };
  /** The issue on screen's own controls (`dailyControls`), for the 简报 tab. */
  issue: { filters: ToolbarFilter[]; actions: ReactNode };
  /** The directory's own controls (`zoneDirectoryControls`), for the 证据专区 tab. 「新建专区」 is the page's action (`frontierHeaderActions`). */
  zones: { filters: ToolbarFilter[]; summary: string | undefined };
  /** The 追踪 tab's controls (`trackControls`): its segment and the one filter of that segment. */
  track: { filters: ToolbarFilter[] };
  /** Lets go of the feed's filters and the search. */
  onClear: () => void;
  /** Lets go of the feed's filters, not the search (「筛选」's 「清除」 and the sheet's 「重置」). */
  onReset: () => void;
}): ToolbarProps {
  const feed = feedFilters({ value: filters, showWindow, searching, onChange: onFilters, hotTags, specialtyFollow });
  const chosenTag = tag ? [tagToken(tag, () => onFilters({ tag: "" }))] : [];
  let controls: ToolbarFilter[] = [];
  let navigation: NonNullable<ToolbarProps["navigation"]> = [];
  let tokens: ToolbarToken[] = [];
  let actions: ReactNode;
  let summary: string | undefined;
  let clearable = false;
  let sheetLead: ((close: () => void) => ReactNode) | undefined;
  switch (view) {
    case "selected":
    case "all":
      controls = feed;
      tokens = chosenTag;
      clearable = true;
      break;
    case "following":
      if (following.feed) {
        controls = feed;
        tokens = chosenTag;
        clearable = true;
      }
      if (following.token) tokens = [following.token, ...tokens];
      sheetLead = following.followList;
      break;
    case "hot":
      controls = hot.windows ? [{ ...hotWindowFilter({ window: hot.window, board: hot.board, onWindow: hot.onWindow }), pinned: true }] : [];
      break;
    case "daily":
    case "weekly":
      navigation = [
        { kind: "chips", label: "简报周期", pinned: true, options: [{ value: "daily", label: "日报" }, { value: "weekly", label: "周报" }], value: view, onChange: (next) => onView(next as PageView) },
        // Archive dates, months and section jumps are navigation, not pending feed conditions.
        ...issue.filters.filter((filter): filter is Extract<ToolbarFilter, { kind: "select" }> => filter.kind === "select"),
      ];
      actions = issue.actions;
      break;
    case "track":
      if (track.filters[0]?.kind === "chips") {
        navigation = [track.filters[0]];
        controls = track.filters.slice(1);
      } else controls = track.filters;
      break;
    case "zones":
      // The directory's destinations are places; zonePageNavigation adapts them to the shell's side menu.
      if (zones.filters[0]?.kind === "chips") {
        navigation = [zones.filters[0]];
        controls = zones.filters.slice(1);
      } else controls = zones.filters;
      summary = zones.summary;
      break;
    default:
      break;
  }
  return {
    label: "动态筛选与搜索",
    views: {
      label: "动态视图",
      items: FRONTIER_VIEWS,
      value: view === "weekly" ? "daily" : view,
      // The 简报 tab is the daily and the weekly: pressing it on the weekly stays there.
      onChange: (next) => { if (!(next === "daily" && view === "weekly")) onView(next as PageView); },
      panelId: "frontier-view",
    },
    filters: controls,
    controlsLayout: "grouped",
    navigation,
    tokens,
    sheetLead,
    onClear: clearable ? onClear : undefined,
    onReset: clearable ? onReset : undefined,
    search,
    summary,
    actions,
    oneRow: true,
    searchShortcut: true,
  };
}
