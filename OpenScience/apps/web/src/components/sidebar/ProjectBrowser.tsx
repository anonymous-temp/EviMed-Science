import { formatDateTime } from "@/lib/format";
import { isComposingKey } from "@/lib/compositionKeys";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { createPortal } from "react-dom";
import { ChevronRight, Folder, FolderOpen, Loader2, Pencil, Plus, Radar, Search, UsersRound, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { webErrorMessage, type WebAgentRun, type WebProject } from "@/lib/apiClient";
import { projectActivity, sortProjects, useProjectStore } from "@/lib/projects";
import { PROJECT_NAME_MAX, projectLabelParts, labelOf, projectErrorMessage, projectLabels, projectNameProblem } from "@/lib/projectNames";
import { chatPath, chatSessionId } from "@/lib/runLocation";
import { compactTime, runMoment, runTitle } from "@/lib/runPresentation";
import { conversationBegan, groupConversations, isConversationRun, type Conversation } from "@/lib/conversations";
import { geoChatPath, geoIdFromChatPath } from "@/lib/geoLocation";
import { vcrCalculationPath } from "@/lib/vcrMethodLocation";
import { vcrChatPath } from "@/lib/studyLocation";
import { useOpenStudy } from "@/lib/studyPresence";
import { isRunUnseen, markRunSeen, useRunsSeenVersion } from "@/lib/runSeen";
import { prepareRuntimeUiIntent, scopedConversationPath, conversationNavigationState, newRuntimeUiIntent, runtimeUiIntentFromState, type RuntimeUiIntentMarker } from "@/lib/runtimeUiNavigation";
import { warmWebRuntime } from "@/lib/runtimeWarm";
import { ConversationMatches } from "@/components/sidebar/ConversationMatches";
import { ConversationMenu } from "@/components/sidebar/ConversationMenu";
import { inputClasses } from "@/components/ui/Input";
import { IconButton } from "@/components/ui/IconButton";
import { Button } from "@/components/ui/Button";
import { navItemClasses } from "@/components/ui/NavItem";
import { isRunning, useProjectRuns, type ProjectRuns } from "@/components/sidebar/useProjectRuns";
import { geoProjectAssociation, geoProjectLabel, useGeoProjectClassification } from "@/components/geo/useGeoProjectIds";
import { useVcrProjects } from "@/components/vcr/useVcrProjectIds";
import { isTruncated, Tooltip } from "@/components/ui/Tooltip";

/** Conversation rows a group shows before 「展开其余 N 条对话」 — the kernel's own
 *  workspace list folds at the same count (`COLLAPSED_SESSION_LIMIT`). */
const COLLAPSED_TASK_ROWS = 5;

/** Search results listed at most, as in the kernel's list. */
const SEARCH_RESULTS_MAX = 20;

/** Which project groups are open, by project id, kept across reloads. */
const EXPANDED_KEY = "ai4s.sidebar.projectGroups";

type ModuleName = "geo" | "vcr";

const ADDRESSABLE_SESSION = /^[A-Za-z0-9_-]{1,160}$/;

type ExpandedMap = Record<string, boolean>;

function readExpanded(key = EXPANDED_KEY): ExpandedMap {
  if (typeof window === "undefined") return {};
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
  } catch {
    return {};
  }
}

function writeExpanded(map: ExpandedMap, key = EXPANDED_KEY): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // A full or refused storage only costs the groups' state after a reload.
  }
}

/**
 * Where a conversation opens, or null when there is none to open.
 *
 * A run whose session was never recorded has no conversation to go to. It used
 * to link to its row on the run ledger; that page was deleted on 2026-09-20,
 * and a link to a page that answers 「找不到」 is worse than a row that says so
 * where it is.
 */
function taskTarget(run: WebAgentRun): string | null {
  return ADDRESSABLE_SESSION.test(run.sessionId) ? chatPath(run.sessionId) : null;
}

function isOpenTask(run: WebAgentRun, pathname: string): boolean {
  const target = taskTarget(run);
  return target != null && (pathname === target || (geoIdFromChatPath(pathname) !== null && pathname.endsWith(`/${encodeURIComponent(run.sessionId)}`)));
}

/**
 * Which of a study project's conversations is the study's own — the one its conversation view shows, and whose row opens that view
 * (R19): the open page's canonical value, including explicit null. Only an absent study-page context permits the legacy oldest-session
 * fallback, which is how the server resolves a study made before it recorded one.
 */
function studyConversationOf(rows: readonly Conversation[], heldSessionId: string | null | undefined): string | null {
  if (heldSessionId !== undefined) return heldSessionId;
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => conversationBegan(a) - conversationBegan(b))[0].sessionId;
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

/** One row's identity across the tree and the search results: a
 *  conversation, which keeps it when a follow-up adds a run to it. */
function taskKey(projectId: string, run: WebAgentRun): string {
  return `${projectId}\u0000${run.sessionId}`;
}

/** Where a click is going: a path, and router state minted at the moment of arrival. */
type Destination = () => { to: string; state?: { runtimeUiIntent: RuntimeUiIntentMarker } };

