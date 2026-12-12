import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY } from "./apiClient";
import {
  evimedSearchFailure, readEvimedCollections, readEvimedSearchDetail,
  type EvimedCollectionCategory, type EvimedSearchDetail, type EvimedSearchFailure, type EvimedSearchItem, type EvimedSearchResult,
} from "./evimedSearchClient";

export const EVIMED_COLLECTION_TABS = [
  { value: "literature", label: "文献" }, { value: "guidelines", label: "指南" }, { value: "drugs", label: "说明书" },
] as const;
type Resource<T> = { key: string; status: "loading"; data?: T }
  | { key: string; status: "success"; data: T }
  | { key: string; status: "error"; error: EvimedSearchFailure; data?: T };
type Entry<T> = { data: T; expiresAt: number };
export interface EvimedCollectionsStateOptions {
  masterDetail?: boolean;
  listScroller?: RefObject<HTMLElement | null>;
}
const TTL = 5 * 60_000;
const LIMIT = 24;
const PAGE_SIZE = 10;
const categoryOf = (value?: string): EvimedCollectionCategory => value === "guidelines" || value === "drugs" ? value : "literature";
const identity = (category: EvimedCollectionCategory, id: string) => JSON.stringify([category, id]);

function remember<T>(entries: Map<string, Entry<T>>, key: string, data: T) {
  entries.delete(key);
  entries.set(key, { data, expiresAt: Date.now() + TTL });
  if (entries.size > LIMIT) entries.delete(entries.keys().next().value!);
}

function failureOf(error: unknown): EvimedSearchFailure {
  const failure = evimedSearchFailure(error);
  return failure.message === "暂时无法读取检索结果，请重试。"
    ? { ...failure, message: "暂时无法读取收藏，请重试。" } : failure;
}

/** The account's collection list, with no document/project filters carried into it. */
function collectionPath(category: EvimedCollectionCategory, page = 1) {
  const params = new URLSearchParams({ view: "collections", category });
  if (page > 1) params.set("page", String(page));
  return `/app/files?${params}`;
}

