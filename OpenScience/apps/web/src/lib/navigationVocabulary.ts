/**
 * The navigation's vocabulary, as data (2026-12-11, information scent): one table of destinations — where it goes, what it is called and
 * which group it sits in — that the docked sidebar, its category flyouts and the rail all read. One destination has one label wherever it
 * is offered, one label names one destination, and a group is the same set of destinations in both navigations. Before this the docked
 * column said 「新对话」 and the recent-conversations flyout 「新聊天」 for the same page, 「工作台」 grouped different entries in the two
 * navigations, and 「技能与插件」 was in the rail only (E1 §D).
 *
 * Buttons are a verb and an object (「加载更早的导出」, 「重新读取入口」); a label that names no object (`VAGUE_LABELS`) is not a
 * destination's name.
 */
export type NavGroupId = "workbench" | "research" | "materials" | "automation";

/** The docked column's group headings, in order. The rail's categories hold the same destinations (`sidebarCategoryForPath`). */
export const NAV_GROUPS: Readonly<Record<NavGroupId, string>> = Object.freeze({
  workbench: "工作台",
  research: "研究",
  materials: "资料与记忆",
  automation: "自动化",
});

export type DestinationId =
  | "home" | "frontier" | "search" | "evidenceCards" | "extensions"
  | "activeResearch" | "vcr" | "geo"
  | "files" | "memory"
  | "autopilot"
  | "inbox" | "settings" | "membership" | "ops";

export interface Destination {
  id: DestinationId;
  /** Where a link to it goes. */
  to: string;
  /** The path prefix that makes it the current destination, when it is wider than `to`. */
  match?: string;
  label: string;
  /** Its group in the navigation; the account's own pages have none. */
  group: NavGroupId | null;
  /** Shown only where `/api/me` offers the module. */
  optional?: boolean;
}

/** Every destination of the navigation, in the order the docked column lists them. */
export const DESTINATIONS: readonly Destination[] = Object.freeze([
  { id: "home", to: "/app/home", label: "新对话", group: "workbench" },
  { id: "frontier", to: "/app/frontier", label: "前沿动态", group: "workbench", optional: true },
  { id: "search", to: "/app/search", label: "医学检索", group: "workbench", optional: true },
  { id: "evidenceCards", to: "/app/evidence-cards", label: "证据卡片", group: "workbench" },
  { id: "extensions", to: "/app/extensions/installed", match: "/app/extensions", label: "技能与插件", group: "workbench" },
  { id: "activeResearch", to: "/app/active-research", label: "主动科研", group: "research" },
  { id: "vcr", to: "/app/virtual-research", label: "虚拟临床研究", group: "research", optional: true },
  { id: "geo", to: "/app/geo", label: "循证 GEO", group: "research", optional: true },
  { id: "files", to: "/app/files", label: "知识库", group: "materials" },
  { id: "memory", to: "/app/memory", label: "记忆胶囊", group: "materials" },
  { id: "autopilot", to: "/app/autopilot", label: "定时任务", group: "automation" },
  { id: "inbox", to: "/app/inbox", label: "收件箱", group: null },
  { id: "settings", to: "/app/account", label: "设置", group: null },
  { id: "membership", to: "/app/membership", label: "会员中心", group: null },
  { id: "ops", to: "/app/ops", label: "运维", group: null },
] satisfies Destination[]);

const BY_ID = new Map(DESTINATIONS.map((entry) => [entry.id, entry]));

export function destination(id: DestinationId): Destination {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`unknown destination ${id}`);
  return found;
}

export function destinationLabel(id: DestinationId): string {
  return destination(id).label;
}

/** Labels that name no object: never a destination's or a button's whole name (a menu's accessible name 「更多操作」 says what it holds). */
export const VAGUE_LABELS: readonly string[] = Object.freeze(["更多", "服务", "解决方案", "管理", "操作", "查看", "打开", "添加", "详情", "其他", "AI 运行"]);
