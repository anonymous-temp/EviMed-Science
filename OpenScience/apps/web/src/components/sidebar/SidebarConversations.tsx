import { useEffect, useId, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { ChevronDown, ChevronLeft, ChevronRight, Folder, MessageSquare, Plus } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { navItemClasses } from "@/components/ui/NavItem";
import { FormDialog } from "@/components/ui/FormDialog";
import { SearchInput } from "@/components/ui/SearchInput";
import { cn } from "@/lib/cn";
import { fetchWebMe, getVerifiedWebActor, listWebAgentRuns, listWebProjects, type VerifiedWebActor } from "@/lib/apiClient";
import { groupConversations, conversationBegan } from "@/lib/conversations";
import { listGeoProjects, type GeoProjectSummary } from "@/lib/geoClient";
import { geoChatPath } from "@/lib/geoLocation";
import { listGeoConversations, openGeoConversation, type GeoConversationSummary } from "@/lib/geoNativeClient";
import { useProjectStore } from "@/lib/projects";
import { chatPath } from "@/lib/runLocation";
import { RUNS_CHANGED_EVENT, runMoment } from "@/lib/runPresentation";
import { CONVERSATION_SETTLED_EVENT } from "@/lib/runtimeUiBridge";
import { conversationNavigationState, newRuntimeUiIntent, prepareRuntimeUiIntent, scopedConversationPath } from "@/lib/runtimeUiNavigation";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { SIDEBAR_SEARCH_REQUESTED } from "@/lib/sidebarLayout";
import { vcrChatPath } from "@/lib/studyLocation";
import { getVcrHome } from "@/lib/vcrClient";
import { groupResearchHistory, historyTimeline, VcrResearchGroup, type HistoryEntry, type HistoryStudy } from "@/components/vcr/VcrResearchHistory";
import { studyOfPath } from "@/components/vcr/useVcrFinishedToasts";
import { FilterSelect } from "@/components/ui/FilterChips";
import { ProjectBrowser } from "./ProjectBrowser";
import { sidebarRowClasses } from "./sidebarRow";

type SearchProject = { key: string; projectId: string; name: string; geoId?: string };
type Entry = HistoryEntry;
type Data = { webProjects: Awaited<ReturnType<typeof listWebProjects>>; base: string; entries: Entry[]; projects: GeoProjectSummary[]; cursors: Record<string, string>; loadedGeo: string[]; loading: boolean; failed: string[]; actor: VerifiedWebActor | null; geoProjectIds: string[]; vcrProjectIds: string[]; studies: HistoryStudy[] };
const empty = (base: string): Data => ({ base, webProjects: [], entries: [], projects: [], cursors: {}, loadedGeo: [], loading: true, failed: [], actor: null, geoProjectIds: [], vcrProjectIds: [], studies: [] });
const moment = (at: string | null) => { const n = Date.parse(at ?? ""); return Number.isFinite(n) ? n : 0; };
const geoEntries = (project: GeoProjectSummary, rows: GeoConversationSummary[]): Entry[] => rows.map(row => ({ key: `geo:${project.id}:${row.sessionId}`, projectId: project.projectId, projectName: project.name, sessionId: row.sessionId, title: row.title, at: moment(row.createdAt), geoId: project.id }));
async function limited<T>(values: T[], action: (value: T) => Promise<void>, current: () => boolean) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(3, values.length) }, async () => { while (current() && index < values.length) { const value = values[index++]; await action(value); } }));
}
/** The researches the account can read: the module's studies and the ones its conversations made (once each; a task is no research). */
function researchOf(home: Awaited<ReturnType<typeof getVcrHome>>): HistoryStudy[] {
  const found = new Map<string, HistoryStudy>();
  // A calculation is no research of its own: its conversation is an ordinary row, its saved results sit in the archive.
  for (const study of home.studies) if (study.purpose !== "task" && study.purpose !== "calculation") found.set(study.id, { id: study.id, projectId: study.projectId, name: study.name || "研究", tabs: [], calculation: false, at: moment(study.createdAt ?? null) });
  const calculations = new Set(home.studies.filter(study => study.purpose === "calculation").map(study => study.id));
  for (const study of home.conversationStudies ?? []) {
    if (calculations.has(study.id)) continue;
    const old = found.get(study.id);
    // A programme study the conversation list also names stays one project's research; any other is owned by the session it was made in.
    found.set(study.id, { id: study.id, projectId: study.projectId, name: old?.name ?? (study.name || "研究"), tabs: study.tabs, calculation: false, at: old?.at ?? moment(study.createdAt ?? study.updatedAt ?? null), ...(old ? {} : { sessionId: study.originatingSessionId }) });
  }
  return [...found.values()];
}
function canRetainRead(error: unknown): boolean {
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  return typeof status !== "number" || ![401, 403, 404].includes(status);
}
function sameActor(a: VerifiedWebActor | null, b: VerifiedWebActor | null): boolean {
  return Boolean(a && b && a.generation === b.generation && a.tenantId === b.tenantId && a.userId === b.userId);
}
function storageGet(key: string) { try { return sessionStorage.getItem(key); } catch { return null; } }
function storageSet(key: string, value: string) { try { sessionStorage.setItem(key, value); } catch { /* in-memory request remains stable */ } }
function storageRemove(key: string) { try { sessionStorage.removeItem(key); } catch { /* storage unavailable */ } }

