import { Checkbox } from "@/components/ui/Checkbox";
import { batchPageState, runBatch, toggleBatch, type BatchSelection } from "@/lib/batchSelection";
import { frontierNoticeHref, shareNoticeHref, geoSignalHref } from "@evimed/domain";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { workStateLabel } from "@evimed/domain";
import { useSearchParams } from "react-router";
import { Check, CheckCheck, Clock, Mail, MailOpen, ShieldAlert, X } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { RunsSkeleton } from "@/components/cards/Skeletons";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Drawer } from "@/components/ui/Drawer";
import { IconButton } from "@/components/ui/IconButton";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { Menu } from "@/components/ui/Menu";
import { ShowMore } from "@/components/ui/ShowMore";
import { Tag } from "@/components/ui/Tag";
import { InboxBody } from "@/components/inbox/InboxBody";
import { FEISHU_UNBIND_ACTION, FEISHU_UNBIND_CONFIRM } from "@/components/settings/feishuUnbind";
import {
  announceInboxChanged,
  inboxErrorMessage,
  listInbox,
  markAllInboxRead,
  markInboxRead,
  resolveInboxItem,
  type InboxAction,
  type InboxItem,
} from "@/lib/inboxClient";
import { groupInbox, inboxGroupTitle, inboxSourceOf, inboxWhen, INBOX_SOURCE_WORDS, orderInbox, severityOf, type InboxEntry, type InboxGroup } from "@/lib/inboxGroups";
import { useProjectStore } from "@/lib/projects";
import { splitNoticeBody } from "@/lib/qualityNotices";
import { withParam } from "@/lib/addressState";
import { usePageScroll } from "@/lib/pageScroll";
import { toast } from "@/lib/toast";
import { useOperator } from "@/lib/useOperator";
import { cn } from "@/lib/cn";

type Filter = "all" | "unread";

/** The most pages of the list an address brings back at once; each is one request, in turn. */
const MAX_RESTORED_PAGES = 10;

/** How many pages of the list the address asks for: absent or malformed is the first one. */
function pagesOf(value: string | null): number {
  const pages = value !== null && /^\d{1,3}$/.test(value) ? Number(value) : 1;
  return Math.min(Math.max(pages, 1), MAX_RESTORED_PAGES);
}

/**
 * What a notice still asks of the reader (2026-09-23 inventory §1.9). A question is the platform's 「等你…」; a review is 「待你核对」, which
 * is the inbox's own word — 「待核对」 means one thing only, a run that delivered with a verdict still open (`RUN_STATE_LABEL`).
 */
const WAITING: Record<string, string> = { question: workStateLabel("waiting", "回答"), review: "待你核对" };

/** How often an open inbox reads itself again: in step with the bell's poll, so the dot and the list do not disagree for long. */
const REFRESH_MS = 60_000;

/**
 * The inbox (contract C1): one list, in the column every page shares.
 *
 * A notice is a row — closed or open envelope, title, one line of what happened, time —
 * and the whole row opens it: a notice that names a conversation, a daily or a
 * memory goes there, and reading it marks it read; one that names nothing
 * opens in place. 「标为已读」 appears on hover, a decision the notice asks
 * for is in its 「⋯」. Unread clinical-safety findings stay above everything,
 * the one class allowed to interrupt — fetched by name, not cut out of the
 * loaded page: the list is ordered by notice type, so a safety notice behind
 * fifty briefings is on a page nobody opens, and the section's number is the
 * bell's. 「全部已读」 leaves them unread; each is opened.
 *
 * Where the reader is lives in the address (design reference A08): `?filter=unread`,
 * `?open=` for the row that is open in place and `?pages=` for how many pages
 * 「加载更多」 has brought in — so Back from the conversation a row opened, a
 * reload and a pasted link find the list as it was. All three replace the
 * history entry (the frontier feed's rule for a narrowed view), and a filter
 * starts again from the first page.
 *
 * What it no longer is (2026-09-23 plan §5.8): a card with two buttons per
 * notice, a segmented control, day headings, a subtitle about when it
 * notifies, and 「自动运行 N 条」 — an evaluation writes no notice any more and
 * a proactive result is an ordinary one, so every item the list route returns
 * is rendered as a row and no grouping field is read.
 *
 * Anatomy: filter toolbar and one reading sheet, with priority notices first.
 * Variants: all or unread, with optional source and expanded-group filters.
 * States: each list read keeps its loading, empty, failed and retry states.
 * Hit area: the stretched row opens the notice; row actions have their own targets.
 * Keyboard: row targets and disclosure actions remain individually focusable.
 * Long content: notice summaries wrap within the row and keep their detail accessible.
 * Theme: information ink/ground and envelope shape distinguish unread notices; safety retains its shield and danger role.
 * Responsive: priority and ordinary rows keep one reading order at every width.
 * Verification: InboxPage.test.tsx and the inbox fixture walk.
 */
