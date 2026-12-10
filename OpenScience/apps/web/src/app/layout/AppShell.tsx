import { UnsavedRouteGuard } from "./UnsavedRouteGuard";
import { Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { Loader2, PanelLeft } from "lucide-react";
import { cn } from "@/lib/cn";
import { isChatPath } from "@/lib/runLocation";
import { isMacPlatform } from "@/lib/platform";
import { isEmbeddedShell } from "@/app/layout/embed";
import { SessionFrameHost } from "@/app/layout/SessionFrameHost";
import { isComposingKey } from "@/lib/compositionKeys";
import { useRouteFocus } from "@/app/layout/routeFocus";
import { SidebarHoverHost } from "@/components/sidebar/SidebarHoverHost";
import { IconButton } from "@/components/ui/IconButton";
import { ShortcutHelp } from "@/components/ui/ShortcutHelp";
import { Toaster } from "@/components/ui/Toaster";
import { EvidenceCardMiniWindow } from "@/components/evidence-cards/EvidenceCardMiniWindow";
import { UserFeedbackWidget } from "@/components/feedback/UserFeedbackWidget";
import { useProjectStore } from "@/lib/projects";
import { SIDEBAR_DRAWER_QUERY } from "@/lib/sidebarLayout";
import { useUiStore } from "@/lib/store";
import { fetchWebMe, WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT } from "@/lib/apiClient";
import { WEB_SESSION_EXTERNAL_EVENT, sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { startShellHeadStart } from "@/lib/shellPreload";
import { loginAddress } from "@/lib/loginReturn";

/** Below Tailwind's `lg` the sidebar is a drawer over the content; from `lg` up it is a column beside it. */
function useDrawerLayout(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(SIDEBAR_DRAWER_QUERY);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia(SIDEBAR_DRAWER_QUERY).matches,
    () => false,
  );
}

/**
 * Component: AppShell; owner: B; rules: DS08, DS21, DESIGN.md component adoption.
 * Anatomy: Host navigation, routed main area, persistent native frame and notification layers.
 * Variants: Hosted shell or embedded content without host navigation.
 * States: Session checking/authenticated/redirect; accepted routes own sidebar closure.
 * Hit area: Shared sidebar controls and skip link; routed content owns its actions.
 * Keyboard: Route focus and sidebar focus return; modal, handled and composing events keep their keys.
 * Long content: Routed pages own reading measures and scrolling; the native frame keeps its boundary.
 * Theme: The navigation sits on a solid ground. A rounded canvas and soft shadow lift the main area above it.
 * Responsive: Hosted desktops frame the content. Mobile and embedded views use the full available area.
 * Verification: AppShell focus, routing and frame tests; live modal/sidebar checks do not certify native AT behavior.
 */
export function AppShell() {
  const { sidebarCollapsed, setSidebarCollapsed } = useUiStore();
  const currentProjectId = useProjectStore((state) => state.currentId);
  const location = useLocation();
  // The workbench section the address is in (`/app/<section>/…`): see the Suspense boundary below.
  const section = location.pathname.split("/")[2] ?? "";
  const onChat = isChatPath(location.pathname);
  const [frameHomeVisible, setFrameHomeVisible] = useState(false);
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const [verifiedGeneration, setVerifiedGeneration] = useState(() => sessionGeneration());
  const [authState, setAuthState] = useState<"checking" | "authenticated" | "unauthenticated">("checking");
  // A person who signed out (or deleted the account) is not sent back to the page they left when they sign in again; one whose session
  // simply ended, or who opened a deep link without one, is (design reference §16.3).
  const signedOut = useRef(false);
  // Inside the EviMed Vue shell (`?embed=1`): the content area and nothing
  // else — the host draws the sidebar. Decided once, from the entry address,
  // because a link inside an embedded page drops the query string.
  const [embedded] = useState(() => isEmbeddedShell(location.search));
  const mainRef = useRef<HTMLElement>(null);
  // Where keyboard focus goes when the sidebar closes or opens, for the cases the DOM cannot tell afterwards: the scrim button and
  // the Escape key close it with focus on something that is gone or not in it, and a reader who opens it wants to be in it.
  const expandRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"expand" | "nav" | "route" | null>(null);
  const drawerLayout = useDrawerLayout();
  // The sidebar over the content (below `lg`, open): the page behind it is not there to be reached.
  const drawerOpen = !embedded && drawerLayout && !sidebarCollapsed;
  const closeSidebar = () => {
    focusAfter.current = "expand";
    setSidebarCollapsed(true);
  };

  // Below `lg` the sidebar is a drawer over the content, not a column beside
  // it, so it starts closed: at 390 px it kept its full width and left the
  // content a sliver (2026-09-16 walk, U1). From `lg` up it is the column the
  // person left, and the drawer's closing is not written down as theirs
  // (`setSidebarCollapsed`). A window that crosses `lg` settles it again, either
  // way, so a phone's closed drawer is not a closed column at desktop width, and
  // a column left open is not a drawer standing open over a narrow page (live
  // walk 2026-10-10, L-13). The first paint at desktop width needs nothing: the
  // store read what the person left.
  const drawerSeen = useRef<boolean | null>(null);
  useEffect(() => {
    const before = drawerSeen.current;
    drawerSeen.current = drawerLayout;
    if (before === null && !drawerLayout) return;
    useUiStore.getState().settleSidebar();
  }, [drawerLayout]);

  // A committed destination closes mobile navigation, including query-addressed module directories.
  // Modified clicks and blocked transitions do not change the current location.
  const acceptedDestination = useRef(location);
  useLayoutEffect(() => {
    const previous = acceptedDestination.current;
    acceptedDestination.current = location;
    if (previous.key === location.key || !drawerOpen) return;
    // A same-path selection returns focus from the drawer without overriding a destination dialog.
    focusAfter.current = previous.pathname === location.pathname ? null : "route";
    setSidebarCollapsed(true);
  }, [location, drawerOpen, setSidebarCollapsed]);

  // Cmd/Ctrl+B toggles the sidebar. An
  // embedded shell has no sidebar to toggle, and the key is the host's.
  useEffect(() => {
    if (embedded) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        // An active modal owns its keys; opening the navigation behind it would steal focus beneath its scrim.
        if (e.defaultPrevented || isComposingKey(e) || document.querySelector('[aria-modal="true"]')) return;
        e.preventDefault();
        // Opening it by key puts the reader in it; closing it leaves focus where the page has it unless it was in the sidebar.
        focusAfter.current = sidebarCollapsed ? "nav" : null;
        useUiStore.getState().toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, sidebarCollapsed]);

  // Escape closes the drawer, as it closes every other layer over the page — unless a layer above it (a menu, a rename field, a
  // tooltip) has already taken the key.
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event) || document.querySelector('[aria-modal="true"]')) return;
      focusAfter.current = "expand";
      setSidebarCollapsed(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, setSidebarCollapsed]);

  // Focus follows the sidebar. Closed, it is `inert` and what was focused in it is unreachable, so the reader lands on the button
  // that opens it again; opened by the expand button or the key, on its first destination. `preventScroll`: the column is still
  // 0 wide when this runs, and focusing into a clipped box would scroll it sideways.
  const wasCollapsed = useRef(sidebarCollapsed);
  useLayoutEffect(() => {
    if (wasCollapsed.current === sidebarCollapsed) return;
    wasCollapsed.current = sidebarCollapsed;
    const wanted = focusAfter.current;
    focusAfter.current = null;
    if (embedded) return;
    if (sidebarCollapsed) {
      const inSidebar = document.activeElement instanceof Element && document.activeElement.closest("[data-sidebar]") !== null;
      if (wanted !== "route" && (wanted === "expand" || inSidebar)) {
        const trigger = !drawerLayout ? document.querySelector<HTMLElement>("[data-sidebar-return-focus]") : null;
        (trigger ?? expandRef.current)?.focus({ preventScroll: true });
      }
    } else if (wanted === "nav") {
      const destinations = document.querySelectorAll<HTMLElement>("[data-sidebar] nav a, [data-sidebar-body] a, [data-sidebar-body] button, [data-sidebar-body] input");
      [...destinations].find(node => !node.closest("[hidden], [inert]"))?.focus({ preventScroll: true });
    }
  }, [sidebarCollapsed, embedded, drawerLayout]);

  useEffect(() => {
    const clearSession = (event: Event) => {
      signedOut.current = (event as CustomEvent<{ deliberate?: boolean } | undefined>).detail?.deliberate === true;
      useProjectStore.getState().clear();
      setAuthState("unauthenticated");
    };
    const startSession = () => {
      signedOut.current = false;
      setVerifiedGeneration(sessionGeneration());
      setAuthState("authenticated");
    };
    const external = (event: Event) => {
      const kind = (event as CustomEvent<{ kind?: string }>).detail?.kind;
      const epoch = sessionGeneration();
      signedOut.current = false;
      useProjectStore.getState().clear();
      if (kind === "ended") { setVerifiedGeneration(epoch); setAuthState("unauthenticated"); return; }
      setAuthState("checking");
      void fetchWebMe({ projectId: "default", silentUnauthorized: true }).then((me) => {
        if (sessionGeneration() !== epoch) return;
        setVerifiedGeneration(epoch);
        setAuthState(me ? "authenticated" : "unauthenticated");
        if (me) startShellHeadStart();
      }).catch(() => { if (sessionGeneration() === epoch) { setVerifiedGeneration(epoch); setAuthState("unauthenticated"); } });
    };
    window.addEventListener(WEB_SESSION_EXTERNAL_EVENT, external);
    window.addEventListener(WEB_SESSION_ENDED_EVENT, clearSession);
    window.addEventListener(WEB_SESSION_STARTED_EVENT, startSession);
    return () => {
      window.removeEventListener(WEB_SESSION_EXTERNAL_EVENT, external);
      window.removeEventListener(WEB_SESSION_ENDED_EVENT, clearSession);
      window.removeEventListener(WEB_SESSION_STARTED_EVENT, startSession);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const epoch = sessionGeneration();
    void fetchWebMe()
      .then((me) => {
        if (active && sessionGeneration() === epoch) { setVerifiedGeneration(epoch); setAuthState(me ? "authenticated" : "unauthenticated"); if (me) startShellHeadStart(); }
      })
      .catch(() => {
        if (active && sessionGeneration() === epoch) setAuthState("unauthenticated");
      });
    return () => {
      active = false;
    };
  }, []);

  // A new page's heading takes focus when the path changes (spec §5.3). Called here, above the early returns, because it is a hook;
  // it waits until there is a page to move focus into.
  useRouteFocus(location.pathname, mainRef, authState === "authenticated" && !drawerOpen);

  const isMac = isMacPlatform();
  const chatHome = !embedded && (location.pathname === "/app/home" || (onChat && currentProjectId === "default" && frameHomeVisible));

  if (authState === "checking" || (authState === "authenticated" && verifiedGeneration !== generation)) {
    return (
      <div className="flex h-dvh w-screen items-center justify-center bg-bg text-muted">
        <Loader2 size={20} className="animate-spin" aria-label="正在检查登录状态" />
      </div>
    );
  }
  if (authState === "unauthenticated") {
    return <Navigate to={signedOut.current ? "/login" : loginAddress(location)} replace />;
  }

  return (
    // `h-dvh`, not `h-screen`: on a phone `100vh` is the viewport without the
    // browser's own toolbars, so the last row of every page sat under them.
    // `overflow-clip` after `overflow-hidden`: the shell never scrolls. A hidden root still can be scrolled by code, and
    // `scrollIntoView` does it whenever anything below the page's fold (a table's screen-reader caption) has lengthened it —
    // the sidebar and the page's header then leave the screen. Where `clip` is unknown (Safari before 16) it stays `hidden`.
    <div key={generation} className={`flex h-dvh w-screen overflow-hidden overflow-clip bg-bg text-text${embedded ? "" : " workbench-shell"}`} data-home-mode={chatHome ? "chat" : undefined} data-embedded={embedded || undefined}>
      {/* The first thing Tab reaches on every page (spec §10.3, appendix E
          #3): invisible until focused, then top-left on the skip tier, above
          everything. It moves focus rather than the address — a `#main` hash
          would be a navigation the router has to hear about. Not when
          embedded: there is no sidebar to skip, and the host has its own. */}
      {!embedded && (
        <a
          href="#main"
          onClick={(event) => {
            event.preventDefault();
            mainRef.current?.focus();
          }}
          className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-skip focus:rounded focus:bg-surface focus:px-3 focus:py-2 focus:text-ui focus:text-text focus:shadow-e2"
        >
          跳到主要内容
        </a>
      )}
      {!embedded && (
        <>
          {/* The drawer's backdrop, below `lg` only, where the sidebar overlays
              the content. On the drawer tier and before the sidebar in the
              document, so the sidebar paints above it. */}
          {!sidebarCollapsed && (
            <button
              type="button"
              aria-label="关闭侧边栏"
              onClick={closeSidebar}
              className="fixed inset-0 z-drawer rounded-none bg-scrim lg:hidden"
            />
          )}
          <SidebarHoverHost drawerLayout={drawerLayout} expandRef={expandRef} onCollapse={closeSidebar} homeActive={chatHome} />
        </>
      )}
      <main id="main" ref={mainRef} tabIndex={-1} inert={drawerOpen} className="relative flex min-w-0 flex-1 flex-col focus:outline-none">
        <UnsavedRouteGuard />
        {!embedded && drawerLayout && sidebarCollapsed && (
          <div className="relative z-sticky flex h-12 shrink-0 items-center pl-2">
            {/* The chrome's 36 px icon button: below `lg` this is the only
                way off a page a phone was sent to. */}
            <IconButton
              ref={expandRef}
              icon={PanelLeft}
              label="展开侧边栏"
              title={`展开侧边栏 (${isMac ? "⌘B" : "Ctrl+B"})`}
              onClick={() => {
                focusAfter.current = "nav";
                setSidebarCollapsed(false);
              }}
              className="fade-in text-text"
            />
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {/* Keyed by the project — but never on the conversation surface,
            * whose frame must survive a project switch. A switch remounts the
            * page under the new one: every other page reads the project when
            * it mounts (a header, a workspace path, a list) and none of them
            * listens for a change; the reload this replaced relied on exactly
            * that, and so does this. What sits outside it (the sidebar and the
            * bell) is either account-wide or follows `currentId` itself.
            * On the conversation surface the route renders overlays only, so
            * it floats above the frame and lets pointer events through. */}
          <div data-frontier-route={section === "frontier" ? "" : undefined} className={cn(onChat && "pointer-events-none absolute inset-0 z-sticky", !onChat && "h-full")}>
            {/* Keyed by the workbench section, never by a page's parameters. The router navigates inside a
              * transition, and a transition never hides content a boundary has already shown: with one boundary for
              * every page, a section whose chunk was slow left the previous one on screen with no sign the click was
              * taken (live walk 2026-10-10: 科研工具 stayed 11 s under /app/virtual-research). A new boundary per
              * section shows its fallback; a list and its detail, a tab or a parameter inside one section keep the
              * boundary, so a row chosen in an in-page list keeps its focus and the page its state. */}
            <Suspense key={onChat ? "chat" : section} fallback={onChat ? null : <RouteFallback />}>
              <Outlet key={onChat ? "chat" : currentProjectId} />
            </Suspense>
          </div>
          {/* The conversation surface, mounted once for the whole shell and hidden rather than unmounted off the
            * conversation (`SessionFrameHost`). This is the one page that costs a container document, a websocket
            * and a kernel handshake to mount, and putting it inside the router made every visit to any other page
            * pay for all three again on the way back.
            * It follows the routed page in the document, not precedes it: on the scheduled-task page the frame is
            * placed over a pane that sits under the task bar and beside the list, and a document order that puts the
            * iframe first makes keyboard and screen-reader readers meet the conversation before the list and the
            * bar it is drawn under (WCAG 2.4.3; review §3.4). Positioned and later in the tree, it also paints over
            * the empty pane it is placed on. On the chat surface the route renders a title only and its overlay
            * layer keeps its own tier (`z-sticky`), so nothing changes there. */}
          <SessionFrameHost onHomeChange={setFrameHomeVisible} />
        </div>
      </main>
      {/* The shortcut sheet lists the sidebar's keys; an embedded shell has no
          sidebar, and its host owns the keyboard. */}
      {!embedded && <ShortcutHelp />}
      {!embedded && <EvidenceCardMiniWindow />}
      {!embedded && <UserFeedbackWidget />}
      <Toaster />
    </div>
  );
}

/** What a route chunk's arrival looks like. Status text is 正在 + a verb and no
 *  ellipsis (spec §13.7, appendix E #26). */
function RouteFallback() {
  return (
    <div className="flex h-full items-center justify-center gap-2 bg-transparent text-text-3" role="status" aria-live="polite">
      <Loader2 size={20} className="animate-spin" aria-hidden="true" />
      <span className="text-ui">正在载入</span>
    </div>
  );
}