/**
 * Anatomy: Scope header, compact search and a flat conversation list above optional management; logo group headings use UI/600 over indented UI/400 rows.
 * Variants: Current project or all recent; the logo hub stacks independently collapsible projects and recent history without project-scoped creation. VCR retains its scoped browser. States: loading/partial/error/empty/ready.
 * Hit area: Shared search and icon controls; conversation rows are at least control height.
 * Keyboard: Native buttons and shared menu/search behavior. Long content: Titles truncate; full names remain accessible.
 * Theme: Neutral surfaces, active row and semantic ink. Responsive: Fits the platform sidebar and its phone drawer.
 * Verification: SidebarConversations.test.tsx and fixture browser navigation; real AT remains unverified.
 */
export function SidebarConversations({ geoId, geo, vcr, onCurrentModule, hideTitle = false, recentOnly = false, searchOpen = false, onSearchClose, searchReturnFocusRef }: { geoId: string | null; geo: boolean; vcr: boolean; onCurrentModule: (module: "geo" | "vcr" | null) => void; hideTitle?: boolean; recentOnly?: boolean; searchOpen?: boolean; onSearchClose?: () => void; searchReturnFocusRef?: RefObject<HTMLElement | null> }) {
  const location = useLocation(), navigate = useNavigate();
  const unifiedSearch = recentOnly || Boolean(onSearchClose);
  const currentProjectId = useProjectStore(state => state.currentId);
  const storedProjects = useProjectStore(state => state.projects);
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const studyId = vcr ? studyOfPath(location.pathname) : null;
  const context = geoId ?? studyId;
  const [choice, setChoice] = useState<{ context: string | null; scope: "project" | "all" }>({ context, scope: context ? "project" : "all" });
  const scope = recentOnly ? "all" : choice.context === context ? choice.scope : context ? "project" : "all";
  useEffect(() => {
    const searchAll = () => setChoice({ context, scope: "all" });
    window.addEventListener(SIDEBAR_SEARCH_REQUESTED, searchAll);
    return () => window.removeEventListener(SIDEBAR_SEARCH_REQUESTED, searchAll);
  }, [context]);
  const [revision, setRevision] = useState(0);
  // What the list depends on: the account, the project or study, the scope and which conversation is open. A tab, filter or other URL
  // change inside a page is none of these and must not blank or refetch it; the events below say when the ledger moved.
  const openConversation = /\/chat\/([^/]+)/.exec(location.pathname)?.[1] ?? new URLSearchParams(location.search).get("session") ?? null;
  const base = JSON.stringify([generation, geoId, studyId, scope, openConversation]);
  // An in-flight creation or project selection is bound to the exact location, as before.
  const actionKey = JSON.stringify([generation, geoId, studyId, scope, location.key]);
  const key = JSON.stringify([base, revision]);
  const liveAction = useRef(actionKey); liveAction.current = actionKey;
  const liveKey = useRef(key); liveKey.current = key;
  const [data, setData] = useState<Data>(() => empty(base));
  const view = data.base === base ? data : empty(base);
  const dataRef = useRef(data); dataRef.current = data;
  const lastBase = useRef(base);
  const liveBase = useRef(base); liveBase.current = base;
  const onModule = useRef(onCurrentModule); onModule.current = onCurrentModule;
  // The module the open project belongs to. In a project's own scope the address says it (a GEO project, a study); in the account's
  // list it is read from the lists, and the previous answer stands until a read has completed: a reload (another conversation
  // opened) or a failed read must not blank the module's directory.
  useEffect(() => {
    if (geoId) { onModule.current("geo"); return; }
    if (studyId) { onModule.current("vcr"); return; }
    if (scope !== "all" || view.loading) return;
    const known = view.geoProjectIds.length > 0 || view.vcrProjectIds.length > 0;
    if (!known && view.failed.length) return;
    onModule.current(view.geoProjectIds.includes(currentProjectId) ? "geo" : view.vcrProjectIds.includes(currentProjectId) ? "vcr" : null);
  }, [geoId, studyId, scope, currentProjectId, view.loading, view.failed, view.geoProjectIds, view.vcrProjectIds]);
  const [search, setSearch] = useState({ generation, value: "" });
  const query = search.generation === generation ? search.value : "";
  const [managementChoice, setManagementChoice] = useState<{ generation: number; open: boolean } | null>(null);
  // The logo's project group starts open only when it has visible projects;
  // a person's explicit choice stays in force across route and list refreshes.
  const projectCandidates = view.actor?.generation === generation ? [...view.webProjects, ...storedProjects] : view.webProjects;
  const hasLogoProjects = projectCandidates.some(project => project.id !== "default" && !view.geoProjectIds.includes(project.id));
  const management = managementChoice?.generation === generation ? managementChoice.open : recentOnly && hasLogoProjects;
  const toggleManagement = () => setManagementChoice({ generation, open: !management });
  const [recentOpen, setRecentOpen] = useState(true);
  const [projectActionsTarget, setProjectActionsTarget] = useState<HTMLDivElement | null>(null);
  const projectsPanelId = useId(), recentPanelId = useId();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const requests = useRef(new Map<string, string>());
  const searchClose = useRef(onSearchClose); searchClose.current = onSearchClose;
  useEffect(() => subscribeSessionBoundary(() => {
    requests.current.clear();
    searchClose.current?.();
    try { for (let i = sessionStorage.length - 1; i >= 0; i--) { const name = sessionStorage.key(i); if (name?.startsWith("geo-create-request:")) sessionStorage.removeItem(name); } } catch { /* storage unavailable */ }
  }), []);
  const click = useRef(0);
  const selection = useRef<AbortController | null>(null);
  useEffect(() => { setBusy(false); return () => { selection.current?.abort(); }; }, [actionKey]);
  const alive = (expected: string, gen: number) => liveKey.current === expected && sessionGeneration() === gen;
  const actionAlive = () => liveAction.current === actionKey && sessionGeneration() === generation;
  const update = (expected: string, fn: (old: Data) => Data) => setData(old => old.base === expected ? fn(old) : old);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(() => setRevision(value => value + 1), 200); };
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener(RUNS_CHANGED_EVENT, refresh); window.addEventListener(CONVERSATION_SETTLED_EVENT, refresh);
    document.addEventListener("visibilitychange", visible);
    return () => { clearTimeout(timer); window.removeEventListener(RUNS_CHANGED_EVENT, refresh); window.removeEventListener(CONVERSATION_SETTLED_EVENT, refresh); document.removeEventListener("visibilitychange", visible); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const current = () => !cancelled && alive(key, generation);
    // A list already read for this base stays on screen while the new read runs and is replaced in one step; only a changed base starts blank.
    const previous = dataRef.current;
    const had = previous.base === base && !previous.loading;
    let acc = empty(base);
    const patch = (fn: (old: Data) => Data) => { acc = fn(acc); if (!had && current()) setData(acc); };
    if (!had) setData(acc);
    if (lastBase.current !== base) { lastBase.current = base; setNotice(""); if (!recentOnly) setManagementChoice(null); }
    void (async () => {
      const failures: string[] = [];
      const me = await fetchWebMe().catch(() => null);
      const actor = getVerifiedWebActor();
      if (!current()) return;
      if (!me || !actor) {
        setData({ ...empty(base), loading: false, failed: ["账号状态未能验证"] });
        return;
      }
      const retain = had && sameActor(previous.actor, actor);
      if (had && !retain) setData({ ...empty(base), actor });
      let geoProjects: GeoProjectSummary[] = [];
      let geoKnown = !geo;
      if (geo) {
        try { geoProjects = await listGeoProjects(); geoKnown = true; }
        catch { failures.push("GEO 项目未能读取"); }
      }
      if (!current()) return;
      const selected = (scope === "project" ? geoProjects.filter(project => project.id === geoId) : geoProjects).filter(project => !project.access || project.access.abilities.includes("read"));
      patch(old => ({ ...old, actor, projects: selected, failed: [...failures] }));
      await limited(selected, async project => {
        try {
          const page = await listGeoConversations(project.id);
          if (current()) patch(old => ({ ...old, entries: [...old.entries, ...geoEntries(project, page.items)], loadedGeo: [...old.loadedGeo, project.id], cursors: page.nextCursor ? { ...old.cursors, [project.id]: page.nextCursor } : old.cursors }));
        } catch (error) {
          if (!current()) return;
          patch(old => ({ ...old,
            ...(retain && project.access?.abilities.includes("read") && canRetainRead(error) ? {
              entries: [...old.entries, ...previous.entries.filter(row => row.geoId === project.id)],
              loadedGeo: previous.loadedGeo.includes(project.id) ? [...old.loadedGeo, project.id] : old.loadedGeo,
              cursors: previous.cursors[project.id] ? { ...old.cursors, [project.id]: previous.cursors[project.id] } : old.cursors,
            } : {}),
            failed: [...old.failed, `“${project.name}”的 GEO 和个人会话暂未完整显示，请重试`],
          }));
        }
      }, current);
      if (!current()) return;
      if (scope === "all" && geoKnown) {
        let projects: Awaited<ReturnType<typeof listWebProjects>> = [];
        let studies: Awaited<ReturnType<typeof getVcrHome>>["studies"] = [];
        let researches: HistoryStudy[] = [];
        try { projects = await listWebProjects(); } catch { failures.push("普通项目未能读取"); }
        let studyKnown = !vcr;
        if (vcr) try { const home = await getVcrHome(); studies = home.studies; researches = researchOf(home); studyKnown = true; } catch { failures.push("研究归属未能读取，普通项目暂未加载"); }
        if (!current()) return;
        const geoOwned = new Set(geoProjects.filter(project => project.access?.owner === true).map(project => project.projectId));
        patch(old => ({ ...old, webProjects: projects, geoProjectIds: [...geoOwned], vcrProjectIds: studyKnown ? studies.filter(study => study.purpose !== "task").map(study => study.projectId) : [], studies: studyKnown ? researches : [] }));
        await limited(studyKnown ? projects : [], async project => {
          try {
            const runs = await listWebAgentRuns({ projectId: project.id });
            const conversations = groupConversations(runs).filter(row => /^[A-Za-z0-9_-]{1,128}$/.test(row.sessionId));
            const study = studies.find(row => row.projectId === project.id && row.purpose !== "task");
            const primary = study ? study.originatingSessionId !== undefined ? study.originatingSessionId : [...conversations].sort((a, b) => conversationBegan(a) - conversationBegan(b))[0]?.sessionId : null;
            const ownedGeo = geoProjects.find(candidate => candidate.projectId === project.id && candidate.access?.owner === true);
            const rows: Entry[] = conversations.map(row => ({ ...(ownedGeo ? { geoOwnerId: ownedGeo.id } : {}), key: `project:${project.id}:${row.sessionId}`, projectId: project.id, projectName: project.name, sessionId: row.sessionId, title: row.titleRun.title || row.titleRun.question || "对话", at: runMoment(row.lead), ...(study && row.sessionId === primary ? { studyId: study.id } : {}) }));
            if (current()) patch(old => ({ ...old, entries: [...old.entries, ...rows] }));
          } catch (error) {
            if (!current()) return;
            const retained = retain && canRetainRead(error) ? previous.entries.filter(row => !row.geoId && row.projectId === project.id).map(row => {
              const { studyId: oldStudyId, ...entry } = row;
              delete entry.geoOwnerId;
              const ownedGeo = geoProjects.find(candidate => candidate.projectId === project.id && candidate.access?.owner === true);
              return { ...entry, projectName: project.name, ...(ownedGeo ? { geoOwnerId: ownedGeo.id } : {}), ...(studies.some(study => study.id === oldStudyId && study.projectId === project.id && study.purpose !== "task") ? { studyId: oldStudyId } : {}) };
            }) : [];
            patch(old => ({ ...old, entries: [...old.entries, ...retained], failed: [...old.failed, `“${project.name}”的 GEO 和个人会话暂未完整显示，请重试`] }));
          }
        }, current);
      } else if (scope === "all" && !geoKnown) failures.push("为避免重复，普通项目暂未加载");
      if (current() && !sameActor(actor, getVerifiedWebActor())) { setData({ ...empty(base), loading: false, failed: ["账号状态未能验证"] }); return; }
      if (current()) setData({ ...acc, failed: [...new Set([...acc.failed, ...failures])], loading: false });
    })();
    return () => { cancelled = true; };
  }, [key, base, generation, geo, vcr, geoId, scope, recentOnly]);

  async function loadMore(id: string) {
    const cursor = view.cursors[id], project = view.projects.find(row => row.id === id); if (!cursor || !project) return;
    try {
      const page = await listGeoConversations(id, cursor); if (!alive(key, generation)) return;
      update(base, old => { if (old.cursors[id] !== cursor) return old; const cursors = { ...old.cursors }; if (page.nextCursor) cursors[id] = page.nextCursor; else delete cursors[id]; const rows = new Map(old.entries.map(item => [item.key, item])); geoEntries(project, page.items).forEach(item => rows.set(item.key, item)); return { ...old, entries: [...rows.values()], cursors }; });
    } catch { if (alive(key, generation)) setNotice("更多对话暂时无法读取，请重试。"); }
  }
  const currentProject = view.projects.find(project => project.id === geoId);
  const canCreate = Boolean(view.actor && currentProject?.access?.abilities.includes("run") && currentProject.access.abilities.includes("edit"));
  async function create() {
    if (!geoId || !currentProject || !view.actor || !canCreate || busy) return;
    const actor = view.actor;
    const storageKey = `geo-create-request:${encodeURIComponent(actor.tenantId)}:${encodeURIComponent(actor.userId)}:${encodeURIComponent(geoId)}`;
    const requestId = requests.current.get(storageKey) || storageGet(storageKey) || crypto.randomUUID();
    requests.current.set(storageKey, requestId); storageSet(storageKey, requestId); setBusy(true); setNotice("");
    try {
      const descriptor = await openGeoConversation(geoId, { kind: "new", requestId });
      if (descriptor.projectId !== currentProject.projectId || descriptor.scope.kind !== "geo" || descriptor.scope.geoProjectId !== geoId || descriptor.sessionId !== descriptor.scope.sessionId || !/^[A-Za-z0-9_-]{1,128}$/.test(descriptor.sessionId)) throw new Error("Conversation mismatch");
      if (!actionAlive()) return;
      requests.current.delete(storageKey); storageRemove(storageKey);
      update(liveBase.current, old => ({ ...old, entries: [...old.entries.filter(row => row.key !== `geo:${geoId}:${descriptor.sessionId}`), ...geoEntries(currentProject, [{ sessionId: descriptor.sessionId, title: "新对话", createdAt: new Date().toISOString() }])] }));
      const intent = newRuntimeUiIntent(undefined, descriptor.sessionId, { projectId: descriptor.projectId, scope: descriptor.scope }); intent.kind = "open";
      navigate(geoChatPath(geoId, descriptor.sessionId), { state: { runtimeUiIntent: prepareRuntimeUiIntent(intent) } });
    } catch { if (actionAlive()) setNotice("新建结果暂不可确认，系统不会再次创建。请稍后重试；若仍无法确认，请联系管理员。"); }
    finally { if (actionAlive()) setBusy(false); }
  }
  function open(item: Entry, onOpened?: () => void) {
    const attempt = ++click.current;
    selection.current?.abort();
    if (item.geoId) { navigate(geoChatPath(item.geoId, item.sessionId)); onOpened?.(); return; }
    const target = item.to ?? (item.studyId ? vcrChatPath(item.studyId) : scopedConversationPath(chatPath(item.sessionId), item.projectId));
    const controller = new AbortController(); selection.current = controller;
    void useProjectStore.getState().select(item.projectId, () => {
      if (!actionAlive() || click.current !== attempt) return;
      navigate(target, { state: item.studyId || item.to ? undefined : conversationNavigationState(undefined, item.projectId), flushSync: true });
      onOpened?.();
    }, controller.signal).catch(() => { if (actionAlive() && click.current === attempt) setNotice("无法打开这个项目，请稍后重试。"); });
  }
  const associated = new Set(view.entries.filter(item => item.geoId).map(item => `${item.geoId}:${item.sessionId}`));
  const allRows = [...new Map(view.entries.map(item => [item.key, item])).values()].filter(item => !item.geoOwnerId || (view.loadedGeo.includes(item.geoOwnerId) && !view.cursors[item.geoOwnerId] && !associated.has(`${item.geoOwnerId}:${item.sessionId}`))).sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  // Research (study) conversations and saved results are grouped by research; every other conversation keeps the flat, newest-first list.
  const { groups, rest } = groupResearchHistory(allRows, scope === "all" ? view.studies : [], unifiedSearch ? "" : query);
  const rows = rest.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  // One newest-first list: a research sits where its newest conversation sits and is never pinned above today's ordinary chat.
  const timeline = historyTimeline(groups, rows);
  const isCurrent = (item: Entry) => item.to ? location.pathname === item.to : (item.geoId ? location.pathname === geoChatPath(item.geoId, item.sessionId) || new URLSearchParams(location.search).get("session") === item.sessionId && geoId === item.geoId : location.pathname === (item.studyId ? vcrChatPath(item.studyId) : chatPath(item.sessionId)));
  const searchProjects: SearchProject[] = [
    ...view.projects.map(project => ({ key: `geo:${project.id}`, projectId: project.projectId, name: project.name, geoId: project.id })),
    ...view.webProjects.filter(project => project.id !== "default" && !view.projects.some(geoProject => geoProject.projectId === project.id)).map(project => ({ key: `project:${project.id}`, projectId: project.id, name: project.name })),
  ];
  return <section aria-label={recentOnly ? "会话与项目" : "对话"} className="flex shrink-0 flex-col">
    {recentOnly && <>
      <div className="mx-2 flex items-center gap-0.5">
        <Button variant="text" className="min-w-0 flex-1 justify-start gap-1 rounded-card px-2 text-ui font-semibold leading-5 text-text-2" aria-expanded={management} aria-controls={projectsPanelId} onClick={toggleManagement}>
          <span>我的项目</span><ChevronRight size={16} aria-hidden="true" className={cn("shrink-0 text-text-3", management && "rotate-90")} />
        </Button>
        <div ref={setProjectActionsTarget} className="flex shrink-0 items-center" />
      </div>
      {management && <div id={projectsPanelId} className="pl-3"><ProjectBrowser geo={geo} vcr={vcr} excludeGeo hideHeading initiallyCollapsed excludeDefault hideSearch limitProjects headerActionsTarget={projectActionsTarget} onCurrentModule={onCurrentModule} /></div>}
      <Button variant="text" className="mx-2 mt-3 mb-2 justify-start gap-1 rounded-card px-2 text-ui font-semibold leading-5 text-text-2" aria-expanded={recentOpen} aria-controls={recentPanelId} onClick={() => setRecentOpen(value => !value)}>
        <span>最近会话</span><ChevronRight size={16} aria-hidden="true" className={cn("shrink-0 text-text-3", recentOpen && "rotate-90")} />
      </Button>
    </>}
    {(!recentOnly || recentOpen) && <div id={recentOnly ? recentPanelId : undefined} className={cn("flex flex-col gap-0.5 pr-2", recentOnly ? "pl-4" : "pl-2")}>
    {!recentOnly && (!hideTitle || context) && <div className="flex min-h-11 items-center gap-1 px-3 pt-2 text-caption text-text-3">{!hideTitle && <span>对话</span>}
      {context && <FilterSelect label="对话范围" overlayOwner="sidebar" options={[{ value: "project", label: "本项目" }, { value: "all", label: "全部最近" }]} value={scope} onChange={value => { if (value) setChoice({ context, scope: value }); }} />}
      {geoId && scope === "project" && canCreate && <IconButton size="sm" icon={Plus} onClick={() => void create()} disabled={busy} label="新建本项目对话" className="ml-auto" />}
    </div>}
    {!unifiedSearch && !(scope === "project" && studyId) && <SearchInput size="sm" className="mx-3 mb-2 w-auto shrink-0" label="搜索最近对话" placeholder="搜索对话或项目" value={query} onChange={event => setSearch({ generation, value: event.target.value })} onClear={() => setSearch({ generation, value: "" })} />}
    {notice && <p role="alert" className="px-4 text-caption">{notice}</p>}
    {scope === "project" && studyId ? <ProjectBrowser vcr studyScope={studyId} hideSearch={unifiedSearch} onCurrentModule={onCurrentModule} /> : <>
      {view.loading && <p role="status" className="px-4 text-caption">正在读取对话</p>}
      {view.failed.map(message => <p role="alert" key={message} className="px-4 text-caption">{message}</p>)}
      {view.failed.length > 0 && <button type="button" className="px-4 text-left text-caption text-link" onClick={() => setRevision(value => value + 1)}>重试读取</button>}
      {!view.loading && !view.failed.length && !rows.length && !groups.length && <p className="px-4 text-caption text-text-3">{recentOnly ? "暂无最近会话" : "没有对话"}</p>}
      {timeline.map(entry => entry.kind === "group" ? <VcrResearchGroup key={entry.key} group={entry.group} isCurrent={isCurrent} onOpen={open} /> : (item => <button key={item.key} type="button" onClick={() => open(item)} aria-current={isCurrent(item) ? "page" : undefined} className={cn(sidebarRowClasses(), "text-text-2 hover:text-text aria-[current=page]:bg-surface-2 aria-[current=page]:text-link")}><Tooltip kind="label" content={scope === "all" ? `${item.title} · ${item.projectName}` : item.title} whenTruncated><span className="min-w-0 flex-1 truncate">{item.title}</span></Tooltip>{!recentOnly && scope === "all" && <span className="max-w-24 truncate text-text-3">{item.projectName}</span>}</button>)(entry.row))}
      {view.entries.some(item => item.geoOwnerId && view.cursors[item.geoOwnerId]) && <p className="px-4 text-caption text-text-3">请加载该 GEO 项目的更多对话，以显示其余个人会话。</p>}
      {Object.keys(view.cursors).map(id => <button type="button" className="px-4 text-left text-caption text-link" key={id} onClick={() => void loadMore(id)}>加载更多：{view.projects.find(project => project.id === id)?.name}</button>)}
    </>}
    </div>}
    {!recentOnly && (scope === "all" || Boolean(geoId)) && <><Button variant="text" size="sm" className="mx-2 mt-2 justify-between text-text-3" aria-expanded={management} onClick={toggleManagement}>管理项目与对话<ChevronDown size={16} aria-hidden="true" className={management ? "rotate-180" : undefined} /></Button>{management && <ProjectBrowser geo={geo} vcr={vcr} excludeGeo={scope === "all"} hideHeading={recentOnly} hideSearch={unifiedSearch} onCurrentModule={onCurrentModule} />}</>}
    {unifiedSearch && searchOpen && createPortal(<div data-sidebar-overlay="search">
      <ConversationSearchDialog key={generation} entries={allRows} projects={searchProjects} loading={view.loading} errors={[...view.failed, ...(notice ? [notice] : [])]} onClose={() => onSearchClose?.()} returnFocusRef={searchReturnFocusRef} onOpen={item => open(item, onSearchClose)} onRetry={() => setRevision(value => value + 1)} cursors={view.cursors} onLoadMore={id => void loadMore(id)} geoProjects={view.projects} />
    </div>, document.body)}
  </section>;
}

