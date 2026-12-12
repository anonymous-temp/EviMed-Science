import { Link, useLocation } from "react-router";
import { Brain, Copy, FolderTree, Inbox, Layers, LayoutGrid, MessageSquare, Orbit, Puzzle, Search, Telescope, UserRound } from "lucide-react";
import { Fragment, useEffect, useState, type Ref } from "react";
import { EviMedMark } from "@/components/brand/EviMedMark";
import { IconButton, iconButtonClasses } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { fetchWebMe } from "@/lib/apiClient";
import { cn } from "@/lib/cn";
import { SIDEBAR_CATEGORIES, sidebarAccountInitials, sidebarCategoryForPath, type SidebarCategory } from "@/lib/sidebarNavigation";
import { destination } from "@/lib/navigationVocabulary";
import { useGeoFeature } from "@/lib/geoClient";
import { useVcrFeature } from "@/lib/vcrClient";

const CATEGORY_ICONS = { recent: MessageSquare, workbench: LayoutGrid, research: Telescope, knowledge: FolderTree, memory: Brain, automation: Orbit, account: UserRound };
// Category identity only: actions and current destinations retain the shared blue accent.
const CATEGORY_ICON_TONES: Record<SidebarCategory, string> = {
  recent: "text-accent", workbench: "text-accent", research: "text-category-research",
  knowledge: "text-category-resources", memory: "text-category-resources", automation: "text-category-work", account: "text-text-3",
};