export function InboxPage() {
  const operator = useOperator();
  const [params, setParams] = useSearchParams();
  const filter: Filter = params.get("filter") === "unread" ? "unread" : "all";
  const openId = params.get("open");
  /** The one source the reader narrowed the list to, and the folded group they have open. */
  const sourceParam = params.get("source");
  const groupKey = params.get("group");
  const projects = useProjectStore((state) => state.projects);
  /** Pages the address asks for; read when a load starts, so a page brought in by 「加载更多」 does not start another. */
  const wantedPages = useRef(1);
  wantedPages.current = pagesOf(params.get("pages"));
  /** Pages the list holds now. */
  const loadedPages = useRef(1);
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unreadTotal, setUnreadTotal] = useState<number | null>(null);
  /** The unread clinical-safety findings as the server counts them; null until the page that asks for them answers (or when it cannot). */
  const [safety, setSafety] = useState<{ items: InboxItem[]; cursor: string | null; total: number } | null>(null);
  /** The last read of the safety list failed: the section above may be missing or out of date. */
  const [safetyUnreadable, setSafetyUnreadable] = useState(false);
  const [loadingSafety, setLoadingSafety] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [busyGroup, setBusyGroup] = useState<string | null>(null);
  const batchScope = `${filter}:${sourceParam ?? ""}`;
  const batchToolbarId = useId();
  const [selection, setSelection] = useState<BatchSelection>({ scope: batchScope, ids: [] });
  const currentBatchScope = useRef(batchScope);
  currentBatchScope.current = batchScope;
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchNotice, setBatchNotice] = useState("");
  /** A decision whose action is a danger asks first, once, whichever notice it is on (audit D4). */
  const [confirming, setConfirming] = useState<{ item: InboxItem; action: InboxAction } | null>(null);
  const selectedIds = selection.scope === batchScope ? selection.ids : [];
  useEffect(() => { setSelection({ scope: batchScope, ids: [] }); setBatchNotice(""); }, [batchScope]);
  const generation = useRef(0);
  const mutationGeneration = useRef(0);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  /**
   * The list as the server has it now: the first page and, in turn, as many more as the reader has brought in (a page that cannot be
   * read ends the restoring there, and 「加载更多」 asks for the rest), with the unread safety findings as a request of their own.
   */
  const readList = useCallback(async (pages: number) => {
    // The pinned class is its own request: a failure there leaves the loaded page to pin what it holds, as before.
    const pinned = listInbox({ unread: true, severity: "safety" }).catch(() => "failed" as const);
    let page = await listInbox({ unread: filter === "unread" });
    let reached = 1;
    while (reached < pages && page.nextCursor) {
      const next = await listInbox({ unread: filter === "unread", cursor: page.nextCursor }).catch(() => null);
      if (!next) break;
      const known = new Set(page.items.map((item) => item.id));
      page = { ...next, items: [...page.items, ...next.items.filter((item) => !known.has(item.id))] };
      reached += 1;
    }
    return { page, reached, found: await pinned };
  }, [filter]);
  const show = ({ page, reached, found }: Awaited<ReturnType<typeof readList>>) => {
    loadedPages.current = reached;
    setItems(page.items);
    setCursor(page.nextCursor);
    setUnreadTotal(typeof page.unreadTotal === "number" ? page.unreadTotal : null);
    // A safety list that could not be read keeps what the page last held and says so (UX-17): an unread
    // clinical finding must never disappear because a request failed.
    setSafetyUnreadable(found === "failed");
    if (found !== "failed") {
      setSafety(found && typeof found.unreadTotal === "number"
        ? { items: found.items, cursor: found.nextCursor, total: found.unreadTotal } : null);
    }
    const freshEligible = new Set(page.items.filter((item) => !item.readAt && severityOf(item) !== "safety").map((item) => item.id));
    setSelection((existing) => {
      if (existing.scope !== currentBatchScope.current || existing.ids.length === 0) return existing;
      const nextIds = existing.ids.filter((id) => freshEligible.has(id));
      return nextIds.length === existing.ids.length ? existing : { ...existing, ids: nextIds };
    });
  };

  const reload = useCallback(async () => {
    const current = ++generation.current;
    setItems(null);
    setSelection({ scope: currentBatchScope.current, ids: [] });
    setLoadingMore(false);
    setBusyId(null);
    mutationGeneration.current++;
    setError(null);
    try {
      // A reader coming back to page 3 finds page 3: the pages the address names are read in turn, as 「加载更多」 would.
      const read = await readList(wantedPages.current);
      if (current !== generation.current) return;
      show(read);
    } catch (caught) {
      if (current === generation.current) { setItems([]); setError(inboxErrorMessage(caught)); }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `show` only sets state and a ref.
  }, [readList]);

  /** Whether nothing of the reader's is under way: a read of the list lands only on a list that is at rest. */
  const atRest = useRef(true);
  atRest.current = !busyId && !batchBusy && !markingAll && !busyGroup && !loadingMore && !loadingSafety;
  /**
   * The open list reads itself again (2026-11-01 audit D5: it read once, so the bell could show a dot the list did not hold). It keeps
   * what is on screen — no skeleton, no lost selection, no error banner — and lands only when no other operation has started since it
   * began; a read that fails leaves the list as it was, and the next one tries again.
   */
  const refresh = useCallback(async () => {
    if (!atRest.current) return;
    const current = generation.current;
    const mutation = mutationGeneration.current;
    try {
      const read = await readList(loadedPages.current);
      if (current !== generation.current || mutation !== mutationGeneration.current || !atRest.current) return;
      show(read);
    } catch { /* The list stays as it was. */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `show` only sets state and a ref.
  }, [readList]);

  useEffect(() => {
    const requests = generation;
    void reload();
    return () => { requests.current++; };
  }, [reload]);

  // The poll, and the moment the reader comes back to the tab: only while someone is looking.
  useEffect(() => {
    const read = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = setInterval(read, REFRESH_MS);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", read); window.removeEventListener("focus", read); };
  }, [refresh]);

  const applySaved = (saved: InboxItem, currentFilter: Filter) => {
    if (saved.readAt) setSelection(existing => ({ ...existing, ids: existing.ids.filter(id => id !== saved.id) }));
    setItems((existing) => currentFilter === "unread" && saved.readAt
      ? existing?.filter((candidate) => candidate.id !== saved.id) ?? []
      : existing?.map((candidate) => candidate.id === saved.id ? saved : candidate) ?? []);
  };

  /** An unread item became read: the page's count and, for a safety finding, the pinned section's, drop by one. */
  const noteRead = (saved: InboxItem) => {
    setUnreadTotal((count) => (count == null ? count : Math.max(0, count - 1)));
    if (severityOf(saved) === "safety") {
      setSafety((existing) => existing && { ...existing, items: existing.items.filter((candidate) => candidate.id !== saved.id), total: Math.max(0, existing.total - 1) });
    }
    announceInboxChanged();
  };

  const update = async (item: InboxItem, operation: () => Promise<InboxItem>) => {
    if (busyId) return;
    const current = generation.current;
    const currentFilter = filter;
    const mutation = ++mutationGeneration.current;
    const wasUnread = !item.readAt;
    setBusyId(item.id);
    setError(null);
    try {
      const saved = await operation();
      if (current !== generation.current || currentFilter !== filter) return;
      applySaved(saved, currentFilter);
      if (wasUnread && saved.readAt) noteRead(saved);
    } catch (caught) {
      if (current === generation.current && mutation === mutationGeneration.current) setError(inboxErrorMessage(caught));
    } finally {
      if (current === generation.current && mutation === mutationGeneration.current) setBusyId(null);
    }
  };

  /**
   * Opening a notice reads it: the researcher has gone to look. Not awaited —
   * a navigation must not wait on the inbox — and a failure only leaves the
   * item unread, which is what it was.
   */
  const readOnOpen = (item: InboxItem) => {
    if (item.readAt) return;
    const current = generation.current;
    const currentFilter = filter;
    void markInboxRead(item.id, item.revision)
      .then((saved) => {
        if (current !== generation.current || currentFilter !== filterRef.current) return;
        applySaved(saved, currentFilter);
        if (saved.readAt) noteRead(saved);
      })
      .catch(() => undefined);
  };

  const readAll = async () => {
    setMarkingAll(true);
    setError(null);
    try {
      const result = await markAllInboxRead();
      announceInboxChanged();
      // Safety findings are not read by a sweep: the sentence says so, and where they are.
      const kept = result?.safetyKept ?? 0;
      toast.success(kept > 0 ? `已读 ${result?.updated ?? 0} 条；另有 ${kept} 条需要优先查看，请逐条处理。` : `已读 ${result?.updated ?? 0} 条。`);
      await reload();
    } catch (caught) {
      setError(inboxErrorMessage(caught));
    } finally {
      setMarkingAll(false);
    }
  };

  /** Every unread notice of a folded group read at once — not a clinical-safety group, whose findings are opened one by one. */
  const readGroup = async (group: InboxGroup) => {
    if (group.safety || busyGroup) return;
    const current = generation.current;
    setBusyGroup(group.key);
    setError(null);
    const results = await Promise.allSettled(group.items.filter((item) => !item.readAt).map((item) => markInboxRead(item.id, item.revision)));
    if (current !== generation.current) return;
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      applySaved(result.value, filter);
      noteRead(result.value);
    }
    if (results.some((result) => result.status === "rejected")) setError("有几条没有标为已读，请重试。");
    setBusyGroup(null);
  };

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    const requestedCursor = cursor;
    const requestedFilter = filter;
    const current = generation.current;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await listInbox({ unread: requestedFilter === "unread", cursor: requestedCursor });
      if (current !== generation.current || requestedFilter !== filter || requestedCursor !== cursor) return;
      setItems((existing) => {
        const known = new Set((existing ?? []).map((item) => item.id));
        return [...(existing ?? []), ...page.items.filter((item) => !known.has(item.id))];
      });
      setCursor(page.nextCursor);
      loadedPages.current += 1;
      setParams((existing) => withParam(existing, "pages", String(loadedPages.current)), { replace: true });
    } catch (caught) {
      if (current === generation.current) setError(inboxErrorMessage(caught));
    } finally {
      if (current === generation.current) setLoadingMore(false);
    }
  };

  const loadMoreSafety = async () => {
    if (!safety?.cursor || loadingSafety) return;
    const requested = safety.cursor;
    const current = generation.current;
    setLoadingSafety(true);
    setError(null);
    try {
      const page = await listInbox({ unread: true, severity: "safety", cursor: requested });
      if (current !== generation.current) return;
      setSafety((existing) => {
        if (!existing || existing.cursor !== requested) return existing;
        const known = new Set(existing.items.map((item) => item.id));
        return { ...existing, items: [...existing.items, ...page.items.filter((item) => !known.has(item.id))], cursor: page.nextCursor };
      });
    } catch (caught) {
      if (current === generation.current) setError(inboxErrorMessage(caught));
    } finally {
      if (current === generation.current) setLoadingSafety(false);
    }
  };

  const scrollAnchor = usePageScroll(items !== null);
  const order = items ? orderInbox(items, safety?.items) : null;
  // The heading says what the bell says; the loaded rows can only be fewer than the count, never more.
  const safetyUnread = order ? Math.max(safety?.total ?? 0, order.pinned.length) : 0;
  // 「全部已读」 leaves the safety findings unread, so it is only offered while something else is.
  const hasUnread = unreadTotal != null ? unreadTotal - safetyUnread > 0 : (items ?? []).some((item) => !item.readAt && severityOf(item) !== "safety");

  // The sources the loaded notices come from, each once with how many it has: a chip for a source with none is not drawn.
  const sources = useMemo(() => {
    const counts = new Map<string, number>();
    // A pinned finding is also on the loaded page when it is recent enough: each notice counts once.
    const seen = new Set<string>();
    for (const item of [...(items ?? []), ...(safety?.items ?? [])]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      counts.set(inboxSourceOf(item), (counts.get(inboxSourceOf(item)) ?? 0) + 1);
    }
    return Object.keys(INBOX_SOURCE_WORDS).filter((type) => counts.has(type)).map((type) => ({ type, count: counts.get(type)! }));
  }, [items, safety]);
  const source = sourceParam && (sources.some((entry) => entry.type === sourceParam) || (Object.hasOwn(INBOX_SOURCE_WORDS, sourceParam) && Boolean(cursor || safety?.cursor))) ? sourceParam : "";
  const sourceOptions = source && !sources.some((entry) => entry.type === source) ? [...sources, { type: source, count: 0 }] : sources;
  const fromSource = (list: readonly InboxItem[]) => (source ? list.filter((item) => inboxSourceOf(item) === source) : list);
  const pinnedEntries = order ? groupInbox(fromSource(order.pinned)) : [];
  const restEntries = order ? groupInbox(fromSource(order.rest)) : [];
  const eligibleBatch = fromSource(items ?? []).filter(item => !item.readAt && severityOf(item) !== "safety");
  const eligibleIds = eligibleBatch.map(item => item.id);
  const pageSelection = batchPageState(selectedIds, eligibleIds);
  const readSelected = async () => {
    if (batchBusy || busyId || markingAll || busyGroup) return;
    const current = generation.current;
    const scopeAtStart = batchScope;
    const requested = eligibleBatch.filter(item => selectedIds.includes(item.id));
    setBatchBusy(true); setBatchNotice("");
    const outcomes = await runBatch(requested.map(item => item.id), id => {
      const item = requested.find(candidate => candidate.id === id)!;
      return markInboxRead(id, item.revision);
    });
    setBatchBusy(false);
    if (current !== generation.current || currentBatchScope.current !== scopeAtStart) return;
    for (const result of outcomes.succeeded) { applySaved(result.value, filter); noteRead(result.value); }
    setSelection({ scope: scopeAtStart, ids: outcomes.failed.map(result => result.id) });
    setBatchNotice(`已读 ${outcomes.succeeded.length} 条。${outcomes.failed.length ? `失败 ${outcomes.failed.length} 条：${outcomes.failed.map(result => `${requested.find(item => item.id === result.id)?.title ?? result.id}（${inboxErrorMessage(result.error)}）`).join("、")}。再次操作只重试失败项。` : ""}`);
  };
  const openGroupEntry = [...pinnedEntries, ...restEntries].find((entry): entry is Extract<InboxEntry, { kind: "group" }> => entry.kind === "group" && entry.group.key === groupKey);

  const setOpen = (id: string | null) => setParams((existing) => withParam(existing, "open", id), { replace: true });
  const setGroup = (key: string | null) => setParams((existing) => withParam(existing, "group", key), { replace: true });
  /** A filter starts the list again: from its first page, with nothing open. */
  const chooseFilter = (next: Filter) => setParams((existing) => {
    const updated = withParam(existing, "filter", next === "unread" ? "unread" : null);
    updated.delete("pages");
    updated.delete("open");
    updated.delete("group");
    return updated;
  }, { replace: true });
  const chooseSource = (next: string) => setParams((existing) => {
    const updated = withParam(existing, "source", next || null);
    updated.delete("open");
    updated.delete("group");
    return updated;
  }, { replace: true });

  const showSourceTag = sources.length > 1 && !source;
  const row = (item: InboxItem) => (
    <InboxRow
      key={item.id}
      item={item}
      showSource={showSourceTag}
      selection={!item.readAt && severityOf(item) !== "safety" ? <Checkbox label={<span className="sr-only">选择：{item.title}</span>} checked={selectedIds.includes(item.id)} disabled={batchBusy} onChange={() => setSelection(current => toggleBatch(current, batchScope, item.id))} /> : undefined}
      operator={operator}
      busy={batchBusy || busyId === item.id}
      open={openId === item.id}
      onToggle={() => { setOpen(openId === item.id ? null : item.id); readOnOpen(item); }}
      onRead={() => void update(item, () => markInboxRead(item.id, item.revision))}
      onResolve={(action) => action.style === "danger" ? setConfirming({ item, action }) : void update(item, () => resolveInboxItem(item.id, action.id, item.revision))}
      onOpened={readOnOpen}
    />
  );
  const entryRow = (entry: InboxEntry) => entry.kind === "item" ? row(entry.item) : (
    <InboxGroupRow
      key={entry.group.key}
      group={entry.group}
      name={projects.find((project) => project.id === entry.group.projectId)?.name ?? null}
      showSource={showSourceTag}
      busy={busyGroup === entry.group.key}
      onOpen={() => setGroup(entry.group.key)}
      onRead={() => void readGroup(entry.group)}
    />
  );
  const batchDock = selectedIds.length > 0 ? (
    <div className="mx-auto w-full max-w-page">
      <div
        id={batchToolbarId}
        data-inbox-batch-dock=""
        data-action-group="selection"
        data-selection-scope={batchScope}
        role="region"
        aria-label="批量标为已读"
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2"
      >
        <span role="status" className="text-ui font-semibold tabular-nums text-text">已选 {selectedIds.length} 条</span>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="text" size="sm" disabled={pageSelection.checked || batchBusy || !!busyId || markingAll || !!busyGroup} onClick={() => setSelection({ scope: batchScope, ids: eligibleIds })}>全选已加载的 {eligibleIds.length} 条</Button>
          <Button variant="text" size="sm" disabled={batchBusy || !!busyId || markingAll || !!busyGroup} onClick={() => setSelection({ scope: batchScope, ids: [] })}>清除选择</Button>
          <Button actionKind="set" variant="primary" size="sm" loading={batchBusy} disabled={!!busyId || markingAll || !!busyGroup} onClick={() => void readSelected()}>所选标为已读</Button>
        </div>
      </div>
    </div>
  ) : undefined;

  return (
    <div data-inbox-canvas="" className="h-full min-h-0">
    <PageShell
      title="收件箱"
      spacing="compact"
      fullWidthStickyChrome
      dock={batchDock}
      // The page's one row of controls, over the list they narrow (R19, audit D C1): 全部 / 未读 are its views, as the tabs of every list
      // page; and, when the notices come from more than one place, which place — chips for the sources that have any.
      toolbar={{
        label: "收件箱筛选",
        views: {
          label: "消息视图", value: filter, onChange: (next) => chooseFilter(next as Filter), panelId: "inbox-list",
          items: [{ value: "all", label: "全部" }, { value: "unread", label: "未读", ...(unreadTotal ? { count: unreadTotal } : {}) }],
        },
        // 「全部已读」 is an action on the list below, so it is the toolbar's — a small control inside the toolbar rather than a header action.
        actions: (
          <Button variant="text" size="sm" actionKind="set" loading={markingAll} disabled={!hasUnread || batchBusy} onClick={() => void readAll()}>
            {!markingAll && <CheckCheck size={16} aria-hidden="true" />}全部已读
          </Button>
        ),
        filters: sources.length > 1 || Boolean(source) ? [{
          kind: "chips" as const, label: "消息来源", value: source, neutral: "", onChange: chooseSource,
          options: [{ value: "", label: "全部来源" }, ...sourceOptions.map((entry) => ({ value: entry.type, label: INBOX_SOURCE_WORDS[entry.type], count: entry.count }))],
        }] : [],
      }}
    >
      <span ref={scrollAnchor} hidden />
      {batchNotice && (
        <div role="status" data-inbox-notice="" className="mb-4 flex items-center justify-between gap-3 rounded-card px-4 py-2.5 text-ui text-text-2">
          <span className="min-w-0 break-words">{batchNotice}</span>
          <IconButton icon={X} label="关闭提示" size="sm" onClick={() => setBatchNotice("")} />
        </div>
      )}
      {error && <LoadError className="mb-4" message={error} onRetry={() => void reload()} />}
      {!error && safetyUnreadable && items !== null && (
        <div className="mb-4">
          <Note action={<Button size="sm" variant="secondary" onClick={() => void refresh()}>重试</Button>}>需要优先查看的消息暂时读不到</Note>
        </div>
      )}
      <div className="space-y-4">
        {items === null || order === null ? (
          <div data-inbox-sheet="messages">
            <section data-inbox-section="messages" className="p-4"><RunsSkeleton filter={false} /></section>
          </div>
        ) : items.length === 0 && order.pinned.length === 0 ? (
          !error && <div data-inbox-empty=""><EmptyState icon={MailOpen} title={filter === "unread" ? "没有未读消息" : "收件箱为空"}
            reason={filter === "unread" ? undefined : "定时任务的结果、长任务的进展、别人分享给你的记忆和每天的前沿精选会送到这里。"} /></div>
        ) : (
          <>
            <div data-inbox-sheet="messages" data-inbox-batching={selectedIds.length > 0 ? "true" : undefined}>
              {pinnedEntries.length > 0 && (
                <section aria-labelledby="inbox-pinned" data-inbox-section="safety">
                  <div data-inbox-sheet-head="safety" className="flex items-center justify-between gap-3 px-4 py-3">
                    <h2 id="inbox-pinned" className="flex items-center gap-2 text-ui font-semibold text-danger-strong">
                      <ShieldAlert size={16} aria-hidden="true" />需要优先查看 · 未读 {safetyUnread} 条
                    </h2>
                  </div>
                  <div className="p-2">
                    <List label="需要优先查看" divided>{pinnedEntries.map(entryRow)}</List>
                  </div>
                  {safety?.cursor && !source && <div className="px-4 pb-3"><ShowMore remaining={null} unit="条" loading={loadingSafety} onMore={() => void loadMoreSafety()} /></div>}
                </section>
              )}
              {restEntries.length > 0 && (
                <section data-inbox-section="messages">
                  {pinnedEntries.length > 0 && (
                    <div data-inbox-sheet-head="messages" className="flex items-center justify-between gap-3 px-4 py-3">
                      <h2 className="text-ui font-semibold text-text-2">其他消息</h2>
                    </div>
                  )}
                  <div className="p-2">
                    <List label="消息" divided>{restEntries.map(entryRow)}</List>
                  </div>
                </section>
              )}
              {pinnedEntries.length === 0 && restEntries.length === 0 && source && (cursor || safety?.cursor) && (
                <section data-inbox-section="messages" className="px-4 py-8 text-center text-ui text-text-2">
                  当前已加载消息中暂无此来源，点击下方可继续加载更早通知。
                </section>
              )}
            </div>
            {cursor && <ShowMore remaining={null} unit="条" loading={loadingMore} onMore={() => void loadMore()} />}
          </>
        )}
      </div>
      {confirming && (() => {
        const { item, action } = confirming;
        // The Feishu notice asks what the settings page asks; any other danger decision says what it will do in general terms.
        const copy = action.id === FEISHU_UNBIND_ACTION ? FEISHU_UNBIND_CONFIRM
          : { title: `${action.label}？`, body: `这条消息会按“${action.label}”处理，处理后不能改回来。`, confirmLabel: action.label };
        return <ConfirmDialog title={copy.title} subject={action.id === FEISHU_UNBIND_ACTION ? undefined : item.title} body={copy.body} confirmLabel={copy.confirmLabel} busy={busyId === item.id}
          onConfirm={() => { setConfirming(null); void update(item, () => resolveInboxItem(item.id, action.id, item.revision)); }} onCancel={() => setConfirming(null)} />;
      })()}
      {openGroupEntry && (
        <Drawer
          title={inboxGroupTitle(openGroupEntry.group, projects.find((project) => project.id === openGroupEntry.group.projectId)?.name)}
          description={`${openGroupEntry.group.items.length} 条${openGroupEntry.group.unread > 0 ? `，${openGroupEntry.group.unread} 条未读` : ""}`}
          onClose={() => setGroup(null)}
          widthClassName="max-w-2xl"
          actions={!openGroupEntry.group.safety && openGroupEntry.group.unread > 0 ? (
            <Button actionKind="set" variant="text" size="sm" loading={busyGroup === openGroupEntry.group.key} onClick={() => void readGroup(openGroupEntry.group)}>全部标为已读</Button>
          ) : undefined}
        >
          <List label="这一组的消息" divided>{openGroupEntry.group.items.map(row)}</List>
        </Drawer>
      )}
    </PageShell>
    </div>
  );
}

