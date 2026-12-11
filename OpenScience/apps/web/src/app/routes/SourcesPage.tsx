import { WebApiError } from "@/lib/apiClient";
import { sessionGeneration, sessionOwner, StaleSessionError, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { Combobox } from "@/components/ui/Combobox";
import { FileDrop, type FileDropItem } from "@/components/ui/FileDrop";
import { FormDialog } from "@/components/ui/FormDialog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from "react-router";
import { ChevronLeft, Cloud, FileUp, Folder, Globe, Plus, Search, Star, StickyNote, Upload } from "lucide-react";
import { MEMORY_OVERVIEW_ADDRESS } from "@/components/memory/memoryTabs";
import { SOURCE_KINDS } from "@evimed/domain";
import { fetchWebMe, getWebProjectId, hasWebApi, webErrorMessage } from "@/lib/apiClient";
import { cn } from "@/lib/cn";
import { useProjectStore } from "@/lib/projects";
import { prepareRuntimeUiIntent, newRuntimeUiIntent } from "@/lib/runtimeUiNavigation";
import { removeDocument, refetchSource, retrySource, uploadPersonalFile, type SourceCounts, type SourceKind, type SourceRecord } from "@/lib/sourceClient";
import { productErrorMessage } from "@/lib/productClient";
import { pickFiles, uploadFilesToWorkspace } from "@/lib/backend";
import { KNOWLEDGE_BASE_ACCEPT, KNOWLEDGE_BASE_UPLOAD_HINT, partitionKnowledgeBaseFiles } from "@/lib/knowledgeBaseFiles";
import { legacySourceParam, listParams, listPath, readListState, readerPath, recallListPosition, rememberListPosition, stateForView, viewOf, type KnowledgeListState } from "@/lib/knowledgeNav";
import { useFileDrop } from "@/lib/useFileDrop";
import { toast } from "@/lib/toast";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import type { FilterOption } from "@/components/ui/FilterChips";
import { List } from "@/components/ui/ListRow";
import { MasterDetail, type MasterDetailState } from "@/components/ui/MasterDetail";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { ShowMore } from "@/components/ui/ShowMore";
import { Toolbar, type ToolbarFilter, type ToolbarProps } from "@/components/ui/Toolbar";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { FilesSkeleton } from "@/components/cards/Skeletons";
import { PageHeader } from "@/components/layout/PageHeader";
import { PageShell } from "@/components/layout/PageShell";
import { StateScreen } from "@/components/ui/StateScreen";
import { AddLinkDialog, NewNoteDialog } from "@/components/sources/AddEntryDialogs";
import { AppliesToDialog, conversationProjects } from "@/components/sources/AppliesTo";
import { ConversationProjectDialog } from "@/components/sources/ConversationProjectDialog";
import { DeleteDocumentDialog } from "@/components/sources/DeleteDocumentDialog";
import { ProjectList, KnowledgeViews } from "@/components/sources/KnowledgeColumn";
import { LibraryDriveImport } from "@/components/sources/LibraryDriveImport";
import { ProjectKnowledge, usePagesOffered } from "@/components/sources/ProjectKnowledge";
import { SourceReader } from "@/components/sources/SourceReader";
import { SourceRow } from "@/components/sources/SourceRow";
import { PERSONAL_DESTINATION, destinationHint, isUsable } from "@/components/sources/sourceView";
import { PAGE_SIZE, useDocumentList } from "@/components/sources/useDocumentList";
import { useDriveEntry } from "@/components/sources/useDriveEntry";
import { useProjectGroups } from "@/components/sources/useProjectGroups";
import { CollectionColumn, CollectionFailure, CollectionToolbar } from "@/components/sources/CollectionColumn";
import { CollectionLibraryAction } from "@/components/sources/CollectionLibraryAction";
import { FrontierCollections } from "@/components/sources/FrontierCollections";
import { EvimedSearchReader, EvimedSearchReaderSkeleton } from "@/components/search/EvimedSearchReader";
import { EvimedReaderBack } from "@/components/search/EvimedReaderBack";
import { useEvimedCollectionsState } from "@/lib/useEvimedCollectionsState";

/** The folder an upload lands in, under a project's base folder. */
const KNOWLEDGE_ROOT = "knowledge-base";
/** How long the search waits for the researcher to stop typing before it asks the server. */
const SEARCH_DEBOUNCE_MS = 250;
/** The list column's width beside the pane, and the least the pane is given: the page splits from their sum of its own width. */
const LIST_WIDTH = 400;
const PANE_MIN = 560;
/** The save-place option that is the account's own storage. */
const PERSONAL = "@personal";

/**
 * Component: SourcesPage; owner: H; rules: DS21, DS22.
 * Anatomy: Shared heading/navigation above the split list and reader for documents, collections and project views.
 * Variants: Account documents/collections and project pages/graph/outputs.
 * States: Each content view owns loading, empty, failure and populated states; unavailable collections never fetch records.
 * Hit area: Shared links, buttons, row selection and actions remain independent.
 * Keyboard: Native navigation and shared dialog focus; browser history restores addressed views.
 * Long content: Complete document titles and bounded readers; list text follows shared components.
 * Theme: Existing page, text, action and surface tokens.
 * Responsive: Documents and collections share split/swap reading; each list keeps its own scroll and controls.
 * Verification: SourcesPage, collection and address tests; live viewport and reader-return checks.
 *
 * 知识库: the documents a researcher hands EviMed to read — papers and guidelines, protocols, tables, a hospital's rules, a web page, a
 * note — which a conversation reads and cites. A master-detail page (T2): the list on the left, the chosen document read on the right.
 *
 * **Every document once.** The list is the account's documents, one row per file, whatever project holds them; there is no project to
 * choose at the top. Where a document takes effect is the document's own choice — each row says it (「生效于 所有项目」, or the project
 * names) and the words are the press that changes it (`AppliesToDialog`): every project, or the ones ticked, the projects that hold the file
 * staying checked. What the person adds from here (upload, a web link, a note, a drive document) is the account's own, which every project
 * reads, unless they pick a project in the dialog.
 *
 * **Five views**, as destinations in the address: 资料 is the list above; 收藏 is the account's saved search and Frontier records, kept separate from
 * imported readable documents. 知识页, 图谱 and 对话产出 are a project's —
 * what the platform compiled from its documents, the picture of it, and the files its conversations delivered — and in them the column
 * lists the projects and the pane shows the chosen one (`ProjectKnowledge`). The type, the search and the project are in the address, so a
 * reload, the back button and a link land on the page as it was, and a document is `/app/files/:sourceId` — the same page with that
 * document in the pane.
 *
 * Beside the list the pane shows the document in the address, or the first of the list when none is (not written to the address); with no
 * documents at all the pane is the recipe, and 「添加」 is there and not in the header, so the page has one solid button. Where the page has
 * no room for both (a phone, a narrow window) the list is the page, and a document opens as a page of its own with the way back to the list.
 *
 * A row says a state only while the document cannot be used yet (「正在读取」, a few seconds) or when it could not be read (「没能读取 ·
 * 重试」). Reading state is not a filter: nobody comes to the knowledge base to look for documents by the pipeline's progress.
 * Anatomy: List header, scrolling documents/projects and addressed detail.
 * Variants: Documents, knowledge pages, graph and conversation outputs.
 * States: Loading, empty, read failure, selected item and upload progress.
 * Hit area: Shared rows, buttons and menus own their targets.
 * Keyboard: Native links and shared controls retain their keyboard behavior.
 * Long content: Rows truncate titles; addressed readers own full content.
 * Theme: Existing semantic text, surface and selection roles.
 * Responsive: MasterDetail splits by available width; narrow views swap list/detail.
 * Verification: SourcesPage tests pin split project gutters and unchanged document/phone structure (DS05/DS13); live geometry remains separate.
 */
export function SourcesPage() {
  // A project switch in the sidebar repaints the page: the project views start from the sidebar's project.
  useProjectStore((state) => state.currentId);
  const { sourceId = "" } = useParams();
  const [params] = useSearchParams();
  const pagesOffered = usePagesOffered();
  const [collectionsOffer, setCollectionsOffer] = useState<"loading" | "on" | "off" | "error">("loading");
  const [frontierCollectionsOffer, setFrontierCollectionsOffer] = useState(false);
  const [offerRevision, retryOffer] = useState(0);
  useEffect(() => subscribeSessionBoundary(() => {
    setCollectionsOffer("loading");
    setFrontierCollectionsOffer(false);
    retryOffer(value => value + 1);
  }), []);
  useEffect(() => {
    let active = true;
    const generation = sessionGeneration();
    setCollectionsOffer("loading");
    setFrontierCollectionsOffer(false);
    Promise.resolve().then(() => fetchWebMe()).then(
      me => { if (active && generation === sessionGeneration()) { setCollectionsOffer(me?.features?.evimedSearch === true ? "on" : "off"); setFrontierCollectionsOffer(me?.features?.frontier === true); } },
      () => { if (active && generation === sessionGeneration()) setCollectionsOffer("error"); },
    );
    return () => { active = false; };
  }, [offerRevision]);
  // An imported source id never becomes a saved-record reference through unrelated query parameters.
  if (sourceId && params.get("view") === "collections") return <Navigate to={readerPath(sourceId, { scope: null, kind: null, q: "" })} replace />;
  // A document is opened at its own address. `?source=<id>` is not one of the list's parameters, but it names a document, so it lands on
  // that document's page (the drawer it used to open had no address at all).
  const legacy = legacySourceParam(params);
  if (legacy) return <Navigate to={readerPath(legacy, readListState(params))} replace />;
  return <KnowledgeBase sourceId={sourceId || null} collectionsOffer={collectionsOffer} frontierCollectionsOffer={frontierCollectionsOffer} onRetryOffer={() => retryOffer(value => value + 1)} pagesOffered={pagesOffered} />;
}

/** What a document count is: the platform's own compiled files are not among them. */
function documentTotal(tally: SourceCounts | null): number | null {
  return tally ? tally.all - (tally.wiki ?? 0) : null;
}

/** What a selection of documents asks: which project's conversation reads them. */
interface Choosing { sources: SourceRecord[] }

function KnowledgeBase({ sourceId, collectionsOffer, frontierCollectionsOffer, onRetryOffer, pagesOffered }: {
  sourceId: string | null; collectionsOffer: "loading" | "on" | "off" | "error"; frontierCollectionsOffer: boolean; onRetryOffer(): void; pagesOffered: boolean;
}) {
  const navigate = useNavigate();
  const selectProject = useProjectStore((state) => state.select);
  const projectsLoading = useProjectStore((state) => state.loading);
  const location = useLocation();
  const [cameFromMemory] = useState(() => (location.state as { fromMemory?: boolean } | null)?.fromMemory === true);
  const navigationType = useNavigationType();
  const currentProjectId = getWebProjectId();
  // The view, the type, the project and the search live in the address (E-8): a reload, the back button and a link all land on the
  // list as it was, and a document opened from it comes back to it.
  const [params, setParams] = useSearchParams();
  const listState = useMemo(() => readListState(params), [params]);
  const view = viewOf(listState);
  const kind = listState.kind;
  const update = useCallback((patch: Partial<KnowledgeListState>) => {
    setParams((current) => listParams({ ...readListState(current), ...patch }), { replace: true });
  }, [setParams]);
  // What is typed is the box's own until the researcher stops; the address follows, and an address changed from outside
  // (the back button between two lists) moves the box.
  const [query, setQuery] = useState(listState.q);
  const written = useRef(listState.q);
  useEffect(() => {
    // Address/view changes cancel the pending write, including a quick return to the same view.
    const next = query.trim();
    if (view === "collections" || next === listState.q) return undefined;
    const timer = setTimeout(() => { written.current = next; update({ q: next }); }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, listState.q, update, view]);
  useEffect(() => {
    if (listState.q === written.current) return;
    written.current = listState.q;
    setQuery(listState.q);
  }, [listState.q]);
  const search = listState.q;

  const groups = useProjectGroups();
  const everyProject = useMemo(() => [...groups.own, ...groups.studies, ...groups.communication], [groups]);
  // The project the project views are of: the one the address names, else the sidebar's, else the first there is. A project that is gone
  // (deleted elsewhere) is not taken, and until the account's projects are read the address's is trusted.
  const known = everyProject.map((project) => project.id);
  const scopeProjectId = view === "documents" || view === "collections" ? null
    : known.length === 0 ? listState.scope ?? currentProjectId
      : listState.scope && known.includes(listState.scope) ? listState.scope
        : known.includes(currentProjectId) ? currentProjectId : known[0];
  // 从网盘导入 is in the menu only when the drive status for this account says there is something to open (or that it is unreachable for
  // the moment, which its panel says and retries): an entry that always ended in 「请联系管理员」 was a dead end (audit I3-4).
  const driveOffered = useDriveEntry();

  // Coming back to a list puts it where it was left: the same documents loaded and the same scroll, once. Two ways back. After a visit
  // elsewhere (the back button, or 「知识库」 on a document's page reached from another page) the page is drawn again and the place is read
  // from what the list kept when a document was opened (`restore`). Within the page — a narrow window swaps the list for the document and
  // back, and the documents stay loaded — the list's own box is drawn again, and the place is the last one the list kept (`place`).
  // A visit of its own — the sidebar, a typed address — starts at the top.
  const restore = useRef(
    navigationType === "POP" || (location.state as { kbRestore?: boolean } | null)?.kbRestore === true ? recallListPosition(listState) : null,
  );
  const place = useRef<number | null>(null);
  const listScroller = useRef<HTMLDivElement | null>(null);
  const frontierCollection = params.get("category") === "frontier" || (!params.has("category") && collectionsOffer === "off" && frontierCollectionsOffer);
  const [frontierRefresh, setFrontierRefresh] = useState(0);
  const collection = useEvimedCollectionsState(view === "collections" && !frontierCollection && collectionsOffer === "on", { masterDetail: true, listScroller });
  const [dismissedCollectionFailure, setDismissedCollectionFailure] = useState<string | null>(null);
  /** The list's scroll box, as it is drawn: a place the list has to be brought back to is set the moment the box is there. */
  const setListScroller = useCallback((node: HTMLDivElement | null) => {
    listScroller.current = node;
    if (node && place.current !== null) { node.scrollTop = place.current; place.current = null; }
  }, []);
  const onRestored = useCallback(() => {
    place.current = restore.current?.scroll ?? null;
    restore.current = null;
  }, []);
  const documents = useDocumentList({ enabled: view === "documents", kind, search, restore: restore.current, onRestored });
  const { items, setItems, counts, passages, nextCursor, loadingMore, error, load, loadMore } = documents;
  // A place found once the rows are on the page is set then: before, there is nothing to scroll. (A list that is not drawn — the page is
  // the document's — sets it when it is.)
  useLayoutEffect(() => {
    if (place.current === null || items === null || !listScroller.current) return;
    listScroller.current.scrollTop = place.current;
    place.current = null;
  }, [items]);
  // The list loads the next page as its end comes into view; the 「显示更多」 button is the same thing for a browser that cannot tell, and
  // for a keyboard. The node is state so the observer follows the list when it is drawn again (a narrow window swaps it for a document).
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!sentinel || !nextCursor || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void loadMore(); }, { rootMargin: "240px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, nextCursor, loadMore, items]);

  // Whether the list has the pane beside it, as the last drawing of the page saw it: what adding a document does with the one it added.
  const beside = useRef(false);
  const [selected, setSelected] = useState<Map<string, SourceRecord>>(() => new Map());
  useEffect(() => setSelected(new Map()), [view]);
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const [applying, setApplying] = useState<SourceRecord | null>(null);
  const [appliedCount, setAppliedCount] = useState(0);
  const [deleting, setDeleting] = useState<SourceRecord | null>(null);
  const [dialog, setDialog] = useState<"link" | "note" | "upload" | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [folderRefresh, setFolderRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadEpoch = useRef(0);
  useLayoutEffect(() => () => { uploadEpoch.current++; }, []);
  const [uploadItems, setUploadItems] = useState<FileDropItem[]>([]);
  // Where new material goes unless the person says another place: the account's own storage, which every project reads — and, in the views
  // of one project, that project.
  const defaultDestination = scopeProjectId ?? PERSONAL;
  const [destination, setDestination] = useState<string>(PERSONAL);
  useEffect(() => setDestination(defaultDestination), [defaultDestination]);
  const destinationOptions = everyProject;
  const destinationProject = defaultDestination === PERSONAL ? null : defaultDestination;

  // A failed read, delete or change is said as a notice and the list stays as it was, rather than replacing the list with an error whose
  // 「重试」 would re-list the page.
  const mutate = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await operation();
      setDeleting(null);
      await load(true);
    } catch (operationError) { toast.error(productErrorMessage(operationError)); }
    finally { setBusy(false); }
  };
  const readAgain = (source: SourceRecord) => void mutate(async () => {
    // A saved page is read again from its address; anything else from the copy the platform holds.
    if (source.display.origin === "link") {
      const result = await refetchSource(source.id);
      toast.success(result.changed ? "页面有更新，正在重新读取" : "页面没有变化");
    } else await retrySource(source.id, source.revision);
  });

  /**
   * A newly added document opens in the reader without a list filter or search hiding it. The documents gallery has its own reader page
   * at every width, so it cannot rely on the split-pane measurement used by the other knowledge views.
   */
  const openAdded = (source: SourceRecord, { page = false }: { page?: boolean } = {}) => {
    if (view === "documents" || page || beside.current) navigate(readerPath(source.id, { ...stateForView(listState, "documents"), q: "" }));
    if (view === "documents") void load(true);
  };

  // Upload: the whole page is its drop target. Files go to the place the dialog says — by default the account's own storage.
  const openUpload = (to: string = defaultDestination) => { setUploadItems([]); setDestination(to); setDialog("upload"); };
  const uploadFiles = async (dropped?: File[]) => {
    const owner = sessionGeneration(), epoch = uploadEpoch.current;
    const valid = () => owner === sessionGeneration() && epoch === uploadEpoch.current;
    setUploading(true);
    try {
      const { accepted, refused } = partitionKnowledgeBaseFiles(dropped ?? await pickFiles(KNOWLEDGE_BASE_ACCEPT));
      if (!valid()) return;
      // The formats are said here, to the file that was refused, and nowhere else on the page.
      if (refused.length > 0) {
        toast.error(`没有上传：${refused.map((file) => `${file.name}（${file.reason}）`).join("、")}。${KNOWLEDGE_BASE_UPLOAD_HINT}`);
      }
      const names: string[] = [];
      const own: SourceRecord[] = [];
      const targetProject = destination === PERSONAL ? null : destination;
      if (accepted.length > 0 && dialog !== "upload") setDialog("upload");
      const pending = accepted.map((file, index) => ({ id: `${Date.now()}-${index}`, name: file.name, state: "transferring" as const }));
      setUploadItems(pending);
      // One existing upload request per file preserves partial outcomes without promising cancellation or byte progress.
      for (let index = 0; index < accepted.length; index++) {
        if (!valid()) return;
        const entry = pending[index];
        try {
          if (targetProject) names.push(...await uploadFilesToWorkspace([accepted[index]], KNOWLEDGE_ROOT, "base", targetProject, valid));
          else { const saved = await uploadPersonalFile(accepted[index], valid); own.push(saved.source); names.push(saved.source.display.title); }
          if (!valid()) return;
          setUploadItems(current => current.map(item => item.id === entry.id ? { ...item, state: "transferred" } : item));
        } catch (failure) {
          if (!valid() || failure instanceof StaleSessionError || failure instanceof WebApiError && failure.status === 401) return;
          setUploadItems(current => current.map(item => item.id === entry.id ? { ...item, state: "failed", error: webErrorMessage(failure) } : item));
        }
      }
      if (names.length > 0) {
        // The row says 「正在读取」 until the document can be used; the toast says only what happened.
        toast.success(`已上传 ${names.length} 个文件`);
        if (own.length > 0) openAdded(own[0]);
        else if (view === "documents") void load(true);
      }
    } catch (failure) {
      if (valid() && !(failure instanceof StaleSessionError)) toast.error(`无法上传文件：${webErrorMessage(failure)}`);
    } finally {
      if (valid()) setUploading(false);
    }
  };
  const { dragging, dropProps } = useFileDrop({ disabled: !hasWebApi || uploading, onDrop: (files) => void uploadFiles(files) });

  const onLinkAdded = (source: SourceRecord) => { setDialog(null); toast.success("已添加，正在读取"); openAdded(source, { page: true }); };
  // A new note opens on its own page, where its editor is.
  const onNoteAdded = (source: SourceRecord) => { setDialog(null); openAdded(source, { page: true }); };

  // A document's own address, and what the list keeps of its place as it is followed: how far it was scrolled and how many documents it
  // had loaded, which is what brings the reader back to the same row.
  const readerLink = (source: SourceRecord) => readerPath(source.id, listState);
  const keepPlace = () => {
    const scroll = listScroller.current?.scrollTop ?? 0;
    place.current = scroll;
    rememberListPosition(listState, { scroll, count: items?.length ?? PAGE_SIZE });
  };
  const toggleSelected = (source: SourceRecord) => {
    if (!isUsable(source)) return;
    setSelected(previous => {
      const next = new Map(previous);
      if (next.has(source.id)) next.delete(source.id);
      else if (next.size < 50) next.set(source.id, source);
      else toast.error("一次最多选择 50 份资料");
      return next;
    });
  };
  /** 「在对话中使用」 for a selection: the conversation of the one project that reads every one of them; the person says which where several do. */
  const startConversation = async (projectId: string, sources: SourceRecord[]) => {
    const owner = sessionOwner();
    keepPlace();
    try {
      await selectProject(projectId, () => {
        if (owner !== sessionOwner()) return;
        const intent = { ...newRuntimeUiIntent("请根据所选资料回答我的问题，引用时标出处。\n\n我的问题："), references: sources.map((source) => ({ id: source.id, title: source.display.title })) };
        navigate("/app/chat", { flushSync: true, state: { runtimeUiIntent: prepareRuntimeUiIntent(intent) } });
      });
    } catch (failure) { toast.error(webErrorMessage(failure)); }
  };
  const openSelected = () => {
    const sources = [...selected.values()];
    if (sources.length === 0) return;
    const candidates = conversationProjects(sources, groups);
    if (candidates.length === 0) { toast.error("所选资料没有共同生效的项目：先在“生效项目”里调整，或分开使用。"); return; }
    if (candidates.length > 1) { setChoosing({ sources }); return; }
    void startConversation(candidates[0].id, sources);
  };
  /** The row, the selection and the pane all say where a document takes effect: a change is made in all three at once. */
  const patchApplied = (change: { sourceId: string; libraryProjects: "all" | string[]; appliesTo: "all" | string[] }) => {
    const patch = (source: SourceRecord): SourceRecord => (source.id === change.sourceId ? { ...source, libraryProjects: change.libraryProjects, appliesTo: change.appliesTo } : source);
    setItems((previous) => previous && previous.map(patch));
    setSelected((previous) => { const next = new Map(previous); const held = next.get(change.sourceId); if (held) next.set(change.sourceId, patch(held)); return next; });
  };
  /** A document deleted from the pane is out of the list and of the selection, and the list is read again. */
  const dropped = (id: string) => {
    setItems((previous) => previous && previous.filter((source) => source.id !== id));
    setSelected((previous) => { const next = new Map(previous); next.delete(id); return next; });
    void load(true);
  };
  const applied = (change: { sourceId: string; libraryProjects: "all" | string[]; appliesTo: "all" | string[] }) => {
    patchApplied(change);
    setAppliedCount((count) => count + 1);
    setApplying(null);
    toast.success("已更新生效项目");
  };

  // ------------------------------------------------------------------ the list column's rows of controls
  const kindOptions: FilterOption<SourceKind | "all">[] = useMemo(() => {
    if (!counts) return [];
    return [
      { value: "all" as const, label: "全部", count: documentTotal(counts) ?? counts.all },
      ...SOURCE_KINDS.filter((entry) => entry.id !== "wiki" && (counts[entry.id as SourceKind] > 0 || entry.id === kind))
        .map((entry) => ({ value: entry.id as SourceKind, label: entry.label, count: counts[entry.id as SourceKind] })),
    ];
  }, [counts, kind]);
  const filtered = kind !== null || search !== "";
  const total = kind ? counts?.[kind] ?? null : documentTotal(counts);
  const remaining = total === null || items === null ? 0 : Math.max(0, total - items.length);
  // With nothing in the library the pane is the recipe and offers 「添加」, so the header does not: one solid button on the page. It stays
  // wherever the recipe offers none — a search without a hit — and while the list is read or failed.
  const firstRun = view === "documents" && items !== null && items.length === 0 && !error && !filtered;
  const selectedHere = view === "documents" && selected.size > 0;
  const typeFilter: ToolbarFilter[] = kindOptions.length > 1 && (kindOptions.length - 1 >= 2 || kind !== null)
    ? [{ kind: "chips", label: "资料类型", options: kindOptions, value: kind ?? "all", neutral: "all", maxVisible: kindOptions.length,
      onChange: (value) => update({ kind: value === "all" ? null : value as SourceKind }) }]
    : [];
  const searchBox = { label: "搜索资料和内容", value: query, onChange: setQuery, onClear: () => setQuery("") };
  const toolbar: ToolbarProps | undefined = selectedHere ? {
    label: "所选资料",
    summary: `已选 ${selected.size} 份`,
    actions: (
      <>
        <Button actionKind="draft" size="sm" onClick={openSelected}>在对话中使用</Button>
        <Button size="sm" variant="text" onClick={() => setSelected(new Map())}>取消</Button>
      </>
    ),
  } : firstRun ? undefined : {
    label: "资料的筛选",
    filters: typeFilter,
    onClear: filtered ? () => { setQuery(""); update({ kind: null, q: "" }); } : undefined,
    search: searchBox,
    summary: total === null ? undefined : `${total} 份`,
  };

  const addItems: MenuEntry[] = [
    { label: "上传文件", icon: FileUp, onSelect: () => openUpload() },
    { label: "添加网页链接", icon: Globe, onSelect: () => setDialog("link") },
    { label: "新建笔记", icon: StickyNote, onSelect: () => setDialog("note") },
    ...(driveOffered ? [{ label: "从网盘导入", icon: Cloud, onSelect: () => setConnecting(true) }] : []),
  ];
  const addMenu = () => (
    <Menu label="添加资料" items={addItems}>
      <Button disabled={!hasWebApi || uploading} loading={uploading}>{!uploading && <Plus size={16} aria-hidden="true" />}添加资料</Button>
    </Menu>
  );

  const more = nextCursor && (
    <div ref={setSentinel}>
      {loadingMore ? <div className="mt-2 flex justify-center"><Button variant="text" size="sm" loading>正在加载</Button></div>
        : remaining > 0 ? <ShowMore remaining={remaining} unit="份" onMore={() => void loadMore()} />
          : <div className="mt-2 flex justify-center"><Button variant="text" size="sm" onClick={() => void loadMore()}>显示更多</Button></div>}
    </div>
  );
  const recipe = <EmptyState icon={Folder} title="把文献、指南、方案、数据表、网页或笔记放进来，对话里会读它们并标出处。" action={addMenu()} className="min-h-0 flex-1" />;

  const documentCards = () => {
    if (items === null) return <FilesSkeleton />;
    if (error && items.length === 0) return null;
    if (items.length === 0) {
      if (nextCursor) return more;
      if (filtered) return <div data-kb-empty-card=""><EmptyState icon={Search} title="没有找到相关资料" reason="换个关键词试试，或清空搜索框看全部。" /></div>;
      return <div data-kb-empty-card="">{recipe}</div>;
    }
    return (
      <div>
        <List label="资料" data-kb-card-grid="" className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((source) => (
            <SourceRow
              key={source.id}
              variant="card"
              source={source}
              busy={busy}
              labels={groups.labels}
              onRetry={() => readAgain(source)}
              onApplies={() => setApplying(source)}
              onDelete={() => setDeleting(source)}
              to={readerLink(source)}
              onOpen={keepPlace}
              selected={selected.has(source.id)}
              onSelect={() => toggleSelected(source)}
              passages={passages[source.id]}
              query={search}
              passageTo={(passage) => readerPath(source.id, listState, passage.page ? { tab: "original", page: passage.page } : { tab: null, page: null })}
            />
          ))}
        </List>
        {more}
      </div>
    );
  };

  const documentRows = (split: boolean, current: string | null) => {
    if (items === null) return <FilesSkeleton />;
    if (error && items.length === 0) return null;
    if (items.length === 0) {
      if (nextCursor) return more;
      if (filtered) return <EmptyState icon={Search} title="没有找到相关资料" reason="换个关键词试试，或清空搜索框看全部。" />;
      // Beside the pane the recipe is the pane's; alone, it is the page.
      return split ? null : recipe;
    }
    return (
      <div>
        <List label="资料">
          {items.map((source) => (
            <SourceRow key={source.id} source={source} busy={busy} labels={groups.labels} current={source.id === current}
              onRetry={() => readAgain(source)} onApplies={() => setApplying(source)} onDelete={() => setDeleting(source)}
              to={readerLink(source)} onOpen={keepPlace}
              selected={selected.has(source.id)} onSelect={() => toggleSelected(source)}
              passages={passages[source.id]} query={search}
              passageTo={(passage) => readerPath(source.id, listState, passage.page ? { tab: "original", page: passage.page } : { tab: null, page: null })} />
          ))}
        </List>
        {more}
      </div>
    );
  };

  const wikiCount = counts?.wiki ?? 0;
  const viewLinks = <KnowledgeViews view={view} state={listState} pagesOffered={pagesOffered || wikiCount > 0} collectionsOffered={collectionsOffer === "on" || frontierCollectionsOffer || view === "collections"} />;
  const collectionOfferFailure = collectionsOffer === "error" || (collectionsOffer === "off" && !frontierCollection) || (frontierCollection && !frontierCollectionsOffer && collectionsOffer !== "loading") ? <StateScreen icon={Star}
    title={collectionsOffer === "error" ? "暂时无法读取收藏入口" : "当前账号暂未开放收藏"}
    role={collectionsOffer === "error" ? "alert" : undefined}
    action={collectionsOffer === "error" ? <Button onClick={onRetryOffer}>重试</Button>
      : <Link to="/app/files" className={buttonClasses({ variant: "secondary" })}>查看资料</Link>} /> : null;
  const currentCollectionId = collection.readerState.data?.id
    ?? collection.result?.items.find(item => item.detailRef === collection.detailRef)?.id;
  const resetCollectionReader = () => {
    // An expired signed reference cannot be repaired by retrying its bytes; obtain fresh list references.
    if (collection.detailRef) navigate(collection.listPath, { replace: true });
    collection.refresh();
  };
  const readerBack = view === "graph" ? "图谱" : view === "pages" ? "知识页" : "知识库";
  const projectHref = (projectId: string) => listPath({ ...listState, scope: projectId, focus: null, depth: null });
  const projectLabel = scopeProjectId ? groups.labels.get(scopeProjectId) ?? (scopeProjectId === "default" ? "我的项目" : "当前项目") : "";
  const memoryBackLink = cameFromMemory ? (
    <Link
      to={MEMORY_OVERVIEW_ADDRESS}
      data-knowledge-back=""
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-ui text-text-2 transition-colors duration-fast hover:text-text"
    >
      <ChevronLeft size={16} aria-hidden="true" />
      记忆胶囊
    </Link>
  ) : null;
  const kbTopBar = (
    <div data-kb-top-bar="" className="shrink-0">
      <div className="kb-measure mx-auto w-full max-w-wide px-4 pb-4 pt-4 md:px-6 md:pt-6">
        <PageHeader
          title="知识库"
          scope={<div className="ml-0 flex flex-wrap items-center gap-3 md:ml-3 md:border-l md:border-border md:pl-5">{memoryBackLink}{viewLinks}</div>}
          actionPlan={view === "collections" ? {} : firstRun ? undefined : { primary: { id: "add", label: "添加资料", icon: Plus, items: addItems, disabled: !hasWebApi || uploading, loading: uploading } }}
          className="min-h-control px-0"
        />
      </div>
    </div>
  );
  const knowledgeHeader = (split: boolean) => split ? kbTopBar : (
    <PageHeader
      title="知识库"
      scope={memoryBackLink}
      actionPlan={view === "collections" ? {} : firstRun ? undefined : { primary: { id: "add", label: "添加资料", icon: Plus, items: addItems, disabled: !hasWebApi || uploading, loading: uploading } }}
      className="shrink-0 pb-2 pt-4 md:pt-6"
    />
  );

  const list = ({ split }: MasterDetailState) => {
    beside.current = split;
    const current = sourceId ?? (split && view === "documents" ? items?.[0]?.id ?? null : null);
    const projects = <ProjectList
      groups={groups} chosen={scopeProjectId} hrefFor={projectHref} loading={projectsLoading}
      current={scopeProjectId ? { id: scopeProjectId, label: projectLabel } : null}
    />;
    return (
      // Where the list is the page it keeps the page's column and gutter (`PageShell`'s); beside the pane it is a column of its own.
      <div data-kb-list-sheet={split ? "" : undefined} className={cn("flex min-h-0 flex-1 flex-col", !split && "mx-auto w-full max-w-page px-4 md:px-6")}>
        {!split && knowledgeHeader(false)}
        {!split && <div className="shrink-0 pb-2">{viewLinks}</div>}
        {view === "documents" && toolbar && <div data-kb-list-toolbar="" className={cn("shrink-0 pb-2", split && "px-4 pt-3.5")}><Toolbar {...toolbar} /></div>}
        {view === "collections" && (!collectionOfferFailure || frontierCollectionsOffer) && <div data-kb-list-toolbar="" className={cn("shrink-0 pb-2", split && "px-4 pt-3.5")}><CollectionToolbar collection={collection} medical={collectionsOffer !== "off"} frontier={frontierCollectionsOffer} activeFrontier={frontierCollection} onFrontier={() => navigate("/app/files?view=collections&category=frontier")} onMedical={category => navigate(`/app/files?view=collections&category=${category}`)} onRefreshFrontier={() => setFrontierRefresh(value => value + 1)} /></div>}
        <div ref={setListScroller} className={cn("min-h-0 flex-1 overflow-y-auto pb-6", split && (view === "documents" || view === "collections" ? "px-2.5 pt-2" : "px-3 pt-3"))}>
          {view === "documents" && error && <LoadError message={error} onRetry={() => void load()} className="mb-4" />}
          {view === "collections" ? collectionOfferFailure || (frontierCollection ? <FrontierCollections enabled={frontierCollectionsOffer} refreshKey={frontierRefresh} /> : <CollectionColumn collection={collection} currentId={currentCollectionId} />)
            : view === "documents" ? documentRows(split, current) : projects}
        </div>
      </div>
    );
  };

  const detail = ({ split }: MasterDetailState) => {
    const mode = split ? "pane" as const : "page" as const;
    if (view === "collections") {
      if (collectionOfferFailure) return split ? null : collectionOfferFailure;
      if (frontierCollection) return <EmptyState icon={Star} title="选择一条前沿动态，在阅读页查看完整内容。" className="min-h-0 flex-1" />;
      const { category, detailRef, readerState, listPath: backTo } = collection;
      if (!detailRef) return <EmptyState icon={Star} title="选择一条收藏，阅读内容或加入资料。" className="min-h-0 flex-1" />;
      const libraryAction = readerState.status === "success" ? <CollectionLibraryAction key={`${category}:${readerState.data.id ?? detailRef}`}
        category={category} detailRef={detailRef} onRefresh={resetCollectionReader} onAdded={source => {
          setItems(current => current ? [source, ...current.filter(item => item.id !== source.id)] : current);
        }} /> : <Button size="sm" className="w-28" disabled>加入资料</Button>;
      if (readerState.status === "success") return <EvimedSearchReader key={`${category}:${readerState.data.id ?? detailRef}`}
        mode={mode} category={category} detail={readerState.data} backTo={backTo} onSearch={collection.refresh}
        libraryAction={libraryAction} onCollectedChange={collection.updateCollected}
        onCollectionPendingChange={collection.collectionPending} refreshLabel="刷新收藏" />;
      if (readerState.status === "loading") return <EvimedSearchReaderSkeleton mode={mode} category={category} backTo={backTo} libraryAction={libraryAction} />;
      const failure = <CollectionFailure error={readerState.error} currentPath={collection.currentPath} onRetry={collection.retryDetail} onRefresh={resetCollectionReader} />;
      return split ? failure : <PageShell title="收藏详情" width="page" actionPlan={{}} backPlacement="edge" back={<EvimedReaderBack fallback={backTo} />}>{failure}</PageShell>;
    }
    if (view === "documents") {
      const id = sourceId ?? (split ? items?.[0]?.id ?? null : null);
      if (id) return <SourceReader key={id} sourceId={id} listState={listState} mode={mode} backLabel={readerBack} refresh={appliedCount} onApplied={patchApplied} onRemoved={dropped} />;
      return split && firstRun ? recipe : null;
    }
    if (sourceId) return <SourceReader key={sourceId} sourceId={sourceId} listState={listState} mode={mode} backLabel={readerBack} refresh={appliedCount} onApplied={patchApplied} onRemoved={dropped} />;
    if (!scopeProjectId) return null;
    return (
      <ProjectKnowledge key={scopeProjectId} projectId={scopeProjectId} label={projectLabel} view={view} listState={listState} update={update}
        pagesOffered={pagesOffered} query={query} onQuery={setQuery} split={split} onAddDocuments={(project) => openUpload(project)} />
    );
  };

  // The pane is chosen — and so the page is the pane where there is no room for both — by a document in the address, or in the project
  // views by a project in the address.
  const chosen = view === "collections" ? !frontierCollection && Boolean(collection.detailRef) : sourceId !== null || (view !== "documents" && listState.scope !== null);
  if (view === "collections" && !frontierCollection && !collection.validCategory) return <Navigate to="/app/files?view=collections&category=literature" replace />;
  const totalDocs = documentTotal(counts);
  const documentsGallery = (
    <div data-kb-gallery-shell="" className="flex h-full min-h-0 flex-col">
      {kbTopBar}
      <div ref={setListScroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="kb-measure mx-auto w-full max-w-wide px-4 pb-10 pt-3 md:px-6">
        {!firstRun && (
          <section data-kb-hero="" data-theme="dark" aria-label="资料库概览与检索" className="mb-6 text-text">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-6 py-4">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-section font-semibold text-text">
                  {totalDocs !== null ? `共 ${totalDocs} 份资料` : "我的资料"}
                </span>
                <button type="button" className="text-caption text-text-2 hover:text-accent" disabled={!hasWebApi || uploading} onClick={() => openUpload()}>拖拽文件到此处，或点击上传</button>
              </div>
              <div data-kb-quick-actions="" className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={!hasWebApi || uploading} onClick={() => openUpload()}>
                  <FileUp size={16} aria-hidden="true" />上传文件
                </Button>
                <Button size="sm" variant="secondary" disabled={!hasWebApi || uploading} onClick={() => setDialog("link")}>
                  <Globe size={16} aria-hidden="true" />添加链接
                </Button>
                <Button size="sm" variant="secondary" disabled={!hasWebApi || uploading} onClick={() => setDialog("note")}>
                  <StickyNote size={16} aria-hidden="true" />新建笔记
                </Button>
                {driveOffered && (
                  <Button size="sm" variant="secondary" disabled={!hasWebApi || uploading} onClick={() => setConnecting(true)}>
                    <Cloud size={16} aria-hidden="true" />网盘导入
                  </Button>
                )}
              </div>
            </div>
            {toolbar && (
              <div data-kb-hero-toolbar="" className="px-6 py-3">
                <Toolbar {...toolbar} />
              </div>
            )}
          </section>
        )}
        {error && <LoadError message={error} onRetry={() => void load()} className="mb-5" />}
        {documentCards()}
        </div>
      </div>
    </div>
  );
  const documentsView = (
    <section aria-label={sourceId ? "资料阅读" : "资料列表"} className="h-full min-h-0">
      {sourceId ? (
        <SourceReader
          key={sourceId}
          sourceId={sourceId}
          listState={listState}
          mode="page"
          backLabel={readerBack}
          refresh={appliedCount}
          onApplied={patchApplied}
          onRemoved={dropped}
        />
      ) : documentsGallery}
    </section>
  );
  return (
    <div {...dropProps} data-knowledge-canvas="" className="relative h-full">
      {dragging && (
        <div data-kb-drop-overlay="" className="pointer-events-none absolute inset-0 z-drawer flex items-center justify-center">
          <div className="flex items-center gap-2 rounded-panel border-2 border-dashed border-accent bg-surface px-8 py-5 text-ui font-semibold text-accent shadow-e2">
            <Upload size={16} aria-hidden="true" />
            松开即可上传
          </div>
        </div>
      )}
      {view === "documents" ? documentsView : (
        <MasterDetail
          header={({ split }) => split ? knowledgeHeader(true) : null}
          list={list} detail={detail} selected={chosen} narrow="swap" listWidth={LIST_WIDTH} detailMin={PANE_MIN}
          listLabel={view === "collections" ? "收藏资料列表" : "资料列表"} detailLabel={view === "collections" ? "收藏阅读" : "资料阅读"} modeAttribute="data-knowledge-layout"
        />
      )}
      {view === "collections" && !frontierCollection && collection.state.status === "error" && collection.result && dismissedCollectionFailure !== collection.state.key &&
        <FormDialog title="刷新收藏失败" onClose={() => setDismissedCollectionFailure(collection.state.key)}
          footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setDismissedCollectionFailure(collection.state.key)}>关闭</Button><Button onClick={collection.refresh}>重试</Button></div>}>
          <p role="alert" className="text-ui text-text">{collection.state.error.message}</p>
        </FormDialog>}
      {connecting && (
        <Drawer title="从网盘导入" onClose={() => setConnecting(false)} widthClassName="max-w-2xl">
          <LibraryDriveImport projectId={destinationProject} destinations={destinationOptions} refreshToken={folderRefresh}
            onImported={() => { void load(true); }} onFolderRegistered={() => setFolderRefresh((value) => value + 1)}
            onUpload={() => { setConnecting(false); openUpload(); }} />
        </Drawer>
      )}
      {/* What a batch did is shown in the dialog that ran it, and goes with it: the next one opens empty. */}
      {dialog === "upload" && <FormDialog title="上传资料" onClose={() => { setDialog(null); setUploadItems([]); }} busy={uploading}>
        <div className="flex flex-col gap-4"><Combobox clearable={false} label="保存位置" value={destination} options={[{ id: PERSONAL, label: PERSONAL_DESTINATION }, ...destinationOptions]} onChange={id => { if (id) setDestination(id); }} disabled={uploading} />
        <FileDrop initialFocus label="选择资料文件" hint={<>{destinationHint(destination === PERSONAL)}{KNOWLEDGE_BASE_UPLOAD_HINT}传输完成后，资料列表会分别显示读取和可搜索状态。同名文件会成为这份资料的新版本，旧版本仍可查看；内容相同的文件不会重复添加。</>} accept={KNOWLEDGE_BASE_ACCEPT} disabled={uploading} onFiles={files => void uploadFiles(files)} items={uploadItems} />
        </div>
      </FormDialog>}
      {dialog === "link" && <AddLinkDialog destinations={destinationOptions} projectId={destinationProject} onClose={() => setDialog(null)} onAdded={onLinkAdded} />}
      {dialog === "note" && <NewNoteDialog destinations={destinationOptions} projectId={destinationProject} onClose={() => setDialog(null)} onAdded={onNoteAdded} />}
      {applying && <AppliesToDialog source={applying} projects={groups.applicable} labels={groups.labels} onClose={() => setApplying(null)} onSaved={applied} />}
      {choosing && <ConversationProjectDialog options={conversationProjects(choosing.sources, groups)} onClose={() => setChoosing(null)}
        onChoose={(projectId) => { const sources = choosing.sources; setChoosing(null); void startConversation(projectId, sources); }} />}
      {deleting && <DeleteDocumentDialog source={deleting} labels={groups.labels} onCancel={() => setDeleting(null)}
        onConfirm={() => void mutate(async () => {
          await removeDocument(deleting.id, deleting.revision);
          setSelected((previous) => { const next = new Map(previous); next.delete(deleting.id); return next; });
          if (sourceId === deleting.id) navigate(listPath(listState), { replace: true, state: { kbRestore: true } });
        })} />}
    </div>
  );
}
