import { lazy, useEffect, useState } from "react";
import { SearchX } from "lucide-react";
import { createBrowserRouter, Link, Navigate, useParams, useSearchParams, type RouteObject } from "react-router";
import "@/lib/historyPopCapture";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { buttonClasses } from "@/components/ui/Button";
import { chatPath, findRunSession, type RunSessionLookup } from "@/lib/runLocation";
import { AppShell } from "./layout/AppShell";
import { FrameSkeleton } from "./routes/RuntimeUiFrame";
import { LoginPage } from "./routes/LoginPage";
import { NotFound } from "./routes/NotFound";
import { RouteError } from "./routes/RouteError";
import { RootEntry } from "./routes/RootEntry";
import { MemoryMapRedirect } from "./routes/MemoryMapRedirect";
import { EvimedCollectionsRedirect } from "./routes/EvimedCollectionsRedirect";
import { ScheduledTasksPage } from "./routes/ScheduledTasksPage";
import { GlobalHomeRoute, SessionRoute } from "./routes/SessionRoute";

/**
 * Every workbench page is its own chunk.
 *
 * Until 2026-09-16 there were none: one entry chunk of 1,874,636 B carried
 * three.js, highlight.js and react-markdown, and the login page downloaded all
 * of it before it could show a password field (2026-09-16 walk, D1). Login and
 * the 404 stay eager — they are what a browser lands on before it has an
 * account, and a spinner there would be the first thing anyone sees.
 *
 * `AppShell` renders the fallback for these (`Suspense`), so a chunk still in
 * flight shows the shell with its navigation rather than a blank page.
 */
const FrontierArticlePage = lazy(() => import("./routes/FrontierArticlePage").then((m) => ({ default: m.FrontierArticlePage })));
const KnowledgePage = lazy(() => import("./routes/KnowledgePage").then((m) => ({ default: m.KnowledgePage })));
const KnowledgeOpenPage = lazy(() => import("./routes/KnowledgeOpenPage").then((m) => ({ default: m.KnowledgeOpenPage })));
const GalleryPage = lazy(() => import("./routes/GalleryPage").then((m) => ({ default: m.GalleryPage })));
const ActiveResearchPage = lazy(() => import("./routes/ActiveResearchPage").then((m) => ({ default: m.ActiveResearchPage })));
const VcrCalculationWorkbenchPage = lazy(() => import("./routes/VcrCalculationWorkbenchPage").then((m) => ({ default: m.VcrCalculationWorkbenchPage })));
const VcrMethodWorkbenchPage = lazy(() => import("./routes/VcrMethodWorkbenchPage").then((m) => ({ default: m.VcrMethodWorkbenchPage })));
const InboxPage = lazy(() => import("./routes/InboxPage").then((m) => ({ default: m.InboxPage })));
const MemoryHubPage = lazy(() => import("./routes/MemoryHubPage").then((m) => ({ default: m.MemoryHubPage })));
const MemoryOverviewPage = lazy(() => import("./routes/MemoryOverviewPage").then((m) => ({ default: m.MemoryOverviewPage })));
const SharedCapsulePage = lazy(() => import("./routes/SharedCapsulePage").then((m) => ({ default: m.SharedCapsulePage })));
const AccountPage = lazy(() => import("./routes/AccountPage").then((m) => ({ default: m.AccountPage })));
const MembershipPage = lazy(() => import("./routes/MembershipPage").then((m) => ({ default: m.MembershipPage })));
const SimulatedWalletPage = lazy(() => import("./routes/SimulatedWalletPage").then((m) => ({ default: m.SimulatedWalletPage })));
const RunFilePage = lazy(() => import("./routes/RunFilePage").then((m) => ({ default: m.RunFilePage })));
const FrontierPage = lazy(() => import("./routes/FrontierPage").then((m) => ({ default: m.FrontierPage })));
const EvimedSearchPage = lazy(() => import("./routes/EvimedSearchPage").then((m) => ({ default: m.EvimedSearchPage })));
const EvidenceZonePage = lazy(() => import("./routes/EvidenceZoneEntry").then((m) => ({ default: m.EvidenceZoneEntry })));
const EvidenceCardsPage = lazy(() => import("./routes/EvidenceCardsPage").then((m) => ({ default: m.EvidenceCardsPage })));
const FrontierEventPage = lazy(() => import("./routes/FrontierEventPage").then((m) => ({ default: m.FrontierEventPage })));
const FrontierTopicPage = lazy(() => import("./routes/FrontierTopicPage").then((m) => ({ default: m.FrontierTopicPage })));
const FrontierCongressPage = lazy(() => import("./routes/FrontierCongressPage").then((m) => ({ default: m.FrontierCongressPage })));
const VcrHomePage = lazy(() => import("./virtual-research/VcrHomePage").then((m) => ({ default: m.VcrHomePage })));
const VcrStudyPage = lazy(() => import("./virtual-research/VcrStudyPage").then((m) => ({ default: m.VcrStudyPage })));
const EvidenceZonesPage = lazy(() => import("./routes/EvidenceZonesPage").then((m) => ({ default: m.EvidenceZonesPage })));
const FrontierZonePage = lazy(() => import("./routes/FrontierZonePage").then((m) => ({ default: m.FrontierZonePage })));
const SupplierEvidenceCardPage = lazy(() => import("./routes/SupplierEvidenceCardPage").then((m) => ({ default: m.SupplierEvidenceCardPage })));
const EvidenceReadingPage = lazy(() => import("./routes/EvidenceReadingPage").then((m) => ({ default: m.EvidenceReadingPage })));
const EvidenceAuthorPage = lazy(() => import("./routes/EvidenceAuthorPage").then((m) => ({ default: m.EvidenceAuthorPage })));
const GeoHomePage = lazy(() => import("./routes/GeoHomePage").then((m) => ({ default: m.GeoHomePage })));
const GeoProjectLayout = lazy(() => import("./routes/GeoProjectPage").then((m) => ({ default: m.GeoProjectLayout })));
const GeoAnswerPage = lazy(() => import("./routes/GeoAnswerPage").then((m) => ({ default: m.GeoAnswerPage })));
const HandoffRoute = lazy(() => import("./routes/HandoffRoute").then((m) => ({ default: m.HandoffRoute })));
const ExtensionsPage = lazy(() => import("./extensions/ExtensionsPage").then((m) => ({ default: m.ExtensionsPage })));
const OpsRoute = lazy(() => import("./routes/OpsRoute").then((m) => ({ default: m.OpsRoute })));

