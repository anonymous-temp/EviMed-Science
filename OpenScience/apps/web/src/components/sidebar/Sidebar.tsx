import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  Brain,
  FolderTree,
  Layers,
  Newspaper,
  Orbit,
  PanelLeft,
  Puzzle,
  Radar,
  Search,
  Settings,
  SquarePen,
  Telescope,
  UserRound,
  UsersRound,
  Wrench,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { DESTINATIONS, NAV_GROUPS, destinationLabel, type DestinationId, type NavGroupId } from "@/lib/navigationVocabulary";
import { rereadFeatures, useMeFeature } from "@/lib/meFeature";
import { Button } from "@/components/ui/Button";
import { fetchWebMe } from "@/lib/apiClient";
import { SIDEBAR_MAX, SIDEBAR_MIN, useUiStore } from "@/lib/store";
import { SIDEBAR_SEARCH_REQUESTED } from "@/lib/sidebarLayout";
import { SIDEBAR_CATEGORIES, sidebarAccountInitials, sidebarCategoryForPath, type SidebarCategory } from "@/lib/sidebarNavigation";
import { InboxBell } from "@/components/sidebar/InboxBell";
import { SidebarConversations } from "@/components/sidebar/SidebarConversations";
import { useFrontierFeature } from "@/lib/frontierFeature";
import { memoryMapOffered } from "@/lib/memoryMapFeature";
import { useGeoFeature } from "@/lib/geoClient";
import { GeoWorkspaceNav, geoWorkspaceId } from "@/components/geo/GeoWorkspaceNav";
import { MemoryWorkspaceNav } from "@/components/memory/MemoryWorkspaceNav";
import { VcrWorkspaceNav } from "@/components/vcr/VcrWorkspaceNav";
import { useVcrFeature } from "@/lib/vcrClient";
import { useVcrFinishedToasts } from "@/components/vcr/useVcrFinishedToasts";
import { EviMedMark } from "@/components/brand/EviMedMark";
import { IconButton } from "@/components/ui/IconButton";
import { sidebarRowClasses, sidebarIconSlot } from "./sidebarRow";

/** Dragging the divider below this pointer x collapses the sidebar; dragging
 *  back past it re-expands. Sits below SIDEBAR_MIN so there is a clear "snap". */
const COLLAPSE_BELOW = 140;
const accountMenuFrame = "fixed bottom-2 left-[calc(var(--sidebar-rail-width,4rem)+0.25rem)] z-drawer max-h-[calc(100dvh-1rem)] w-56 overflow-y-auto overscroll-contain rounded-panel border border-border bg-surface shadow-e2";

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
}

/**
 * Component: Sidebar; owner: H; rules: DS08, DS21.6, DESIGN.md component adoption.
 * Anatomy: Brand, workbench destinations, project browser and account utilities.
 * Variants: Resizable desktop column and the shell's mobile overlay drawer.
 * States: Feature-gated destinations, current route, collapsed and actively resizing.
 * Hit area: Shared navigation rows and labelled account utility icons; the divider resizes the column.
 * Keyboard: Native links, shared icon controls and an arrow-key window splitter; collapsed contents are inert.
 * Long content: Destination labels truncate within the saved width; account identity retains its full text in the document.
 * Theme: Existing surface, text and current-navigation tokens.
 * Responsive: The shell owns mobile closure and destination focus; the sidebar never pushes narrow content aside.
 * Verification: Sidebar tests cover destinations, feature gates, current routes, resizing and collapse; live mobile focus remains shell acceptance.
 *
 * Workbench destinations, optional frontier/VCR/GEO modules, and the account footer.
 *
 * It was ten here and two in the footer, with no grouping and no hierarchy, and
 * three of the ten were the same body of material seen three ways while two
 * more differed by one word (2026-09-15 walk, C1/C3/C5/C8). Resource pages that
 * are views of one thing became tabs on that thing; the inbox became a footer
 * utility, because one notification does not earn a permanent row. 「运行记录」
 * left on 2026-09-20: it was the ledger's view of the same conversations the
 * tree below already lists, under a third name for them.
 *
 * No 「快速跳转」 above them (removed 2026-09-22): a Ctrl K palette over five
 * rows that are always on screen was a second way to reach the same five
 * places, and neither ChatGPT, Claude nor Gemini opens one for navigation.
 *
 * This is the only navigation in the product. The kernel's own left column,
 * which used to sit beside it inside the conversation frame, is occupied by
 * nothing in the hosted composition — two navigations for one workbench is what
 * made the conversation page read as three shells.
 */