/** Account collections live only in this mounted view; URL history owns category and page. */
export function useEvimedCollectionsState(enabled = true, { masterDetail = false, listScroller }: EvimedCollectionsStateOptions = {}) {
  const [params] = useSearchParams();
  const rawCategory = params.get("category") ?? undefined;
  const category = categoryOf(rawCategory);
  const validCategory = !rawCategory || EVIMED_COLLECTION_TABS.some(tab => tab.value === rawCategory);
  const location = useLocation();
  const navigate = useNavigate();
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.get("page") ?? "1", 10) || 1));
  const detailRef = params.get("detail");
  const listKey = identity(category, String(page));
  const detailKey = identity(category, detailRef ?? "");
  const [listRevision, setListRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const [, renderChanges] = useState(0);
  const [listState, setListState] = useState<Resource<EvimedSearchResult>>({ key: "", status: "loading" });
  const [detailState, setDetailState] = useState<Resource<EvimedSearchDetail>>({ key: "", status: "loading" });
  const rootRef = useRef<HTMLDivElement>(null);
  const memory = useRef({
    epoch: 0, listController: null as AbortController | null, detailController: null as AbortController | null,
    readingList: null as { key: string; category: EvimedCollectionCategory; retained: boolean } | null,
    lists: new Map<string, Entry<EvimedSearchResult>>(), details: new Map<string, Entry<EvimedSearchDetail>>(),
    views: new Map<EvimedCollectionCategory, number>(), scroll: new Map<string, number>(),
    selected: new Map<EvimedCollectionCategory, EvimedSearchItem[]>(), flags: new Map<string, boolean>(),
    mutations: new Map<string, { view: string; confirmed: boolean }>(),
  });
  const store = memory.current;
  const epoch = store.epoch;
  const listRequestKey = `${listKey}:${listRevision}`;
  const detailRequestKey = `${detailKey}:${detailRevision}`;
  const listEnabled = enabled && validCategory && (masterDetail || !detailRef);
  const detailEnabled = enabled && validCategory && Boolean(detailRef);
  const latestListRequest = useRef<string | null>(listRequestKey);
  const latestDetailRequest = useRef<string | null>(detailRequestKey);
  latestListRequest.current = listEnabled ? listRequestKey : null;
  latestDetailRequest.current = detailEnabled ? detailRequestKey : null;
  const latestView = useRef({ enabled, category, key: location.key });
  latestView.current = { enabled, category, key: location.key };
  const entry = store.lists.get(listKey);
  const readerEntry = store.details.get(detailKey);
  const state: Resource<EvimedSearchResult> = entry && entry.expiresAt > Date.now()
    ? { key: listRequestKey, status: "success", data: entry.data }
    : listState.key === listRequestKey ? listState : { key: listRequestKey, status: "loading", data: entry?.data };
  const readerState: Resource<EvimedSearchDetail> = readerEntry && readerEntry.expiresAt > Date.now()
    ? { key: detailRequestKey, status: "success", data: readerEntry.data }
    : detailState.key === detailRequestKey ? detailState : { key: detailRequestKey, status: "loading" };
  const result = state.data ?? null;
  const hasResult = Boolean(result);
  const selectedItems = store.selected.get(category) ?? [];
  const listPath = collectionPath(category, page);
  const currentPath = `${location.pathname}${location.search}`;
  const readerOnly = !masterDetail && Boolean(detailRef);

  const scroller = useCallback(() => listScroller?.current
    ?? rootRef.current?.querySelector("[data-page-header]")?.closest<HTMLElement>(".overflow-y-auto") ?? null, [listScroller]);
  function captureScroll() {
    const element = scroller();
    if (element && !readerOnly && result) store.scroll.set(listKey, element.scrollTop);
  }
  const clearPrivate = useCallback(() => {
    store.listController?.abort(); store.detailController?.abort(); store.readingList = null; store.epoch += 1;
    store.lists.clear(); store.details.clear(); store.views.clear(); store.scroll.clear(); store.selected.clear(); store.flags.clear();
    store.mutations.clear();
    setListState({ key: "", status: "loading" }); setDetailState({ key: "", status: "loading" });
  }, [store]);
  const refuseAuthorization = useCallback((failure: EvimedSearchFailure) => {
    clearPrivate();
    setListState({ key: latestListRequest.current ?? "", status: "error", error: failure });
    setDetailState({ key: latestDetailRequest.current ?? "", status: "error", error: failure });
  }, [clearPrivate]);

  useLayoutEffect(() => { if (enabled) store.views.set(category, page); }, [category, enabled, page, store]);
  useEffect(() => {
    const clearSession = () => {
      clearPrivate();
      setListRevision(value => value + 1); setDetailRevision(value => value + 1);
      if (enabled) navigate(collectionPath(category), { replace: true });
    };
    const sync = (event: StorageEvent) => { if (event.key === WEB_SESSION_SYNC_STORAGE_KEY || event.key === null) clearSession(); };
    window.addEventListener(WEB_SESSION_STARTED_EVENT, clearSession);
    window.addEventListener(WEB_SESSION_ENDED_EVENT, clearSession);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(WEB_SESSION_STARTED_EVENT, clearSession);
      window.removeEventListener(WEB_SESSION_ENDED_EVENT, clearSession);
      window.removeEventListener("storage", sync);
    };
  }, [category, clearPrivate, enabled, navigate]);

  useEffect(() => {
    if (!listEnabled) return undefined;
    const controller = new AbortController(); const requestEpoch = store.epoch;
    store.listController = controller;
    const current = () => !controller.signal.aborted && store.epoch === requestEpoch && latestListRequest.current === listRequestKey;
    const previous = store.lists.get(listKey);
    if (previous && previous.expiresAt > Date.now()) {
      store.lists.delete(listKey); store.lists.set(listKey, previous);
      setListState({ key: listRequestKey, status: "success", data: previous.data });
    } else {
      store.readingList = { key: listRequestKey, category, retained: Boolean(previous?.data) };
      setListState({ key: listRequestKey, status: "loading", data: previous?.data });
      readEvimedCollections(category, { page, pageSize: PAGE_SIZE }, controller.signal).then(data => {
        if (!current()) return;
        store.readingList = null;
        const next = { ...data, items: data.items.map(item => ({ ...item, collected: store.flags.get(identity(category, item.id)) ?? item.collected })) };
        remember(store.lists, listKey, next);
        for (const key of store.scroll.keys()) if (!store.lists.has(key)) store.scroll.delete(key);
        setListState({ key: listRequestKey, status: "success", data: next });
      }, (error: unknown) => {
        if (!current()) return;
        store.readingList = null;
        const failure = failureOf(error);
        if (failure.action === "login") refuseAuthorization(failure);
        else setListState({ key: listRequestKey, status: "error", error: failure, data: previous?.data });
      });
    }
    return () => {
      controller.abort();
      if (store.listController === controller) store.readingList = null;
    };
  }, [category, listEnabled, listKey, listRequestKey, page, refuseAuthorization, store]);

  useEffect(() => {
    if (!detailEnabled || !detailRef) return undefined;
    const controller = new AbortController(); const requestEpoch = store.epoch;
    store.detailController = controller;
    const current = () => !controller.signal.aborted && store.epoch === requestEpoch && latestDetailRequest.current === detailRequestKey;
    const hit = store.details.get(detailKey);
    if (hit && hit.expiresAt > Date.now()) {
      store.details.delete(detailKey); store.details.set(detailKey, hit);
      setDetailState({ key: detailRequestKey, status: "success", data: hit.data });
    } else {
      setDetailState({ key: detailRequestKey, status: "loading" });
      readEvimedSearchDetail(category, detailRef, controller.signal).then(data => {
        if (!current()) return;
        const known = data.id ? store.flags.get(identity(category, data.id)) : undefined;
        const listed = data.id ? [...store.lists.values()].flatMap(value => value.data.category === category ? value.data.items : []).find(item => item.id === data.id) : undefined;
        const detail = { ...data, collected: known ?? data.collected ?? listed?.collected ?? null };
        remember(store.details, detailKey, detail);
        setDetailState({ key: detailRequestKey, status: "success", data: detail });
      }, (error: unknown) => {
        if (!current()) return;
        const failure = failureOf(error);
        if (failure.action === "login") refuseAuthorization(failure);
        else setDetailState({ key: detailRequestKey, status: "error", error: failure });
      });
    }
    return () => controller.abort();
  }, [category, detailEnabled, detailKey, detailRef, detailRequestKey, refuseAuthorization, store]);

  const scrollBinding = useRef<{ element: HTMLElement; key: string; readable: boolean; save?: () => void } | null>(null);
  // A narrow reader swaps out the list node. Inspect each commit, but restore only a new node or list.
  useLayoutEffect(() => {
    const element = enabled ? scroller() : null;
    const key = readerOnly ? `reader:${detailKey}` : listKey;
    const readable = !readerOnly && hasResult;
    const previous = scrollBinding.current;
    if (previous?.element === element && previous.key === key && previous.readable === readable) return;
    if (previous?.save) previous.element.removeEventListener("scroll", previous.save);
    scrollBinding.current = null;
    if (!element) return;
    element.scrollTop = readable ? store.scroll.get(listKey) ?? 0 : 0;
    const save = readable ? () => { store.scroll.set(listKey, element.scrollTop); } : undefined;
    if (save) element.addEventListener("scroll", save, { passive: true });
    scrollBinding.current = { element, key, readable, save };
  });
  useEffect(() => () => {
    const binding = scrollBinding.current;
    if (binding?.save) binding.element.removeEventListener("scroll", binding.save);
  }, []);

  function switchCategory(next: EvimedCollectionCategory) {
    if (next === category && !detailRef) return;
    captureScroll();
    navigate(collectionPath(next, store.views.get(next) ?? 1));
  }
  function changePage(next: number) {
    if (!Number.isInteger(next) || next < 1 || next > 1000 || next === page) return;
    captureScroll(); navigate(collectionPath(category, next));
  }
  function openDetail(item: EvimedSearchItem) {
    if (!item.detailRef) return;
    captureScroll();
    navigate(`${listPath}&detail=${encodeURIComponent(item.detailRef)}`, { state: { returnTo: listPath } });
  }
  function refresh() {
    captureScroll(); store.listController?.abort(); store.detailController?.abort();
    for (const value of store.lists.values()) if (value.data.category === category) value.expiresAt = 0;
    for (const key of store.details.keys()) if (JSON.parse(key)[0] === category) store.details.delete(key);
    for (const key of store.flags.keys()) if (JSON.parse(key)[0] === category) store.flags.delete(key);
    store.selected.delete(category);
    setListRevision(value => value + 1); setDetailRevision(value => value + 1);
    if (detailRef && !masterDetail) navigate(listPath, { replace: true });
  }
  function retryDetail() {
    store.detailController?.abort(); store.details.delete(detailKey); setDetailRevision(value => value + 1);
  }
  function selectItems(items: EvimedSearchItem[], selected: boolean) {
    const next = new Map((store.selected.get(category) ?? []).map(item => [item.id, item]));
    for (const item of items) {
      if (!selected) next.delete(item.id);
      else if (item.actionRef && next.size < 20) next.set(item.id, item);
    }
    store.selected.set(category, [...next.values()]); renderChanges(value => value + 1);
  }
  function clearSelection() { store.selected.delete(category); renderChanges(value => value + 1); }

  function collectionPending(actionRef: string, pending: boolean) {
    if (store.epoch !== epoch) return;
    // Abort cannot undo a provider-side write. A later visit must re-read its membership.
    for (const value of store.lists.values()) if (value.data.category === category) value.expiresAt = 0;
    for (const [key, value] of store.details) if (JSON.parse(key)[0] === category) value.expiresAt = 0;
    if (pending) for (const key of store.flags.keys()) if (JSON.parse(key)[0] === category) store.flags.delete(key);
    const mutationKey = identity(category, actionRef);
    if (pending) store.mutations.set(mutationKey, { view: location.key, confirmed: false });
    else {
      const mutation = store.mutations.get(mutationKey);
      store.mutations.delete(mutationKey);
      // A write abandoned in another view may still commit after a newer list was cached.
      if (mutation && !mutation.confirmed && mutation.view !== latestView.current.key
        && latestView.current.enabled && latestView.current.category === category) setListRevision(value => value + 1);
    }
  }

  function updateCollected(actionRef: string, collected: boolean) {
    if (store.epoch !== epoch) return;
    const mutation = store.mutations.get(identity(category, actionRef));
    if (mutation) mutation.confirmed = true;
    const lists = [...store.lists.values()].filter(value => value.data.category === category);
    const details = [...store.details.entries()].filter(([key]) => JSON.parse(key)[0] === category).map(([, value]) => value);
    const target = lists.flatMap(value => value.data.items).find(item => item.actionRef === actionRef)
      ?? details.map(value => value.data).find(item => item.actionRef === actionRef);
    if (!target?.id) return;
    const flagKey = identity(category, target.id);
    const before = store.flags.get(flagKey) ?? target.collected;
    const delta = typeof before === "boolean" && before !== collected ? collected ? 1 : -1 : 0;
    // A confirmed write supersedes an earlier list snapshot, never its companion detail read.
    const reading = store.readingList?.category === category ? store.readingList : null;
    if (reading) { store.listController?.abort(); store.readingList = null; }
    store.flags.set(flagKey, collected);
    const patchItem = <T extends { id?: string; collected?: boolean | null }>(item: T): T => item.id === target.id ? { ...item, collected } : item;
    for (const value of lists) value.data = { ...value.data, total: Math.max(0, value.data.total + delta), items: value.data.items.map(patchItem) };
    for (const value of details) value.data = patchItem(value.data);
    store.selected.set(category, (store.selected.get(category) ?? []).map(patchItem));
    setListState(value => {
      if (!value.data || value.data.category !== category) return value;
      const data = { ...value.data, total: Math.max(0, value.data.total + delta), items: value.data.items.map(patchItem) };
      return reading ? { key: value.key, status: "success", data } : { ...value, data };
    });
    if (reading && !reading.retained) setListRevision(value => value + 1);
    setDetailState(value => value.key === detailRequestKey && value.data ? { ...value, data: patchItem(value.data) } : value);
    renderChanges(value => value + 1);
  }

  return {
    rootRef, validCategory, category, page, detailRef, listPath, currentPath, state, readerState, result,
    busy: state.status === "loading", selectedItems, switchCategory, changePage, openDetail, refresh, retryDetail, selectItems, clearSelection, updateCollected, collectionPending,
  };
}