/**
 * One prefix for the workbench, so that everything outside it — the login
 * page, and whatever a browser lands on before it has an account — is
 * distinguishable from a page of the product by its URL alone.
 *
 * No route carries a project id. The project is an account-level selection the
 * API client sends as a header; a URL that named it would make every link
 * someone shares carry a project their reader may not have.
 *
 * Every route that renders something has an error element (`RouteError`):
 * without one React Router's own English error page stands in (UI plan §2.1).
 */
export const routes: RouteObject[] = [
  { path: "/login", element: <LoginPage />, errorElement: <RouteError /> },
  {
    path: "/app",
    element: <AppShell />,
    // The shell itself failing: nothing of it is left to keep.
    errorElement: <RouteError />,
    children: [{
      // Every page, under one pathless route whose error element renders
      // inside the shell: a page that fails — most often a chunk a release
      // has replaced — becomes one sentence and a button, and the sidebar and
      // the conversation frame stay where they were.
      errorElement: <RouteError />,
      children: [
        { index: true, element: <Navigate to="/app/home" replace /> },
        { path: "home", element: <GlobalHomeRoute /> },
        // One route, with or without the conversation's id. Two route objects
        // made `/app/chat` → `/app/chat/:id` a remount, and the surface resumes
        // the last conversation on arrival, so every plain visit paid for one
        // (2026-09-20 review B §C item 3).
        { path: "chat/:sessionId?", element: <SessionRoute /> },
        // 「转为深度研究」 from EviMed's AI search: the payload is the fragment,
        // and the page ends on the conversation it opens.
        { path: "handoff", element: <HandoffRoute /> },
        // 「前沿动态」: the feed, and one event of it. Both answer for themselves
        // when the module is off here — a bookmark gets one sentence, not a 404.
        { path: "frontier", element: <FrontierPage /> },
        { path: "frontier/zone-matching-demo", element: <Navigate replace to="/app/frontier?view=zones&scope=recommended" /> },
        { path: "search/:category?", element: <EvimedSearchPage /> },
        // Account-service zones keep their own identity apart from frontier topic zones.
        { path: "evidence-zone", element: <EvidenceZonePage /> },
        // 「证据卡片制作」: creation, live tracking, 7-platform preview, and pending review workbench.
        { path: "evidence-cards/:taskId?", element: <EvidenceCardsPage /> },
        { path: "collections/:category?", element: <EvimedCollectionsRedirect /> },
        { path: "frontier/items/:itemId", element: <FrontierArticlePage /> },
        { path: "frontier/events/:eventId", element: <FrontierEventPage /> },
        { path: "frontier/topics/:topicId", element: <FrontierTopicPage /> },
        { path: "frontier/congress/:congressId", element: <FrontierCongressPage /> },
        // 「虚拟临床研究」: the module's home, and one study's seven tabs (总览
        // when none is named). A study package is read at `?package=<id>` on
        // the study's own address rather than at a route of its own — it is a
        // view of the study, and a third route would make it a place people
        // can arrive at without the study around it.
        { path: "virtual-research", element: <VcrHomePage /> },
        { path: "virtual-research/:studyId/:tab?", element: <VcrStudyPage /> },
        { path: "frontier/zones", element: <EvidenceZonesPage /> },
        { path: "frontier/zones/:zoneId", element: <FrontierZonePage /> },
        { path: "frontier/zones/s/:slug", element: <FrontierZonePage /> },
        { path: "frontier/zones/:zoneId/evidence/:cardId", element: <EvidenceReadingPage /> },
        { path: "frontier/zones/:zoneId/source-cards/:cardId", element: <SupplierEvidenceCardPage /> },
        { path: "frontier/authors/:authorId", element: <EvidenceAuthorPage /> },
        // GEO conversations, results and preserved answers share one authorized project layout.
        // The resident native frame is placed over its chat pane; result routes keep all existing views and anchors.
        { path: "geo", element: <GeoHomePage /> },
        {
          path: "geo/:geoId",
          element: <GeoProjectLayout />,
          children: [
            { index: true, element: null },
            { path: "answers/:snapshotId", element: <GeoAnswerPage /> },
            { path: "chat/:sessionId?", element: null },
            { path: ":tab", element: null },
          ],
        },
        // The run ledger page was deleted on 2026-09-20: a run is read in the
        // conversation it happened in. Its address survives because it is in
        // notification mail, in Feishu cards and in people's bookmarks.
        { path: "runs", element: <RunRedirect /> },
        // One file of one run in the reader: where the frame's 交付物 / 依据
        // tabs land (`open-artifact`, contract C9) and where a claim's preserved
        // source opens with its quotation marked.
        { path: "runs/:runId/files/*", element: <RunFilePage /> },
        // 「知识库」: every document once, each saying where it takes effect, with the chosen one read in the pane beside
        // the list (`files/:sourceId`), or on a page of its own where there is no room for both. A link by `?source=<id>` is
        // answered by the list.
        // A compiled file named by its place (a mark of the memory map, a link from outside): it goes to the document's page.
        { path: "files/open", element: <KnowledgeOpenPage /> },
        // One route for the list and a document in its pane, so choosing another document does not remount the list.
        { path: "files/:sourceId?", element: <KnowledgePage /> },
        // 「定时任务」 are the kernel's own automation tasks (owner, 2026-11-04): this address opens their page in the project's frame.
        { path: "autopilot", element: <ScheduledTasksPage /> },
        { path: "active-research", element: <ActiveResearchPage /> },
        { path: "memory", element: <MemoryHubPage /> },
        // 「记忆地图」 was a tab until 2026-10-27, and is part of 总览 now: an old address goes there with what it can carry over.
        { path: "memory/map", element: <MemoryMapRedirect /> },
        // 「总览」: the capsule as one data page, where `/app/memory` lands (DESIGN.md 「页面结构」).
        { path: "memory/overview", element: <MemoryOverviewPage /> },
        // A share link and a delivery from the inbox (flywheel F17): the same preview, trial and import a file has, with no file.
        { path: "memory/shared/:token", element: <SharedCapsulePage /> },
        { path: "memory/delivered/:deliveryId", element: <SharedCapsulePage /> },
        { path: "inbox", element: <InboxPage /> },
        // 科研工具 was retired on 2026-11-08: its bare address lands on the assistant; the two VCR deep links below stay.
        { path: "capabilities", element: <Navigate to="/app/home" replace /> },
        { path: "capabilities/methods/:methodId", element: <VcrMethodWorkbenchPage /> },
        { path: "capabilities/calculations/:studyId/:tab?", element: <VcrCalculationWorkbenchPage /> },
        { path: "account", element: <AccountPage /> },
        { path: "membership", element: <MembershipPage /> },
        // The simulated wallet's two commerce pages — 模拟充值 and 模拟订单 — at the
        // addresses the domain names (`SIMULATED_WALLET_PAGES`), which is where
        // the control plane's commerce links point on a deployment whose wallet is
        // simulated. The page answers for itself where the wallet is not: one
        // sentence, not a 404. 模拟会员 and 模拟退款 had nothing behind them and
        // were removed (2026-10-07): their addresses are not found.
        { path: "account/simulated/:page", element: <SimulatedWalletPage /> },
        { path: "extensions", element: <Navigate to="/app/extensions/installed" replace /> },
        // 插件与技能: one element for both tabs and the open item (`skills/:skillId`, `plugins/:extensionId`), so switching tabs keeps what was read.
        { path: "extensions/:tab/:itemId?", element: <ExtensionsPage /> },
        // Seven destinations, six of them above (2026-09-15 walk, C8). The rows
        // below were top-level pages until then; each is now a view of one of the
        // six, and each keeps its address, because these are in people's
        // bookmarks, in notification links and in this shell's own history.
        // `notebooks` is the exception: the computational notebook was deleted on
        // 2026-09-19, and its address lands on the files it used to sit beside,
        // which is where a run's `.ipynb` deliverables still are.
        { path: "sources", element: <Navigate to="/app/files?tab=sources" replace /> },
        { path: "notebooks", element: <Navigate to="/app/files" replace /> },
        { path: "capsules", element: <Navigate to="/app/memory/overview" replace /> },
        { path: "settings", element: <Navigate to="/app/account?tab=appearance" replace /> },
        // 「运维」: the operators' console, on its own page; `/app/account?tab=ops` was its address as a section of 设置 and lands here.
        { path: "ops", element: <OpsRoute /> },
        { path: "*", element: <NotFound /> },
      ],
    }],
  },
  // The component gallery: every primitive in every state, outside the shell
  // and outside a session. CI screenshots it and diffs the result, which is how
  // changing a component's look becomes a review with a picture in it. Under
  // `/app` it would have needed a login and drawn the sidebar around itself —
  // neither of which is the thing being compared. Not in a production build —
  // except the one CI builds for the comparison (`VITE_EVIMED_GALLERY=1`,
  // served by `vite preview`), which is never deployed.
  ...(import.meta.env.PROD && import.meta.env.VITE_EVIMED_GALLERY !== "1"
    ? []
    : [{ path: "/__gallery", element: <GalleryPage />, errorElement: <RouteError /> }]),
  { path: "/", element: <RootEntry />, errorElement: <RouteError /> },
  // The paths this shell used before it had a prefix. They were linked to from
  // runs, from notification mail and from people's bookmarks, and a redirect
  // costs one route each; dropping them would turn every one of those into a
  // 404 that says nothing about where the page went.
  { path: "/live", element: <ChatRedirect /> },
  { path: "/live/:sessionId", element: <ChatRedirect /> },
  { path: "/runs", element: <RunRedirect /> },
  { path: "/files", element: <Navigate to="/app/files" replace /> },
  { path: "/sources", element: <Navigate to="/app/files?tab=sources" replace /> },
  { path: "/notebooks", element: <Navigate to="/app/files" replace /> },
  { path: "/memory", element: <Navigate to="/app/memory" replace /> },
  { path: "/agents", element: <Navigate to="/app/home" replace /> },
  { path: "/settings", element: <Navigate to="/app/account?tab=appearance" replace /> },
  { path: "*", element: <NotFound />, errorElement: <RouteError /> },
];