/** A notice's read shape; safety keeps its own explicit symbol regardless of read state. */
function InboxNoticeIcon({ unread, safety }: { unread: boolean; safety: boolean }) {
  const Icon = safety ? ShieldAlert : unread ? Mail : MailOpen;
  return (
    <span aria-hidden="true" className={cn(
      "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
      safety ? "bg-danger-soft text-danger" : unread ? "bg-info-soft text-info" : "bg-surface-2 text-text-3",
    )}>
      <Icon size={16} />
    </span>
  );
}

/** The existing relative time and machine-readable timestamp, with a quiet reading cue. */
function InboxTime({ createdAt }: { createdAt: string }) {
  return <span className="inline-flex items-center gap-1 whitespace-nowrap text-caption text-text-3">
    <Clock size={16} aria-hidden="true" className="opacity-70" />
    <time dateTime={createdAt} className="tabular-nums">{inboxWhen(createdAt)}</time>
  </span>;
}

/** A folded group's row: the subject and the count, the newest notice under it, and the way to read them all at once. */
function InboxGroupRow({ group, name, showSource = false, busy, onOpen, onRead }: { group: InboxGroup; name: string | null; showSource?: boolean; busy: boolean; onOpen: () => void; onRead: () => void }) {
  const unread = group.unread > 0;
  const sourceLabel = INBOX_SOURCE_WORDS[group.source];
  return (
    <ListRow
      className={cn("py-3.5", unread && "inbox-row-unread")}
      leading={<span data-inbox-leading="" className="flex min-h-11 w-12 items-center gap-1.5"><span aria-hidden="true" data-inbox-check-spacer="" className="w-4 shrink-0" /><InboxNoticeIcon unread={unread} safety={group.safety} /></span>}
      title={<span className="block line-clamp-2">{inboxGroupTitle(group, name)}{unread && <span className="sr-only">（有未读）</span>}</span>}
      onOpen={onOpen}
      unread={unread}
      muted={!unread}
      meta={(
        <span className="mt-0.5 block truncate">
          {unread && <span className={group.safety ? "font-semibold text-danger-strong" : "font-semibold text-accent"}>{`${group.unread} 条未读 · `}</span>}
          {group.latest.title}
        </span>
      )}
      trailing={(
        <>
          {showSource && sourceLabel && <Tag tone="neutral">{sourceLabel}</Tag>}
          <InboxTime createdAt={group.latest.createdAt} />
        </>
      )}
      actions={unread && !group.safety ? <IconButton icon={Check} label="全部标为已读" size="sm" disabled={busy} onClick={onRead} /> : undefined}
    />
  );
}

