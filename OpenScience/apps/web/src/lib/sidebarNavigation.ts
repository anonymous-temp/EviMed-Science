export type SidebarCategory = "recent" | "workbench" | "research" | "knowledge" | "memory" | "automation" | "account";

export const SIDEBAR_CATEGORIES: ReadonlyArray<{ id: SidebarCategory; label: string }> = [
  { id: "workbench", label: "工作台" },
  { id: "research", label: "研究" },
  { id: "knowledge", label: "知识库" },
  { id: "memory", label: "记忆胶囊" },
  { id: "automation", label: "自动化" },
  { id: "account", label: "账户" },
];

/** The rail and its account menu show the same initials. */
export function sidebarAccountInitials(displayName: string): string {
  const name = displayName.trim();
  const words = name.split(/\s+/u);
  if (words.length > 1) {
    return (Array.from(words[0])[0] + Array.from(words[words.length - 1])[0]).toLocaleUpperCase();
  }
  return Array.from(name).slice(0, /^[a-z]/i.test(name) ? 2 : 1).join("").toLocaleUpperCase();
}

/** Route ownership chooses the initial category; pointer exploration does not change the route. */
export function sidebarCategoryForPath(pathname: string): SidebarCategory {
  if (/^\/app\/(capabilities|active-research|virtual-research|geo)(\/|$)/.test(pathname)) return "research";
  if (/^\/app\/files(\/|$)/.test(pathname)) return "knowledge";
  if (/^\/app\/memory(\/|$)/.test(pathname)) return "memory";
  if (/^\/app\/(autopilot)(\/|$)/.test(pathname)) return "automation";
  if (/^\/app\/chat(\/|$)/.test(pathname)) return "recent";
  if (/^\/app\/(account|settings|membership|inbox|ops)(\/|$)/.test(pathname)) return "account";
  return "workbench";
}