/**
 * Anatomy: Project header, search/create controls and project rows with nested conversations.
 * Variants: Full management, scoped study and heading-free logo list.
 * States: Loading, empty, failure/retry, current, expanding, switching and renaming.
 * Hit area: Shared control-height navigation rows and small icon actions.
 * Keyboard: Native buttons/links, search and rename focus restoration.
 * Long content: Truncated project names retain tooltip labels; nested lists expand on demand.
 * Theme: UI/400 project rows use semantic selection surfaces, never heading weight for the current row.
 * Responsive: Flows in the sidebar's single scroll area; phone actions stay visible.
 * Verification: ProjectBrowser.test.tsx and focused live sidebar geometry/type checks; real AT remains separate.
 *
 * The sidebar's 「项目」 section: every project as a group, its conversations inside.
 *
 * Modelled on the kernel's own workspace list (`WorkspaceBrowser` in
 * `@deepseek-ai/dsh-client-ui-workspace`), which is what the owner asked this
 * to look like (2026-09-19): collapsible groups with their sessions nested
 * under them, five rows before 「展开其余 N 条对话」, a header with a search
 * that replaces the tree with one flat result list, and per-group actions on
 * hover — new conversation there, rename. It replaces a project dropdown above
 * a list of the current project's recent work only, where reaching another
 * project's conversation was two menus and a document reload.
 *
 * Opening another project's conversation, or a new one in it, switches the
 * shell to that project in place and lands on it in the same render
 * (`useProjectStore.select`). Those rows are buttons, not links: the tab's
 * project is a header rather than part of the address, so the same path opened
 * in a new tab would open under the wrong project. Rows of the current
 * project stay links, as they always were.
 *
 * Conversations are read per project and only once a group is open
 * (`useProjectRuns`); which groups are open survives a reload.
 */