/** Where an item's action goes when it is navigation rather than a decision. */
function actionHref(item: InboxItem, action: InboxAction): string | null {
  if (action.id !== "open" || !item.source) return null;
  // The frontier daily of a day names itself `frontier-daily:<YYYY-MM-DD>`, the key it is pushed under, and opens on that issue.
  const frontierHref = frontierNoticeHref(item.source);
  if (frontierHref) return frontierHref;
  // A notice names a run, and a run is read in the conversation it happened in.
  // Only the ledger knows which conversation that is, so this stays the run's
  // own address and `RunRedirect` resolves it (router.tsx).
  if (item.source.type === "run") return `/app/runs?run=${encodeURIComponent(item.source.id)}`;
  // A share (flywheel F17): a delivery opens the preview-and-try page; its withdrawal and a take-down open the memory page, where the
  // pack's shelf says what happened.
  if (item.source.type === "share") return shareNoticeHref(item.source);
  // A memory's confirm, correct and delete controls are on its own page; the invitation of a new account opens the import there.
  if (item.source.type === "memory") return item.source.id === "import" ? "/app/memory/overview?import=1" : `/app/memory?record=${encodeURIComponent(item.source.id)}`;
  // A 循证 GEO notice names the page it is about: `<geoId>/<tab>[/<item>]`.
  if (item.source.type === "geo") {
    const signal = geoSignalHref(item.source.id);
    if (signal) return signal;
    if (/^[A-Za-z0-9_-]{1,80}(?:\/[A-Za-z0-9_-]{1,80}){0,2}$/.test(item.source.id)) return `/app/geo/${item.source.id}`;
  }
  // A 虚拟临床研究 notice names a study and, optionally, its tab: `<studyId>[/<tab>]`.
  // The study page's address has exactly those two segments, so a third one —
  // or anything that is not an id — is not an address and opens nothing.
  if (item.source.type === "vcr" && /^[A-Za-z0-9_-]{1,80}(?:\/[A-Za-z0-9_-]{1,80})?$/.test(item.source.id)) return `/app/virtual-research/${item.source.id}`;
  return null;
}