/** `/live/:sessionId` → `/app/chat/:sessionId`, keeping the conversation. */
function ChatRedirect() {
  const { sessionId } = useParams();
  return <Navigate to={chatPath(sessionId)} replace />;
}

/**
 * `/app/runs?run=<id>` → the conversation that run happened in.
 *
 * The ledger page is gone, but its address is what a Feishu card, a pushed
 * notice and a bookmark carry, and a run id is not a conversation id — the
 * ledger is the only thing that knows which conversation a run belongs to, and
 * that run may be in another of the account's projects. So this resolves
 * rather than rewrites, and says so when it cannot: a run that is not there
 * (「找不到这次运行」) and a ledger that could not be read (「这次运行的记录暂时读不到」,
 * with a retry) are different words, and neither is an empty conversation.
 */
function RunRedirect() {
  const [params] = useSearchParams();
  const runId = params.get("run") ?? "";
  const [attempt, setAttempt] = useState(0);
  const [lookup, setLookup] = useState<RunSessionLookup | null>(null);
  useEffect(() => {
    if (!runId) return;
    let live = true;
    setLookup(null);
    void findRunSession(runId)
      .then((found) => { if (live) setLookup(found); })
      .catch(() => { if (live) setLookup({ kind: "unreadable" }); });
    return () => { live = false; };
  }, [runId, attempt]);
  // The old ledger address with no run named has nothing to resolve: it is the conversation surface.
  if (!runId) return <Navigate to="/app/chat" replace />;
  if (!lookup) return <FrameSkeleton />;
  if (lookup.kind === "found") return <Navigate to={chatPath(lookup.sessionId)} replace />;
  // A run nothing can be found for is told, with the way on — never an empty conversation with no word.
  if (lookup.kind === "unreadable") {
    return <div className="mx-auto max-w-xl p-6"><LoadError message="这次运行的记录暂时读不到" onRetry={() => setAttempt((count) => count + 1)} /></div>;
  }
  return (
    <EmptyState
      icon={SearchX}
      title="找不到这次运行"
      description="它可能已被删除或属于其他账号"
      action={<Link to="/app/chat" replace className={buttonClasses({ variant: "secondary" })}>新建对话</Link>}
      className="h-full"
    />
  );
}

export const router = createBrowserRouter(routes);