export function ProjectBrowser({ geo = false, vcr = false, excludeGeo = false, studyScope = null, hideHeading = false, initiallyCollapsed = false, excludeDefault = false, hideSearch = false, limitProjects = false, headerActionsTarget = null, onCurrentModule }: {
  excludeGeo?: boolean;
  /** The logo hub offers one account-wide search dialog. */
  hideSearch?: boolean;
  /** Bound the logo hub's project list while keeping all projects available. */
  limitProjects?: boolean;
  /** Mount the existing controls beside an enclosing group heading; search expands in the body. */
  headerActionsTarget?: HTMLElement | null;
  /** Embedded management already has a heading; retain its accessible section name without repeating the label. */
  hideHeading?: boolean;
  /** The logo menu reveals project conversations only after an explicit project expansion. */
  initiallyCollapsed?: boolean;
  /** The global assistant's canonical default project belongs in recent history, not the logo project groups. */
  excludeDefault?: boolean;
  studyScope?: string | null;
  /** Whether GEO projects receive their module identity and native workflow destination. */
  geo?: boolean;
  /** Whether studies receive their module identity and native workflow destination. */
  vcr?: boolean;
  /**
   * Which module the tab's project belongs to (a GEO project, a study — a draft included), or none. The sidebar reads it so that the
   * destination marked current in a module's conversation is the module, not 「新对话」: this list is where the account's projects are
   * told apart, so it is where the answer is known.
   */
  onCurrentModule?: (module: ModuleName | null) => void;
} = {}) {
  const { projects, currentId, switching, loading, error, load, select, create, rename } = useProjectStore();
  const projectsKey = projects.map((project) => `${project.id}\u0000${project.name}`).join("\u0001");
  const { ids: geoProjectIds, ready: geoClassificationReady, error: geoClassificationError, retry: retryGeoClassification } = useGeoProjectClassification(geo, projectsKey);
  // A draft study (「新建研究」 before the first thing is said in it) is not one of the account's projects yet: it is left out of the list
  // — unless it is the project the reader is in, which is the one thing they are looking at.
  const { studies: vcrProjectIds, drafts: vcrDraftIds, studyOf, calculations } = useVcrProjects(vcr, projectsKey, currentId);
  const openStudy = useOpenStudy();
  // A project is one module's at most, GEO first — the order the list below sorts them in.
  const currentModule: ModuleName | null = geoProjectIds.has(currentId) ? "geo" : vcrProjectIds.has(currentId) || vcrDraftIds.has(currentId) ? "vcr" : null;
  useEffect(() => { onCurrentModule?.(currentModule); }, [currentModule, onCurrentModule]);
  const navigate = useNavigate();
  const location = useLocation();
  const headingId = useId();
  const newNameId = useId();
  const projectListId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  const [expanded, setExpanded] = useState<ExpandedMap>(() => initiallyCollapsed ? {} : readExpanded());
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  const [allProjects, setAllProjects] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [announcement, setAnnouncement] = useState("");
  const [savedProjectNotice, setSavedProjectNotice] = useState("");
  const [refocus, setRefocus] = useState<{ projectId: string; key: string } | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  // Until the list answers there is one project the shell knows it is in; if
  // the list cannot be read, that one stays reachable under a plain name.
  const listed: WebProject[] = useMemo(
    () => (projects.length > 0 ? projects : [{ id: currentId, name: "当前项目" }]).filter(project => !excludeDefault || project.id !== "default"),
    [projects, currentId, excludeDefault],
  );
  const known = useMemo(() => (projects.length > 0 ? new Set(projects.map((project) => project.id)) : null), [projects]);
  // Module projects share the ordinary project level; only untouched study drafts remain hidden.
  const shown = useMemo(() => listed.filter((project) => (!studyScope || studyOf.get(project.id) === studyScope) && (!excludeGeo || !geoProjectIds.has(project.id)) && (!vcrDraftIds.has(project.id) || project.id === currentId || Boolean(studyScope))), [listed, vcrDraftIds, currentId, excludeGeo, geoProjectIds, studyScope, studyOf]);
  const isExpanded = useCallback((projectId: string) => expanded[projectId] ?? (!initiallyCollapsed && projectId === currentId), [expanded, currentId, initiallyCollapsed]);
  // The current project is always read, open or not, as the one list before
  // this was: a task started in it must light its header even when folded.
  const wanted = useMemo(
    () => [currentId, ...(known ? listed.filter((project) => isExpanded(project.id) || (studyScope && studyOf.get(project.id) === studyScope)).map((project) => project.id) : [])],
    [known, listed, isExpanded, currentId, studyScope, studyOf],
  );
  const { byProject, read } = useProjectRuns(wanted, known);

  // The projects in the order of their use (R19, the owner's 「项目会话创建后，还不能自动置顶，还得往下找去」): the one the reader is in
  // first, then the one that moved last, newest first — by what the server says (`lastActiveAt`) or by a ledger this list has since read
  // that shows something newer, so a conversation that was just started puts its project where it belongs without a reload. The list
  // used to be by pinyin, with the two module groups at the end, below every ordinary project.
  const ordered = useMemo(() => {
    const stamped = shown.map((stored) => {
      const canonical = geoProjectIds.has(stored.id) ? geoProjectLabel(stored) : null;
      const project = canonical ? { ...stored, name: canonical } : stored;
      const entry = byProject[project.id];
      const newest = Math.max(projectActivity(project), ...(entry?.status === "ready" ? entry.runs.map(runMoment) : []));
      return Number.isFinite(newest) && newest > 0 ? { ...project, lastActiveAt: new Date(newest).toISOString() } : project;
    });
    return sortProjects(stamped, currentId);
  }, [shown, byProject, currentId, geoProjectIds]);
  // Two projects of one name are told apart by the day they were made (`projectLabels`); the stored name is what a rename starts from.
  const labels = useMemo(() => projectLabels(ordered), [ordered]);
  // All projects share one level; their icon identifies the module without another disclosure.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const row = rootRef.current?.querySelector<HTMLElement>("[data-current-project]");
      row?.scrollIntoView?.({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [currentId]);

  // The current project opens by default, and is then remembered as open,
  // so switching away does not fold it behind the reader's back — the
  // kernel's list does the same.
  useEffect(() => {
    if (initiallyCollapsed) return;
    setExpanded((map) => (Object.hasOwn(map, currentId) ? map : { ...map, [currentId]: true }));
  }, [currentId, initiallyCollapsed]);
  // Only the account's projects are remembered; a deleted one is forgotten.
  useEffect(() => {
    if (!known) return;
    setExpanded((map) => {
      const kept = Object.fromEntries(Object.entries(map).filter(([projectId]) => known.has(projectId)));
      return Object.keys(kept).length === Object.keys(map).length ? map : kept;
    });
  }, [known]);
  useEffect(() => {
    if (!initiallyCollapsed) writeExpanded(expanded);
  }, [expanded, initiallyCollapsed]);

  // Said once, politely, for a screen reader: a switch moves every page, and
  // nothing on the page itself says which project it is now.
  const announced = useRef(currentId);
  useEffect(() => {
    if (announced.current === currentId) return;
    announced.current = currentId;
    const project = projects.find((candidate) => candidate.id === currentId);
    if (project) setAnnouncement(`已切换到项目“${labelOf(labels, project)}”`);
  }, [currentId, projects, labels]);

  // Opening another project's task swaps its button for a link (the project
  // is current now), which takes the keyboard focus with it. Give it back to
  // the same task's row — only if nothing else has taken it meanwhile.
  useLayoutEffect(() => {
    if (!refocus || refocus.projectId !== currentId || searchOpen) return;
    const row = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-task-key]") ?? [])]
      .find((element) => element.dataset.taskKey === refocus.key);
    const active = document.activeElement;
    if (row && (!active || active === document.body || !active.isConnected)) row.focus();
    setRefocus(null);
  }, [refocus, currentId, searchOpen]);

  /** Starts another project's runtime while the pointer or keyboard is on its
   *  group, so opening one of its conversations does not wait for a cold start. Called
   *  on every hover: the rate is `warmWebRuntime`'s own to keep. */
  const warm = useCallback((projectId: string) => {
    if (projectId !== useProjectStore.getState().currentId) warmWebRuntime(projectId, { speculative: true });
  }, []);

  /**
   * Go somewhere in a project: at once in the current one, or by switching
   * the shell to another first. `destination` is called only once the shell
   * is there, because what it mints — a new task's intent — names the project
   * it was minted in.
   */
  const go = (projectId: string, destination: Destination) => {
    setFailures((map) => without(map, projectId));
    if (projectId === useProjectStore.getState().currentId) {
      // Also stands down a switch to another project still waiting on its
      // answer: this click came later, and it is the one meant.
      void select(projectId);
      const { to, state } = destination();
      navigate(to.startsWith("/app/chat") ? scopedConversationPath(to, projectId) : to, { state: to.startsWith("/app/chat") ? { ...conversationNavigationState(state, projectId), ...state } : state });
      return;
    }
    void select(projectId, () => {
      const { to, state } = destination();
      navigate(to.startsWith("/app/chat") ? scopedConversationPath(to, projectId) : to, { state: to.startsWith("/app/chat") ? { ...conversationNavigationState(state, projectId), ...state } : state, flushSync: true });
    }).catch((reason: unknown) => {
      setRefocus((pending) => (pending?.projectId === projectId ? null : pending));
      setFailures((map) => ({ ...map, [projectId]: webErrorMessage(reason, { fallback: "无法切换到这个项目，请稍后重试。" }) }));
    });
  };

  const openTask = (projectId: string, run: WebAgentRun, row: HTMLElement | null, address?: string) => {
    // A study's own conversation opens the study's conversation view; every other one is the chat surface's.
    const geoId = geoProjectAssociation(projectId)?.id;
    const to = address ?? (geoId ? geoChatPath(geoId, run.sessionId) : taskTarget(run));
    if (!to) return;
    if (row && row === document.activeElement && projectId !== currentId) setRefocus({ projectId, key: taskKey(projectId, run) });
    go(projectId, () => ({ to }));
  };

  const startTask = (projectId: string) => {
    if (!geoClassificationReady || geoProjectIds.has(projectId)) return;
    setExpanded((map) => ({ ...map, [projectId]: true }));
    go(projectId, () => {
      const intent = newRuntimeUiIntent();
      return { to: "/app/chat", state: { runtimeUiIntent: prepareRuntimeUiIntent(intent) } };
    });
  };

  const toggle = (projectId: string) => {
    const open = !isExpanded(projectId);
    setExpanded((map) => ({ ...map, [projectId]: open }));
    // Opening a group is the strongest signal short of a click that one of its
    // conversations is about to be read, and a cold runtime takes about five
    // seconds to come up (2026-09-19 measurement). `warmWebRuntime` keeps its
    // own rate, so this can fire on every toggle.
    if (open) warm(projectId);
    // Closing a group also folds its long list again, as the kernel's does.
    if (!open) {
      setShowAll((set) => {
        if (!set.has(projectId)) return set;
        const next = new Set(set);
        next.delete(projectId);
        return next;
      });
    }
  };

  const toggleShowAll = (projectId: string) => {
    setShowAll((set) => {
      const next = new Set(set);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const closeSearch = (returnFocus: boolean) => {
    setQuery("");
    setSearchOpen(false);
    if (returnFocus) requestAnimationFrame(() => searchButtonRef.current?.focus());
  };

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    if (creating) newNameRef.current?.focus();
  }, [creating]);

  const submitNew = async () => {
    const problem = projectNameProblem(draftName);
    if (problem) {
      setCreateError(problem);
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    let project: WebProject;
    try {
      project = await create(draftName);
    } catch (reason) {
      setCreateError(projectErrorMessage(reason, projects.length, "无法创建项目，请稍后重试。"));
      setCreateBusy(false);
      return;
    }
    setCreateBusy(false);
    setCreating(false);
    setDraftName("");
    // A new project changes the classification input. Wait for the new list before admitting any session creation.
    if (geo) setSavedProjectNotice(`项目“${project.name}”已保存。项目归属确认后，可在项目旁新建对话；如确认失败，请重试。`);
    else startTask(project.id);
  };

  const needle = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!needle) return [];
    const found: Array<{ project: WebProject; conversation: Conversation }> = [];
    for (const project of listed) {
      const entry = byProject[project.id];
      if (entry?.status !== "ready") continue;
      for (const conversation of groupConversations(entry.runs.filter((run) => taskTarget(run) != null))) {
        if (conversation.runs.some((run) => runTitle(run).toLowerCase().includes(needle))) found.push({ project, conversation });
      }
    }
    return found.sort((a, b) => runMoment(b.conversation.lead) - runMoment(a.conversation.lead));
  }, [needle, listed, byProject]);
  // The sessions of the current project that are the platform's own back office (a task's re-checks): the kernel's full-text search finds
  // them as it finds any session, and they are not conversations to be offered.
  const currentRuns = byProject[currentId];
  const backOfficeSessionIds = useMemo(
    () => new Set(currentRuns?.status === "ready" ? currentRuns.runs.filter((run) => !isConversationRun(run)).map((run) => run.sessionId) : []),
    [currentRuns],
  );
  // The search reads what has been loaded; the rest is one click away rather
  // than read behind the reader's back on every keystroke.
  const unsearched = listed.filter((project) => byProject[project.id]?.status !== "ready");
  const unsearchedLoading = unsearched.some((project) => byProject[project.id]?.status === "loading");

  const openResult = (project: WebProject, run: WebAgentRun, row: HTMLElement | null) => {
    // Back in the tree, the task is where the reader can see it: its group
    // open, and the long list unfolded if it sits past the first rows.
    const entry = byProject[project.id];
    const index = entry?.status === "ready"
      ? groupConversations(entry.runs.filter((candidate) => taskTarget(candidate) != null)).findIndex((candidate) => candidate.sessionId === run.sessionId)
      : -1;
    setExpanded((map) => ({ ...map, [project.id]: true }));
    if (index >= COLLAPSED_TASK_ROWS) setShowAll((set) => new Set(set).add(project.id));
    const geoId = geoProjectAssociation(project.id)?.id;
    const to = geoId ? geoChatPath(geoId, run.sessionId) : taskTarget(run);
    if (!to) return;
    if (row && row === document.activeElement) setRefocus({ projectId: project.id, key: taskKey(project.id, run) });
    closeSearch(false);
    go(project.id, () => ({ to }));
  };

  // A conversation the reader has just begun and has not yet said a word in is not in the ledger, so it had no row: the one the
  // address names (`/app/chat/:id`, or the intent of a 「新对话」) is remembered, and its row is drawn until the ledger has it.
  const intent = runtimeUiIntentFromState(location.state, currentId);
  const newSession = useRef<string | null>(null);
  if (intent?.kind === "create") newSession.current = intent.sessionId;
  const onChatSurface = location.pathname === "/app/chat" || location.pathname.startsWith("/app/chat/") || geoIdFromChatPath(location.pathname) !== null;
  const addressed = onChatSurface ? (chatSessionId(location.pathname) ?? (geoIdFromChatPath(location.pathname) ? location.pathname.split("/")[5] : null) ?? intent?.sessionId ?? null) : null;
  const pendingSession = addressed !== null && addressed === newSession.current ? addressed : null;

  const renderProject = (project: WebProject) => {
    const entry = byProject[project.id];
    const rows = entry?.status === "ready" ? groupConversations(entry.runs.filter((run) => taskTarget(run) != null)) : null;
    const isCurrent = project.id === currentId;
    // A study project: its own conversation's row opens the study's conversation view, not the chat surface.
    const held = openStudy && openStudy.projectId === project.id ? openStudy : null;
    const studyId = studyOf.get(project.id) ?? held?.studyId ?? null;
    const studySession = studyId && rows ? studyConversationOf(rows, held?.sessionId) : null;
    let placeholder: { to: string } | null = null;
    if (rows && isCurrent) {
      if (studyId && held && !rows.some(row => row.sessionId === held.sessionId)) placeholder = { to: vcrChatPath(studyId) };
      else if (pendingSession && !rows.some((row) => row.sessionId === pendingSession)) placeholder = { to: geoIdFromChatPath(location.pathname) ? location.pathname : chatSessionId(location.pathname) ? chatPath(pendingSession) : "/app/chat" };
    }
    return (
      <ProjectGroup
        key={project.id}
        project={project}
        compact={Boolean(studyScope)}
        canCreate={geoClassificationReady}
        label={labelOf(labels, project)}
        geo={geoProjectIds.has(project.id)}
        geoId={geoProjectIds.has(project.id) ? geoProjectAssociation(project.id)?.id ?? null : null}
        vcr={vcrProjectIds.has(project.id) || vcrDraftIds.has(project.id)}
        current={isCurrent}
        standIn={projects.length === 0}
        expanded={Boolean(studyScope) || isExpanded(project.id)}
        showAll={showAll.has(project.id)}
        runs={entry}
        switching={switching === project.id}
        failure={failures[project.id] ?? null}
        calculationId={calculations.get(project.id) ?? null}
        studyId={studyId}
        studySession={studySession}
        placeholder={placeholder}
        isPath={(to) => isCurrent && location.pathname === to}
        isOpen={(run) => isCurrent && isOpenTask(run, location.pathname)}
        onToggle={() => toggle(project.id)}
        onShowAll={() => toggleShowAll(project.id)}
        onNewTask={() => startTask(project.id)}
        onRename={async (name) => { await rename(project.id, name); }}
        renameFailure={(reason) => projectErrorMessage(reason, projects.length, "项目名没有改成功，请稍后重试。")}
        onOpenTask={(run, row, address) => openTask(project.id, run, row, address)}
        onRetry={() => read(project.id)}
        onWarm={() => warm(project.id)}
      />
    );
  };

  const header = <div className={cn("flex h-control shrink-0 items-center gap-0.5", headerActionsTarget && !searchOpen ? "px-0" : "px-3", hideHeading && !searchOpen && "justify-end")}>
        {/* The heading stays in the tree while the search box has the row:
          * it is the section's name either way. */}
        <h2
          id={headingId}
          className={cn("min-w-0 flex-1 px-2 text-caption text-text-3", (searchOpen || hideHeading) && "sr-only")}
        >
          项目
        </h2>
        {searchOpen ? (
          <div
            className="relative flex min-w-0 flex-1 items-center"
            onBlur={(event) => {
              // An empty search box folds away when the keyboard or pointer
              // leaves it, as the kernel's does; one with a query stays.
              if (!needle && !event.currentTarget.contains(event.relatedTarget as Node | null)) closeSearch(false);
            }}
          >
            <Search size={16} className="pointer-events-none absolute left-2 text-text-3" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              value={query}
              aria-label="搜索对话"
              placeholder="搜索对话"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || isComposingKey(event)) return;
                event.preventDefault();
                closeSearch(true);
              }}
              className={inputClasses({ className: "bg-bg pl-8 pr-8 [&::-webkit-search-cancel-button]:hidden" })}
            />
            <IconButton icon={X} label="清除搜索" size="sm" onClick={() => closeSearch(true)} className="absolute right-1" />
          </div>
        ) : (
          <>
            {!hideSearch && <IconButton
              size={headerActionsTarget ? "sm" : undefined}
              ref={searchButtonRef}
              icon={Search}
              label="搜索对话"
              onClick={() => { setCreating(false); setSearchOpen(true); }}
            />}
            {/* The everyday two. Export, rename and delete of a project live
              * in 设置 → 项目 (2026-09-23 plan §5.2). */}
            <IconButton
              icon={Plus}
              size={headerActionsTarget ? "sm" : undefined}
              label="新建项目"
              aria-expanded={creating}
              onClick={() => { setCreating((open) => !open); setCreateError(null); }}
            />
          </>
        )}
      </div>;

  return (
    <section
      ref={rootRef}
      aria-labelledby={studyScope ? undefined : headingId}
      aria-label={studyScope ? "研究对话" : undefined}
      className={cn("flex shrink-0 flex-col", !hideHeading && "mt-4")}
    >
      {!studyScope && (headerActionsTarget && !searchOpen ? createPortal(header, headerActionsTarget) : header)}

      {creating && !searchOpen && (
        <form
          className="shrink-0 px-3 pb-2"
          onSubmit={(event) => { event.preventDefault(); void submitNew(); }}
        >
          <label className="sr-only" htmlFor={newNameId}>新项目名</label>
          <input
            id={newNameId}
            ref={newNameRef}
            value={draftName}
            maxLength={PROJECT_NAME_MAX}
            disabled={createBusy}
            placeholder="项目名，回车创建"
            onChange={(event) => { setDraftName(event.target.value); setCreateError(null); }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || isComposingKey(event)) return;
              event.preventDefault();
              setCreating(false);
              setDraftName("");
              setCreateError(null);
            }}
            className={inputClasses()}
          />
          {createError && <p role="alert" className="mt-1 px-2 text-caption text-error">{createError}</p>}
        </form>
      )}

      <div className="px-3 pb-2">
        {geoClassificationError && <div role="alert" className="px-2 py-1 text-caption text-error">项目归属暂时无法确认，项目级新建对话暂不可用。 <button type="button" className="text-link hover:underline" onClick={retryGeoClassification}>重试确认</button></div>}
        {savedProjectNotice && <p role="status" className="px-2 py-1 text-caption text-text-3">{savedProjectNotice}</p>}
        {error && (
          <div role="alert" className="flex items-center gap-2 px-2 py-1 text-caption text-error">
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" onClick={() => void load()} className="shrink-0 rounded px-1 text-link hover:underline">重试</button>
          </div>
        )}
        {needle ? (
          <>
            {Object.entries(failures).map(([projectId, message]) => (
              <p key={projectId} role="alert" className="px-2 py-1 text-caption text-error">{message}</p>
            ))}
            {results.length > 0 && (
              <ul aria-label="搜索结果" className="flex flex-col">
                {results.slice(0, SEARCH_RESULTS_MAX).map(({ project, conversation }) => (
                  <li key={taskKey(project.id, conversation.lead)}>
                    <TaskRow
                      conversation={conversation}
                      projectId={project.id}
                      projectName={labelOf(labels, project)}
                      current={project.id === currentId}
                      active={project.id === currentId && isOpenTask(conversation.lead, location.pathname)}
                      withProject
                      onOpen={(row) => openResult(project, conversation.lead, row)}
                      onWarm={() => warm(project.id)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {results.length === 0 && !unsearchedLoading && <p className="px-2 py-2 text-caption text-muted">没有匹配的对话</p>}
            {results.length > SEARCH_RESULTS_MAX && (
              <p className="px-2 py-1 text-caption text-text-3">仅显示前 {SEARCH_RESULTS_MAX} 条</p>
            )}
            {unsearchedLoading && <p role="status" className="px-2 py-1 text-caption text-muted">正在读取其余项目的对话</p>}
            {!unsearchedLoading && unsearched.length > 0 && (
              <button
                type="button"
                onClick={() => { for (const project of unsearched) read(project.id); }}
                className="mx-2 my-1 rounded text-left text-caption text-link hover:underline"
              >
                在其余 {unsearched.length} 个项目中查找
              </button>
            )}
            {!(excludeDefault && currentId === "default") && <ConversationMatches
              query={query}
              shownSessionIds={new Set(results.filter(({ project }) => project.id === currentId).map(({ conversation }) => conversation.sessionId))}
              hiddenSessionIds={backOfficeSessionIds}
            />}
          </>
        ) : (
          <>
            {loading && projects.length === 0 && !error && (
              <p className="px-2 py-1 text-caption text-muted">正在读取项目</p>
            )}
            {excludeDefault && !loading && !error && ordered.length === 0 && <p className="px-2 py-2 text-caption text-text-3">暂无项目</p>}
            {(projects.length > 0 || error) && (
              <ul id={projectListId} aria-label="项目列表" data-project-list="" className={cn("flex flex-col gap-1", limitProjects && allProjects && "overflow-y-auto")}
                style={limitProjects && allProjects ? { maxHeight: "calc(10 * var(--height-control) + 9 * 0.25rem)" } : undefined}>
                {(limitProjects && !allProjects ? ordered.slice(0, 5) : ordered).map(renderProject)}
              </ul>
            )}
            {limitProjects && ordered.length > 5 && <button type="button" aria-controls={projectListId} aria-expanded={allProjects}
              onClick={() => setAllProjects(value => !value)} className="mx-2 my-1 rounded px-2 py-1 text-left text-caption text-link hover:underline">
              {allProjects ? "收起项目" : "全部展开"}
            </button>}
          </>
        )}
      </div>
      <span className="sr-only" aria-live="polite">{announcement}</span>
    </section>
  );
}

/**
 * One project: its header row, and its conversations when open.
 *
 * The header is a disclosure button with its two actions beside it rather
 * than inside it — a control may not contain another. The actions show on
 * hover and on keyboard focus, and always on a touch screen, where there is
 * no hover to reveal them.
 */
function ProjectGroup({
  project,
  compact,
  canCreate,
  label,
  geo,
  geoId,
  vcr,
  current,
  standIn,
  expanded,
  showAll,
  runs,
  switching,
  failure,
  studyId,
  calculationId,
  studySession,
  placeholder,
  isPath,
  isOpen,
  onToggle,
  onShowAll,
  onNewTask,
  onRename,
  renameFailure,
  onOpenTask,
  onRetry,
  onWarm,
}: {
  project: WebProject;
  compact: boolean;
  canCreate: boolean;
  /** What the project is called on screen: its name, told apart from a namesake by its start day. */
  label: string;
  /** A GEO project: the radar instead of the folder. */
  geo: boolean;
  geoId: string | null;
  /** A 虚拟临床研究 study: the people icon instead of the folder. */
  vcr: boolean;
  current: boolean;
  /** The group shown for the tab's project while the list cannot be read:
   *  named 「当前项目」, and not renamable, since its real name is unknown. */
  standIn: boolean;
  expanded: boolean;
  showAll: boolean;
  runs: ProjectRuns | undefined;
  /** A switch to this project is waiting on its answer. */
  switching: boolean;
  failure: string | null;
  /** The study this project is, and which of its conversations is the study's own (its row opens the study's conversation view). */
  studyId: string | null;
  calculationId: string | null;
  studySession: string | null;
  /** A conversation begun and not yet spoken in has no run in the ledger: its row is drawn from here, where the address says it is. */
  placeholder: { to: string } | null;
  /** Whether the address is exactly this one, in this project. */
  isPath: (to: string) => boolean;
  isOpen: (run: WebAgentRun) => boolean;
  onToggle: () => void;
  onShowAll: () => void;
  onNewTask: () => void;
  onRename: (name: string) => Promise<void>;
  renameFailure: (reason: unknown) => string;
  onOpenTask: (run: WebAgentRun, row: HTMLElement | null, address?: string) => void;
  onRetry: () => void;
  onWarm: () => void;
}) {
  const listId = useId();
  const renameId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const running = runs?.status === "ready" && runs.runs.some(isRunning);
  const Icon = geo ? Radar : vcr ? UsersRound : expanded ? FolderOpen : Folder;

  useEffect(() => {
    if (!renaming) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renaming]);

  const endRename = () => {
    setRenaming(false);
    setRenameError(null);
    requestAnimationFrame(() => toggleRef.current?.focus());
  };

  const submitRename = async () => {
    const problem = projectNameProblem(draft);
    if (problem) {
      setRenameError(problem);
      return;
    }
    if (draft.trim() === project.name) {
      endRename();
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await onRename(draft);
      endRename();
    } catch (reason) {
      setRenameError(renameFailure(reason));
    } finally {
      setRenameBusy(false);
    }
  };

  // One row per conversation; a run whose session was never recorded has no
  // conversation to open.
  const rows = runs?.status === "ready" ? groupConversations(runs.runs.filter((run) => taskTarget(run) != null)) : [];
  const shown = showAll ? rows : rows.slice(0, COLLAPSED_TASK_ROWS);
  const hidden = rows.length - Math.min(rows.length, COLLAPSED_TASK_ROWS);
  const labelParts = projectLabelParts(label);
  const status = [current && !standIn && "当前项目", switching && "正在切换", running && "有对话正在运行"].filter(Boolean).join("，");

  return (
    // Hovering or focusing another project's group starts its runtime ahead of
    // a click (`warmWebRuntime`, which keeps its own rate).
    <li
      data-project-id={project.id}
      data-current-project={current ? "" : undefined}
      onPointerEnter={current ? undefined : onWarm}
      onFocus={current ? undefined : onWarm}
    >
      {!compact && (renaming ? (
        <form
          className="flex h-control items-center gap-1 pl-1"
          onSubmit={(event) => { event.preventDefault(); void submitRename(); }}
        >
          <label className="sr-only" htmlFor={renameId}>新的项目名</label>
          <input
            id={renameId}
            ref={renameRef}
            value={draft}
            maxLength={PROJECT_NAME_MAX}
            disabled={renameBusy}
            onChange={(event) => { setDraft(event.target.value); setRenameError(null); }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || isComposingKey(event)) return;
              event.preventDefault();
              endRename();
            }}
            className={inputClasses({ size: "sm", className: "min-w-0 flex-1 px-2" })}
          />
          <Button type="submit" variant="text" size="sm" disabled={renameBusy}>
            保存
          </Button>
        </form>
      ) : (
        <div className="group/project relative">
          <Tooltip content={label} kind="label" whenTruncated>
            <button
              ref={toggleRef}
              type="button"
              aria-label={`${label}${status ? `（${status}）` : ""}`}
              aria-expanded={expanded}
              aria-controls={expanded ? listId : undefined}
              aria-busy={switching || undefined}
              onClick={onToggle}
              className={navItemClasses({
                current,
                className: cn("gap-1.5 pl-1 group-hover/project:pr-16 group-focus-within/project:pr-16 max-lg:pr-16", !current && "text-text-2"),
              })}
            >
              <ChevronRight
                size={16}
                className={cn("shrink-0 text-muted transition-transform duration-fast", expanded && "rotate-90")}
                aria-hidden="true"
              />
              <Icon size={16} className={cn("shrink-0", current ? "text-accent" : "text-muted")} aria-hidden="true" />
              <span className="flex min-w-0 flex-1"><span className="truncate">{labelParts.prefix}</span>{labelParts.tail && <span className="shrink-0">{labelParts.tail}</span>}</span>
              {switching ? (
                <Loader2 size={16} className="shrink-0 animate-spin text-muted motion-reduce:animate-none" aria-hidden="true" />
              ) : running && (
                <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-dot-running motion-reduce:animate-none" aria-hidden="true" />
              )}
              {status && <span className="sr-only">（{status}）</span>}
            </button>
          </Tooltip>
          <span className="absolute inset-y-0 right-1 flex items-center gap-0.5 opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100 max-lg:opacity-100">
            {/* A plus, as the kernel's list has it: the pen-in-a-square of
              * 「新对话」 sat beside the rename pencil as its near twin. The
              * row's two actions are a list row's icon buttons (28). */}
            {!geo && canCreate && <IconButton icon={Plus} size="sm" label={`在“${label}”新建对话`} title="在此项目新建对话" onClick={onNewTask} />}
            {!standIn && (
              <IconButton
                icon={Pencil}
                size="sm"
                label={`重命名项目“${label}”`}
                title="重命名"
                onClick={() => { setDraft(project.name); setRenameError(null); setRenaming(true); }}
              />
            )}
          </span>
        </div>
      ))}
      {renameError && <p role="alert" className="px-2 py-1 text-caption text-error">{renameError}</p>}
      {failure && <p role="alert" className="py-1 pl-7 pr-2 text-caption text-error">{failure}</p>}
      {expanded && geo && geoId && <Link to={`/app/geo/${encodeURIComponent(geoId)}`} className="ml-8 rounded text-ui text-link hover:underline">打开 GEO 项目</Link>}
      {expanded && calculationId && <Link to={vcrCalculationPath(calculationId)} className="ml-8 rounded text-ui text-link hover:underline">打开计算空间</Link>}
      {expanded && (
        <ul id={listId} aria-label={`“${label}”的对话`} className="mt-0.5 flex flex-col">
          {(runs === undefined || runs.status === "loading") && (
            <li className="py-1 pl-11 pr-2 text-caption text-muted">正在读取</li>
          )}
          {runs?.status === "failed" && (
            <li className="flex items-center gap-2 py-1 pl-11 pr-2 text-caption text-muted">
              <span className="min-w-0 flex-1">这个项目的对话暂时读不到</span>
              <button type="button" onClick={onRetry} className="shrink-0 rounded px-1 text-link hover:underline">重试</button>
            </li>
          )}
          {runs?.status === "ready" && runs.refreshFailed && (
            <li className="flex items-center gap-2 py-1 pl-11 pr-2 text-caption text-muted">
              <span className="min-w-0 flex-1">未能刷新</span>
              <button type="button" onClick={onRetry} className="shrink-0 rounded px-1 text-link hover:underline">重试</button>
            </li>
          )}
          {runs?.status === "ready" && rows.length === 0 && !placeholder && (
            <li className="py-1 pl-11 pr-2 text-caption text-muted">还没有对话</li>
          )}
          {placeholder && (
            <li>
              <Link to={placeholder.to} aria-current={isPath(placeholder.to) ? "page" : undefined} data-conversation-placeholder="" className={navItemClasses({ current: isPath(placeholder.to), className: "pl-7" })}>
                <span className="min-w-0 flex-1 truncate text-ui text-text">新对话</span>
              </Link>
            </li>
          )}
          {shown.map((conversation) => {
            // The study's own conversation is a view of the study's page; every other conversation of its project is the chat surface's.
            const address = geoId ? geoChatPath(geoId, conversation.sessionId) : studyId && conversation.sessionId === studySession ? vcrChatPath(studyId) : scopedConversationPath(chatPath(conversation.sessionId), project.id);
            return (
              <li key={conversation.sessionId}>
                <TaskRow
                  conversation={conversation}
                  projectId={project.id}
                  projectName={label}
                  current={current}
                  to={address}
                  active={address ? isPath(address.split("?")[0]) : isOpen(conversation.lead)}
                  onOpen={(row) => onOpenTask(conversation.lead, row, address)}
                />
              </li>
            );
          })}
          {hidden > 0 && (
            <li>
              <button
                type="button"
                aria-expanded={showAll}
                onClick={onShowAll}
                className={navItemClasses({ className: "pl-7 text-text-3 hover:text-text" })}
              >
                <span className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                {showAll ? "收起" : `展开其余 ${hidden} 条对话`}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

/**
 * One conversation: one line — its title, and at the end the time, or the one
 * mark it may carry (2026-09-23 plan §5.2). A spinner while it works; a small
 * dot once it has finished and nobody has opened it since; nothing otherwise.
 * 「已交付 · 有结论未逐字核对」 used to be a second line under every row: the
 * verification belongs to the report, and the list's job is to say which
 * conversation is which and which one wants you. In the search results the
 * project's name takes the time's place, because the results mix projects.
 *
 * A run whose session was never recorded has no conversation to open and is
 * not listed. The 「⋯」 beside a row (`ConversationMenu`) — stop, rename,
 * archive, delete — is offered for the project the shell is in, because every
 * one of those acts on that project's runtime.
 */
function TaskRow({
  conversation,
  projectId,
  projectName,
  current,
  to,
  active,
  withProject = false,
  onOpen,
  onWarm,
}: {
  conversation: Conversation;
  projectId: string;
  projectName: string;
  /** The conversation belongs to the project the shell is in. */
  current: boolean;
  /** Where its row goes when it is not the chat surface's address (a study's own conversation). */
  to?: string;
  /** This conversation is the one on screen. */
  active: boolean;
  withProject?: boolean;
  onOpen: (row: HTMLElement | null) => void;
  onWarm?: () => void;
}) {
  const run = conversation.lead;
  useRunsSeenVersion();
  useEffect(() => {
    if (active) markRunSeen(run);
  }, [active, run]);
  // The dates beside two conversations that began alike tell them apart, but the title is cut at the row's edge: the whole of it is the
  // tooltip's, opened while it is cut (pointer or keyboard focus). A row of another project already says where a click goes, so it
  // measures its line when the pointer or the focus arrives and adds the title to that sentence.
  const [cut, setCut] = useState(false);
  const measure = (element: Element) => setCut(isTruncated(element));
  const target = to ?? taskTarget(run);
  if (!target) return null;
  const running = conversation.runs.some(isRunning);
  const unseen = !active && isRunUnseen(run);
  const className = navItemClasses({ current: active, className: "pl-7" });
  const content = (
    <>
      <span className={cn("min-w-0 flex-1 truncate text-ui", unseen ? "font-semibold text-text" : "text-text")}>{runTitle(conversation.titleRun)}</span>
      {running ? (
        <Loader2 size={16} className="shrink-0 animate-spin text-text-3 motion-reduce:animate-none" aria-label="进行中" />
      ) : (
        <span className={cn("flex shrink-0 items-center gap-1.5", current && "group-hover/task:invisible group-focus-within/task:invisible")}>
          {unseen && <span className="h-1.5 w-1.5 rounded-full bg-accent" role="img" aria-label="未打开" />}
          <span className="max-w-24 truncate text-meta tabular-nums text-text-3">
            {withProject ? projectName : <Tooltip content={runMoment(run) ? formatDateTime(runMoment(run)) : ""}><time dateTime={runMoment(run) ? new Date(runMoment(run)).toISOString() : undefined} aria-label={runMoment(run) ? formatDateTime(runMoment(run)) : undefined}>{compactTime(runMoment(run))}</time></Tooltip>}
          </span>
        </span>
      )}
    </>
  );
  const title = runTitle(conversation.titleRun);
  const row = current ? (
    <Tooltip content={title} kind="label" whenTruncated>
      <Link
        to={target}
        data-task-key={taskKey(projectId, run)}
        aria-current={active ? "page" : undefined}
        onClick={(event) => {
          // A modified click is the browser's to handle — that is the whole
          // point of this being a link.
          if (event.defaultPrevented || event.button !== 0) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen(event.currentTarget);
        }}
        className={className}
      >
        {content}
      </Link>
    </Tooltip>
  ) : (
    <Tooltip content={cut ? `${title} · 切换到“${projectName}”并打开` : `切换到“${projectName}”并打开`}>
      <button
        type="button"
        data-task-key={taskKey(projectId, run)}
        onClick={(event) => onOpen(event.currentTarget)}
        onPointerEnter={(event) => { measure(event.currentTarget); onWarm?.(); }}
        onFocus={(event) => { measure(event.currentTarget); onWarm?.(); }}
        className={className}
      >
        {content}
      </button>
    </Tooltip>
  );
  if (!current) return row;
  return (
    <div className="group/task relative">
      {row}
      <span className="absolute inset-y-0 right-1 flex items-center opacity-0 group-hover/task:opacity-100 group-focus-within/task:opacity-100 max-lg:opacity-100">
        <ConversationMenu conversation={conversation} overlayOwner="sidebar" />
      </span>
    </div>
  );
}