function ConversationSearchDialog({ entries, projects, loading, errors, onClose, returnFocusRef, onOpen, onRetry, cursors, onLoadMore, geoProjects }: {
  entries: Entry[]; projects: SearchProject[]; loading: boolean; errors: string[]; onClose: () => void; returnFocusRef?: RefObject<HTMLElement | null>; onOpen: (entry: Entry) => void; onRetry: () => void; cursors: Record<string, string>; onLoadMore: (id: string) => void; geoProjects: GeoProjectSummary[];
}) {
  const [query, setQuery] = useState("");
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const selected = projects.find(project => project.key === projectKey);
  const needle = query.trim().toLocaleLowerCase();
  const matchingProjects = !selected && needle ? projects.filter(project => project.name.toLocaleLowerCase().includes(needle)) : [];
  const matchingEntries = entries.filter(entry => (!selected || (selected.geoId ? entry.geoId === selected.geoId || entry.geoOwnerId === selected.geoId : entry.projectId === selected.projectId)) && (!needle || `${entry.title} ${selected ? "" : entry.projectName}`.toLocaleLowerCase().includes(needle)));
  const more = Object.keys(cursors).filter(id => !selected || selected.geoId === id);
  return <FormDialog title="搜索项目与会话" onClose={onClose} returnFocusRef={returnFocusRef} bodyClassName="flex flex-col gap-4">
    <SearchInput data-autofocus label="搜索项目与会话" placeholder={selected ? "搜索此项目的会话" : "搜索项目或会话"} className="w-full" value={query} onChange={event => setQuery(event.target.value)} onClear={() => setQuery("")} />
    {selected && <div className="flex min-w-0 items-center gap-2"><Button variant="text" size="sm" onClick={() => { setProjectKey(null); setQuery(""); }}><ChevronLeft size={16} aria-hidden="true" />全部结果</Button><span className="min-w-0 truncate text-ui font-semibold">{selected.name}</span></div>}
    {loading && <p role="status" className="text-ui text-text-3">正在读取项目与会话</p>}
    {errors.length > 0 && <div role="alert" className="text-ui text-text-3">{errors.map(error => <p key={error}>{error}</p>)}<Button variant="text" size="sm" onClick={onRetry}>重试读取</Button></div>}
    {matchingProjects.length > 0 && <section aria-label="项目结果"><h3 className="mb-1 text-ui font-semibold text-text-3">我的项目</h3>{matchingProjects.map(project => <button key={project.key} type="button" onClick={() => { setProjectKey(project.key); setQuery(""); }} className={navItemClasses({ className: "h-auto min-h-control gap-3 py-2 max-lg:min-h-11" })}><Folder size={16} className="shrink-0 text-text-3" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{project.name}</span><ChevronRight size={16} className="shrink-0 text-text-3" aria-hidden="true" /></button>)}</section>}
    {matchingEntries.length > 0 && <section aria-label="会话结果"><h3 className="mb-1 text-ui font-semibold text-text-3">{selected || needle ? "会话" : "最近会话"}</h3>{matchingEntries.map(entry => <button key={entry.key} type="button" onClick={() => onOpen(entry)} className={navItemClasses({ className: "h-auto min-h-control gap-3 py-2 max-lg:min-h-11" })}><MessageSquare size={16} className="shrink-0 text-text-3" aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{entry.title}</span>{entry.projectId !== "default" && !selected && <span className="max-w-40 truncate text-ui text-text-3">{entry.projectName}</span>}</button>)}</section>}
    {!loading && !matchingEntries.length && !matchingProjects.length && <p className="py-4 text-center text-ui text-text-3">{selected && !needle ? "此项目暂无会话" : needle ? "没有匹配的项目或会话" : "暂无最近会话"}</p>}
    {more.map(id => <Button key={id} variant="text" size="sm" onClick={() => onLoadMore(id)}>加载更多：{geoProjects.find(project => project.id === id)?.name}</Button>)}
  </FormDialog>;
}