function InboxRow({ item, showSource = false, selection, operator, busy, open, onToggle, onRead, onResolve, onOpened }: {
  item: InboxItem;
  showSource?: boolean;
  selection?: import("react").ReactNode;
  operator: boolean;
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  onRead: () => void;
  onResolve: (action: InboxAction) => void;
  onOpened: (item: InboxItem) => void;
}) {
  const unread = !item.readAt;
  const safety = severityOf(item) === "safety";
  const resolved = Boolean(item.resolvedAt);
  const openAction = item.actions.find((action) => actionHref(item, action) != null);
  const href = openAction ? actionHref(item, openAction) : null;
  // A decision disappears once made; the way to what the notice names does not.
  const decisions = resolved ? [] : item.actions.filter((action) => actionHref(item, action) == null);
  const waiting = !resolved && (unread || decisions.length > 0) ? WAITING[item.noticeType] : undefined;
  const decided = resolved && item.resolution != null && item.resolution.actionId !== "open";
  const body = splitNoticeBody(item.body);
  const hasBody = body.lines.length > 0 || (operator && body.technical.length > 0);
  const sourceLabel = item.source ? INBOX_SOURCE_WORDS[inboxSourceOf(item)] : null;
  return (
    <ListRow
      className={cn("py-3.5", unread && "inbox-row-unread")}
      leading={<span data-inbox-leading="" className="flex min-h-11 w-12 items-center gap-1.5">
        <span data-inbox-check={selection ? "" : undefined} className="flex w-4 shrink-0 items-center">{selection}</span>
        <InboxNoticeIcon unread={unread} safety={safety} />
      </span>}
      // Two lines of title on a phone, then an ellipsis; an open row shows the whole of it.
      title={<span className={cn("block", !(open && !href) && "line-clamp-2")}>{item.title}{unread && <span className="sr-only">（未读）</span>}</span>}
      to={href ?? undefined}
      // A notice with no body and no address has nothing to open: it is a line, and 「标为已读」 is its control.
      onOpen={href ? () => onOpened(item) : hasBody ? onToggle : undefined}
      expanded={href || !hasBody ? undefined : open}
      unread={unread}
      muted={!unread}
      meta={hasBody ? <InboxBody body={item.body} open={!href && open} operator={operator} className="mt-1" /> : undefined}
      trailing={(
        <>
          {showSource && sourceLabel && <Tag tone="neutral">{sourceLabel}</Tag>}
          {waiting && <Tag tone={safety ? "safety" : "warn"}>{waiting}</Tag>}
          {decided && <Tag tone="neutral">已处理</Tag>}
          <InboxTime createdAt={item.createdAt} />
        </>
      )}
      actions={unread ? <IconButton icon={Check} label="标为已读" size="sm" disabled={busy} onClick={onRead} /> : undefined}
      menu={decisions.length > 0 ? (
        <Menu
          label="处理"
          items={decisions.map((action) => ({
            label: action.label,
            destructive: action.style === "danger",
            disabled: busy,
            onSelect: () => onResolve(action),
          }))}
        />
      ) : undefined}
    />
  );
}