const ICONS: Partial<Record<DestinationId, React.ReactNode>> = {
  home: <SquarePen size={16} aria-hidden="true" />,
  frontier: <Newspaper size={16} aria-hidden="true" />,
  search: <Search size={16} aria-hidden="true" />,
  evidenceCards: <Layers size={16} aria-hidden="true" />,
  extensions: <Puzzle size={16} aria-hidden="true" />,
  activeResearch: <Telescope size={16} aria-hidden="true" />,
  vcr: <UsersRound size={16} aria-hidden="true" />,
  geo: <Radar size={16} aria-hidden="true" />,
  files: <FolderTree size={16} aria-hidden="true" />,
  memory: <Brain size={16} aria-hidden="true" />,
  autopilot: <Orbit size={16} aria-hidden="true" />,
};

/** A row of the column, as the vocabulary names it (`DESTINATIONS`). */
interface SidebarRow extends NavItem { id: DestinationId; group: NavGroupId; match: string }

/**
 * The rows, one per grouped destination of the vocabulary and in its order. 「前沿动态」, 「医学检索」, 「虚拟临床研究」 and 「循证 GEO」 are
 * there only where `/api/me` offers the module to this account: a row that led to 「还没有开放」 would be a destination that is not one.
 */
const ROWS: readonly SidebarRow[] = DESTINATIONS.flatMap((entry) => (entry.group
  ? [{ id: entry.id, to: entry.to, label: entry.label, icon: ICONS[entry.id], group: entry.group, match: entry.match ?? entry.to }] : []));
const FRONTIER_NAV = ROWS.find((row) => row.id === "frontier")!;
const VCR_NAV = ROWS.find((row) => row.id === "vcr")!;
const GEO_NAV = ROWS.find((row) => row.id === "geo")!;

/** The rows this account is offered, in the vocabulary's order. */
function navRows({ frontier, vcr, geo, search }: { frontier: boolean; vcr: boolean; geo: boolean; search: boolean }): SidebarRow[] {
  const offered: Partial<Record<DestinationId, boolean>> = { frontier, vcr, geo, search };
  return ROWS.filter((row) => offered[row.id] !== false);
}

/**
 * Which destination is current. The rows match by prefix, and a conversation is `/app/chat/:sessionId` whatever project it is in — which
 * made 「新对话」 current in a study's conversation, and in a GEO project's. A conversation in a module's project belongs to the module:
 * its row is the current one there (`projectModule` is only ever set where the account is offered the module, so no row is marked that
 * is not on screen).
 */
export function isCurrent(to: string, pathname: string, projectModule: "geo" | "vcr" | null): boolean {
  if (to === FRONTIER_NAV.to && pathname.startsWith("/app/evidence-zone")) return true;
  const chatting = pathname === "/app/home" || pathname.startsWith("/app/chat");
  if (to === "/app/home") return chatting && projectModule === null;
  if (to === VCR_NAV.to) return pathname.startsWith(to) || (chatting && projectModule === "vcr");
  if (to === GEO_NAV.to) return pathname.startsWith(to) || (chatting && projectModule === "geo");
  return pathname.startsWith(ROWS.find((row) => row.to === to)?.match ?? to);
}