function AccountAvatar() {
  const [name, setName] = useState("");
  useEffect(() => {
    let live = true;
    void fetchWebMe().then(me => { if (live) setName(me?.user.name.trim() ?? ""); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const initials = sidebarAccountInitials(name);
  return <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-accent text-meta leading-none text-accent-fg">
    {initials || <UserRound size={16} />}
  </span>;
}

/**
 * Component: SidebarRail; owner: H; rules: DS21 navigation and named controls.
 * Anatomy: Brand entry, direct work destinations and named category buttons; account anchors the bottom.
 * Variants: Compact icon rail across the desktop workspace; a labelled variant is available.
 * States: Direct destinations navigate; focus/hover reveals a category or the current module directory.
 * Hit area: Labelled rows have a 48px minimum height. Compact controls use the 36px icon-button target and coarse-pointer expansion.
 * Keyboard: Focus opens a category; ArrowRight enters its menu; native activation works on touch.
 * Long content: Compact controls show their names on hover or keyboard focus.
 * Theme: Neutral compact icons and shared focus, with category colors in the labelled variant.
 * Responsive: The host shows this only at desktop widths.
 * Verification: SidebarHoverHost.test.tsx; browser touch and AT remain manual checks.
 */
export function SidebarRail({ expandRef, category, expanded, onCategory, onDirect, compact = true, homeActive, onSearch }: {
  expandRef?: Ref<HTMLButtonElement>;
  category: SidebarCategory;
  expanded: boolean;
  compact?: boolean;
  homeActive?: boolean;
  onSearch: (opener: HTMLButtonElement) => void;
  onCategory: (category: SidebarCategory, origin: "pointer" | "focus" | "click") => void;
  onDirect: () => void;
}) {
  const { pathname } = useLocation();
  const isHome = homeActive ?? pathname === "/app/home";
  const isInbox = /^\/app\/inbox(?:\/|$)/.test(pathname);
  const geo = useGeoFeature();
  const vcr = useVcrFeature();
  // A module offer that could not be read keeps the category reachable: its flyout says so and reads again (UX-sidebar-off-vs-unread).
  const modulesAvailable = geo === "on" || vcr === "on" || geo === "error" || vcr === "error";
  const isExtensions = /^\/app\/extensions(?:\/|$)/.test(pathname);
  const isEvidenceCards = /^\/app\/evidence-cards(?:\/|$)/.test(pathname);
  const currentCategory = isHome || isInbox || isExtensions || isEvidenceCards ? undefined : sidebarCategoryForPath(pathname);
  // Named and placed by the navigation's one vocabulary (`DESTINATIONS`), as the docked column is: the same label and the same group.
  const directEntries = ([
    ["active-research", "activeResearch", Telescope], ["knowledge", "files", FolderTree], ["memory", "memory", Brain],
    ["evidence-cards", "evidenceCards", Layers], ["extensions", "extensions", Puzzle], ["automation", "autopilot", Orbit],
  ] as const).map(([id, destinationId, icon]) => {
    const entry = destination(destinationId);
    return { id, category: sidebarCategoryForPath(entry.to), label: entry.label, to: entry.to, icon };
  });
  return <nav aria-label="导航分类" data-sidebar-rail="" className={cn("flex h-full w-[var(--sidebar-rail-width,4rem)] shrink-0 flex-col items-center overflow-y-auto overscroll-contain", compact ? "p-2" : "gap-1 px-1.5 py-4")}>
    <Tooltip content="首页" kind="label"><Link to="/app/home" aria-label="EviMed Science 首页" data-sidebar-category="recent" data-rail-current={compact && isHome ? "true" : undefined} data-sidebar-return-focus={category === "recent" ? "" : undefined} aria-expanded={expanded && category === "recent"}
      onPointerEnter={event => { if (event.pointerType !== "touch") onCategory("recent", "pointer"); }}
      onFocus={() => onCategory("recent", "focus")} aria-current={isHome ? "location" : undefined} className={iconButtonClasses({ active: compact && isHome, className: compact ? "mb-4 rounded-card" : "mb-2" })}>
      <EviMedMark className="h-5 w-5" /></Link></Tooltip>
    {SIDEBAR_CATEGORIES.filter(item => item.id !== "knowledge" && item.id !== "memory" && (item.id !== "research" || Boolean(modulesAvailable))).map(item => {
      const Icon = compact && item.id === "workbench" ? Copy : CATEGORY_ICONS[item.id];
      const active = expanded && category === item.id;
      const isCurrent = currentCategory === item.id && !(item.id === "research" && /^\/app\/active-research(?:\/|$)/.test(pathname));
      return <Fragment key={item.id}>
        {item.id === "automation" && directEntries.map(entry => {
          const Icon = entry.icon;
          const current = entry.id === "extensions" ? isExtensions : pathname === entry.to || pathname.startsWith(`${entry.to}/`);
          // The current memory page can still expose its own directory; knowledge views live in the page header.
          const hasDirectory = current && entry.id === "memory";
          return <Tooltip key={entry.id} content={entry.label} kind="label"><Link to={entry.to} aria-label={entry.label}
            data-sidebar-category={hasDirectory ? entry.category : undefined} data-sidebar-direct="" data-rail-current={compact && current ? "true" : undefined}
            aria-current={current ? "page" : undefined} aria-expanded={hasDirectory ? expanded && category === entry.category : undefined}
            onPointerEnter={event => { if (event.pointerType !== "touch") { if (hasDirectory) onCategory(entry.category, "pointer"); else onDirect(); } }}
            onFocus={() => { if (hasDirectory) onCategory(entry.category, "focus"); else onDirect(); }}
            className={compact ? iconButtonClasses({ active: current, className: "mb-4 rounded-card" }) : cn("flex min-h-12 w-full shrink-0 flex-col items-center justify-center gap-1 rounded py-2 text-meta text-text-3 outline-none transition-colors hover:bg-surface-2 hover:text-text focus-visible:outline-focus", current && "bg-surface-2 text-text")}>
            <Icon size={20} className={compact ? undefined : CATEGORY_ICON_TONES[entry.category]} aria-hidden="true" />
            <span className={compact ? "sr-only" : undefined}>{entry.label}</span>
          </Link></Tooltip>;
        })}
        {compact && item.id === "account" && <>
          <span aria-hidden="true" className="my-3 h-px w-6 shrink-0 rounded-full bg-border" />
          <IconButton icon={Search} label="搜索项目与会话" onClick={event => onSearch(event.currentTarget)} className="mb-2 rounded-card" />
          <Tooltip content="收件箱" kind="label"><Link aria-label="收件箱" to="/app/inbox" data-rail-current={isInbox ? "true" : undefined} aria-current={isInbox ? "page" : undefined} className={iconButtonClasses({ active: isInbox, className: "mb-2 mt-auto rounded-card" })}>
            <Inbox size={20} aria-hidden="true" /></Link></Tooltip>
        </>}
        {item.id !== "automation" && <Tooltip content={item.label} kind="label"><button ref={category === item.id || (category === "recent" && item.id === "workbench") ? expandRef : undefined} type="button" data-sidebar-category={item.id} data-rail-current={compact && isCurrent ? "true" : undefined} data-sidebar-return-focus={category === item.id ? "" : undefined} aria-expanded={active}
        onPointerEnter={event => { if (event.pointerType !== "touch") onCategory(item.id, "pointer"); }}
        onFocus={() => onCategory(item.id, "focus")} onClick={() => onCategory(item.id, "click")}
        className={compact
          ? iconButtonClasses({ active: active || (!expanded && isCurrent), className: cn("rounded-card focus-visible:outline-focus", item.id !== "account" && "mb-4") })
          : cn("flex min-h-12 w-full shrink-0 flex-col items-center justify-center gap-1 rounded py-2 text-meta text-text-3 outline-none transition-colors hover:bg-surface-2 hover:text-text focus-visible:outline-focus",
            active && "bg-surface-2 text-text", item.id === "account" && "mt-auto")}>
        {compact && item.id === "account" ? <AccountAvatar /> : <Icon size={20} className={compact ? undefined : CATEGORY_ICON_TONES[item.id]} aria-hidden="true" />}
        <span className={compact ? "sr-only" : undefined}>{item.label}</span>
      </button></Tooltip>}</Fragment>;
    })}
  </nav>;
}