/**
 * Anatomy: Brand header, grouped destinations and project tree in a scrollable body, account footer and resize divider.
 * Variants: Inset desktop column, category flyout, compact account flyout or narrow-screen overlay.
 * States: Feature availability, current destination, project module, account and transient resize state.
 * Hit area: Destination rows are links; footer controls and the divider retain their existing targets.
 * Keyboard: Native links and buttons; divider arrows resize, Home/End select limits and Enter collapses.
 * Long content: Navigation, conversations and account utilities flow together in one scrollable body.
 * Theme: Desktop surface with a rounded hairline edge; mobile surface-1, ink labels and NavItem selection.
 * Responsive: Resizable desktop width; overlay below lg; expanding a section moves every following section downward.
 * Verification: Sidebar.test.tsx covers routing, groups and controls. Browser geometry, native integration and real AT require separate checks.
 */
export function Sidebar({ presentation = "docked", previewOpen = false, pinnedAccountPreview = false, onCollapse, category }: {
  presentation?: "docked" | "flyout";
  previewOpen?: boolean;
  pinnedAccountPreview?: boolean;
  onCollapse?: () => void;
  category?: SidebarCategory;
} = {}) {
  const location = useLocation();
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchOpener = useRef<HTMLElement | null>(null);
  const closeConversationSearch = useCallback(() => setConversationSearchOpen(false), []);
  useEffect(() => {
    const open = (event: Event) => {
      searchOpener.current = event instanceof CustomEvent && event.detail instanceof HTMLElement ? event.detail : searchButtonRef.current;
      setConversationSearchOpen(true);
    };
    window.addEventListener(SIDEBAR_SEARCH_REQUESTED, open);
    return () => window.removeEventListener(SIDEBAR_SEARCH_REQUESTED, open);
  }, []);
  const { sidebarCollapsed, sidebarWidth, setSidebarCollapsed, setSidebarWidth, toggleSidebar } = useUiStore();
  // While dragging, the live width lives here; the store (and localStorage)
  // are only written on pointer-up.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragging = dragWidth !== null;
  // Each module's offer in four states: `error` is "could not be read", which is said below with a way to read again — never drawn
  // as the module not being offered (UX-sidebar-off-vs-unread, E8 §23). The hooks read again by themselves after a failure.
  const frontierOffer = useFrontierFeature();
  const vcrOffer = useVcrFeature();
  const geoOffer = useGeoFeature();
  const searchOffer = useMeFeature("evimedSearch");
  const frontier = frontierOffer === "on";
  const vcr = vcrOffer === "on";
  // A computation the researcher asked for ends while they are elsewhere in the same study: a toast says so, with the way to the result.
  useVcrFinishedToasts(vcr);
  const geo = geoOffer === "on";
  const search = searchOffer === "on";
  const unreadOffers = [frontierOffer, vcrOffer, geoOffer, searchOffer].includes("error");
  const geoProjectId = geo ? geoWorkspaceId(location.pathname) : null;
  // The module the tab's project belongs to, told by the project list below (a study or a GEO project, a draft included).
  const [projectModule, setProjectModule] = useState<"geo" | "vcr" | null>(null);
  const [accountName, setAccountName] = useState("");
  // 运维 is the operators' console, on a page of its own since it left 设置 (R19): its entry is the one thing this footer holds
  // for an operator beside the gear.
  const [operator, setOperator] = useState(false);
  // The offers the nested directory of 记忆胶囊 follows, read from the same `/api/me` as the rest of this column.
  const [overviewOffered, setOverviewOffered] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchWebMe().then((me) => { if (live && me) { setAccountName(me.user.name); setOperator(me.operator === true); setOverviewOffered(memoryMapOffered(me)); } }).catch(() => {});
    return () => { live = false; };
  }, []);
  const rows = navRows({ frontier, vcr, geo, search });
  const settingsCurrent = location.pathname.startsWith("/app/account");

  const onDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragWidth(sidebarWidth);
  };

  const onDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const x = e.clientX - (e.currentTarget.closest("[data-sidebar]")?.getBoundingClientRect().left ?? 0);
    if (x < COLLAPSE_BELOW) {
      if (!sidebarCollapsed) setSidebarCollapsed(true);
      return;
    }
    if (sidebarCollapsed) setSidebarCollapsed(false);
    setDragWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, x)));
  };

  const onDividerPointerUp = () => {
    if (!dragging) return;
    setSidebarWidth(dragWidth);
    setDragWidth(null);
  };

  const flyout = presentation === "flyout";
  const accountFlyout = flyout && category === "account";
  const compactAccount = accountFlyout || pinnedAccountPreview;
  const width = dragWidth ?? sidebarWidth;
  const visible = flyout ? previewOpen : !sidebarCollapsed || dragging;

  return (
    // The landmark is the whole box — the column, the divider and all — so nothing of the sidebar sits outside it (axe `region` on every
    // page of the audit: the divider was a child of a plain box beside the `<aside>`). Collapsed, it is `inert`: the column is 0 wide
    // and clipped, not gone, and its 46 links and buttons were still tab stops the reader could not see (2026-10-07 audit B-02). While a
    // drag is in flight it stays live, because the drag may re-open it.
    <aside
      aria-label="侧栏"
      data-sidebar=""
      data-sidebar-presentation={presentation}
      data-sidebar-account-menu={accountFlyout ? "" : undefined}
      inert={!visible}
      className={cn(
        "shrink-0 overflow-hidden",
        // Below `lg` there is no room for a persistent column — at 390 px this
        // kept its full width and left the content a sliver (2026-09-16 walk,
        // U1). There it becomes an overlay drawer above the content, capped at
        // most of the viewport so it never pushes the page sideways; from `lg`
        // up it is the resizable column it has always been.
        flyout
          ? cn("flex flex-col transition-[opacity,transform] duration-fast ease-standard", accountFlyout
            ? accountMenuFrame
            : "fixed inset-y-1 left-[calc(var(--sidebar-rail-width,4rem)+0.25rem)] z-drawer rounded-panel border border-border bg-surface")
          : "relative h-full lg:m-1 lg:h-auto lg:self-stretch lg:rounded-panel lg:border lg:border-border lg:bg-surface max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-drawer max-lg:max-w-[85vw] max-lg:shadow-e2",
        flyout && !visible && "pointer-events-none invisible -translate-x-2 opacity-0",
        !flyout && !dragging && "transition-[width] duration-base ease-standard",
      )}
      style={accountFlyout ? undefined : { width: flyout || visible ? width : 0 }}
    >
      <div className={cn("flex min-h-0 max-w-full flex-col", !accountFlyout && "h-full", flyout ? "bg-surface" : "bg-surface-1 lg:bg-surface")} style={accountFlyout ? undefined : { width }}>
        <div className="shrink-0 px-4 py-2" hidden={accountFlyout}>
          <div className="flex min-h-control items-center gap-2">
            {category ? <span className="min-w-0 flex-1 truncate text-body font-semibold leading-6 text-text">{category === "recent" ? "EviMed Science" : SIDEBAR_CATEGORIES.find(item => item.id === category)?.label}</span> : <Link to="/app/home" aria-label="EviMed Science 首页" className="flex min-w-0 flex-1 items-center gap-1.5">
              {/* Preserve the full wordmark and collapse control at the minimum sidebar width. */}
              <EviMedMark className={cn("h-5 w-5 shrink-0", width < 220 && "hidden")} />
              <span className="whitespace-nowrap text-ui font-semibold text-text">EviMed Science</span>
            </Link>}
            {(!category || category === "recent") && <IconButton icon={Search} size="sm" ref={searchButtonRef}
              label="搜索项目与会话" onClick={() => window.dispatchEvent(new Event(SIDEBAR_SEARCH_REQUESTED))} />}
            {!flyout && <IconButton icon={PanelLeft} size="sm" label="收起侧边栏" title="收起侧边栏 (Ctrl+B)" onClick={onCollapse ?? toggleSidebar} />}
          </div>
        </div>

        {/* One flow and one scrollbar: expanding navigation pushes conversations and account utilities below it. */}
        <div data-sidebar-body="" className={cn("flex min-h-0 flex-col overflow-y-auto overscroll-contain", !accountFlyout && "flex-1")}>
        <div className="shrink-0 pb-3" hidden={category === "account" || category === "recent"}>
        <nav aria-label={category ? SIDEBAR_CATEGORIES.find(item => item.id === category)?.label : "工作台"} className="flex shrink-0 flex-col gap-0.5 px-2">
          {rows.map((item, index) => (
            <div key={item.to} hidden={Boolean(category && (item.to === "/app/home" || sidebarCategoryForPath(item.to) !== category))}>
            {/* A heading where the vocabulary's group changes: the same groups the rail's categories hold. */}
            {!category && rows[index - 1]?.group !== item.group && (
              <h2 className={cn("px-2 pb-1.5 text-caption text-text-3", index === 0 ? "pt-1" : "pt-4")}>{NAV_GROUPS[item.group]}</h2>
            )}
            <NavRow
              to={item.to}
              icon={item.icon}
              label={item.label}
              active={isCurrent(item.to, location.pathname, projectModule)}
              freshState={item.to === "/app/home" ? () => ({ globalEntry: crypto.randomUUID() }) : undefined}
            />
            {item.to === "/app/memory" && isCurrent(item.to, location.pathname, projectModule) && <MemoryWorkspaceNav overviewOffered={overviewOffered} />}
            {item.to === VCR_NAV.to && vcr && isCurrent(item.to, location.pathname, projectModule) && <VcrWorkspaceNav />}
            {item.to === GEO_NAV.to && geoProjectId && <GeoWorkspaceNav geoId={geoProjectId} />}
            </div>
          ))}
          {unreadOffers && <div role="status" data-sidebar-offers-unread="" className="flex flex-wrap items-center gap-x-2 px-2 pt-2 text-caption text-text-3">
            <span>部分入口暂时读不到</span>
            <Button variant="text" size="sm" onClick={rereadFeatures}>重新读取入口</Button>
          </div>}
        </nav>
        </div>

        {/* The projects and their conversations, in the kernel's own shape: every
          * project a group, its conversations inside, any of them one click
          * away and opened in place. It replaced a project dropdown here and a
          * list of the current project's recent work below the rows above. */}
        <div className={cn("shrink-0 pb-3 pt-1", !category && "border-t border-border")} hidden={Boolean(category && category !== "recent")}>
          {category === "recent" && <div className="px-2 pb-4"><NavRow to="/app/home" label={destinationLabel("home")} icon={ICONS.home}
            active={false} freshState={() => ({ globalEntry: crypto.randomUUID() })} /></div>}
          <SidebarConversations geoId={geoProjectId} geo={geo} vcr={vcr} onCurrentModule={setProjectModule} hideTitle={category === "recent"} recentOnly={category === "recent"}
            searchOpen={conversationSearchOpen} onSearchClose={closeConversationSearch} searchReturnFocusRef={searchOpener} />
        </div>

        {/* Account identity above its utilities keeps every action reachable at
          * the minimum width. The count of data sources without a credential used to
          * sit here — a standing fact about the deployment, not the reader's
          * work; 设置 → 数据源 lists what needs setting. */}
        <div data-sidebar-account-menu={pinnedAccountPreview ? "" : undefined}
          className={cn("shrink-0 px-2", compactAccount ? "py-2" : "pb-[max(1rem,env(safe-area-inset-bottom))]", pinnedAccountPreview && accountMenuFrame, !category && "border-t border-border pt-2")}
          hidden={Boolean(category && category !== "account" && !pinnedAccountPreview)}>
          <Link to="/app/membership" aria-label={accountName ? `${accountName}，打开会员中心` : "打开会员中心"}
            aria-current={location.pathname.startsWith("/app/membership") ? "page" : undefined}
            className={cn(sidebarRowClasses(location.pathname.startsWith("/app/membership")), compactAccount && "h-auto py-1.5")}>
            <span aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-full text-meta font-normal leading-none",
              compactAccount ? "size-8 bg-accent text-accent-fg" : "size-5 bg-surface-2 text-text-2")}>
              {sidebarAccountInitials(accountName) || <UserRound size={16} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate", compactAccount && "font-semibold")}>{accountName || "账户"}</span>
              {compactAccount && <span className="block text-caption text-text-3">会员中心</span>}
            </span>
          </Link>
          <div className={cn("mt-1 flex flex-col gap-0.5", compactAccount && "border-t border-border pt-1")}>
            <InboxBell />
            {operator && <NavRow to="/app/ops" icon={<Wrench size={16} aria-hidden="true" />} label={destinationLabel("ops")} active={location.pathname.startsWith("/app/ops")} />}
            <NavRow to="/app/account" icon={<Settings size={16} aria-hidden="true" />} label={destinationLabel("settings")} active={settingsCurrent} />
          </div>
        </div>
        </div>
      </div>

      {/* Drag divider: resize within [SIDEBAR_MIN, SIDEBAR_MAX]; dragging far
          left snaps the sidebar closed. Kept mounted while collapsed so an
          in-flight drag (pointer capture) can re-open it. A focusable
          separator (WAI-ARIA window splitter): ←/→ by 16 px, Home/End to the
          limits, Enter collapses — a width a mouse can set, a keyboard can. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- a focusable separator is the WAI-ARIA window-splitter widget, which these rules do not model. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧边栏宽度"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={Math.round(width)}
        hidden={flyout}
        tabIndex={sidebarCollapsed || flyout ? -1 : 0}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 64 : 16;
          const next = event.key === "ArrowLeft" ? sidebarWidth - step
            : event.key === "ArrowRight" ? sidebarWidth + step
              : event.key === "Home" ? SIDEBAR_MIN
                : event.key === "End" ? SIDEBAR_MAX
                  : null;
          if (event.key === "Enter") {
            event.preventDefault();
            toggleSidebar();
            return;
          }
          if (next == null) return;
          event.preventDefault();
          setSidebarWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, next)));
        }}
        onPointerDown={onDividerPointerDown}
        onPointerMove={onDividerPointerMove}
        onPointerUp={onDividerPointerUp}
        onPointerCancel={onDividerPointerUp}
        className={cn(
          "group absolute inset-y-0 right-0 z-sticky w-[5px] cursor-col-resize outline-none",
          sidebarCollapsed && !dragging && "pointer-events-none",
        )}
      >
        <div
          className={cn(
            "absolute inset-y-0 right-0 w-[2px] rounded-full transition-colors",
            dragging ? "bg-focus" : "bg-transparent group-hover:bg-strong group-focus-visible:bg-focus",
          )}
        />
      </div>
    </aside>
  );
}

/**
 * One destination.
 *
 * A link, not a button: middle-click, open-in-new-tab and copy-address are what
 * people expect of navigation and a `<button>` has none of them, and assistive
 * technology gets `aria-current` for free (2026-09-16 review, U10). `active` is
 * still passed in rather than read from `NavLink`'s own matcher, because the
 * rows match by prefix — `/app/chat/:sessionId` is still 「新对话」.
 */
function NavRow({
  to,
  icon,
  label,
  active = false,
  freshState,
}: {
  to: string;
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  /**
   * Router state minted at the moment of the click, not at render.
   *
   * 「新对话」 carries a `runtimeUiIntent` that must differ on every activation —
   * two clicks in a row are two requests for a new session, and a value read
   * once at render would make the second one a repeat of the first. Computed
   * here rather than passed as `state` for exactly that reason.
   */
  freshState?: () => unknown;
}) {
  const navigate = useNavigate();
  return (
    <Link
      data-sidebar-destination=""
      to={to}
      onClick={freshState ? (event) => {
        // A modified click is the browser's to handle — that is the whole
        // point of this being a link.
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(to, { state: freshState() });
      } : undefined}
      aria-current={active ? "page" : undefined}
      className={sidebarRowClasses(active)}
    >
      <span className={cn(sidebarIconSlot, active ? "text-accent" : "text-text-2")}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </Link>
  );
}
