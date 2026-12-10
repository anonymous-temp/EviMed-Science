import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";

type SharedEntry = { scope: string; key: string; data: unknown };
type SharedRead = { scope: string; key: string; controller: AbortController };
type SharedReader = { scope: string; key: string; refresh: () => void };
const sharedEntries = new Map<string, SharedEntry>();
const sharedReads = new Set<SharedRead>();
const sharedReaders = new Set<SharedReader>();
const sharedKey = (scope: string, key: string) => JSON.stringify([scope, key]);

subscribeSessionBoundary(() => {
  sharedEntries.clear();
  for (const read of sharedReads) read.controller.abort();
  sharedReads.clear();
});

/** Discard reusable results after a confirmed write and revalidate visible matching readers. */
export function invalidateEvidenceZoneData(scope: string, prefix = "") {
  for (const [id, entry] of sharedEntries) {
    if (entry.scope === scope && entry.key.startsWith(prefix)) sharedEntries.delete(id);
  }
  for (const read of sharedReads) {
    if (read.scope === scope && read.key.startsWith(prefix)) read.controller.abort();
  }
  for (const reader of sharedReaders) {
    if (reader.scope === scope && reader.key.startsWith(prefix)) reader.refresh();
  }
}

type ReadOptions = { sharedScope?: string; enabled?: boolean };
type ReadState<T> = { key: string; generation: number; revision: number; scope?: string; data?: T; loading: boolean; error?: unknown };

/** Reads revalidate on entry and retain useful results on failure; shared scopes survive route unmounts only within this session. */
export function useEvidenceZoneData<T>(key: string, loader: (signal: AbortSignal) => Promise<T>, { sharedScope: scope, enabled = true }: ReadOptions = {}) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const cache = useRef({ generation, entries: new Map<string, T>() });
  if (cache.current.generation !== generation) cache.current = { generation, entries: new Map() };
  const load = useRef(loader); load.current = loader;
  const [revision, setRevision] = useState(0);
  const cached = scope === undefined ? cache.current.entries.get(key) : sharedEntries.get(sharedKey(scope, key))?.data as T | undefined;
  const [state, setState] = useState<ReadState<T>>({ key, generation, revision, scope, data: cached, loading: true });
  const displayed = useRef(state); displayed.current = state;
  useEffect(() => {
    if (scope === undefined || !enabled) return;
    const reader: SharedReader = { scope, key, refresh: () => {
      if (generation === sessionGeneration()) setRevision(value => value + 1);
    } };
    sharedReaders.add(reader);
    return () => { sharedReaders.delete(reader); };
  }, [scope, key, generation, enabled]);
  useEffect(() => {
    if (!enabled) {
      setState(previous => previous.loading ? previous : { ...previous, loading: true });
      return;
    }
    const controller = new AbortController();
    const read = scope === undefined ? undefined : { scope, key, controller };
    if (read) sharedReads.add(read);
    const visible = displayed.current;
    const shared = scope === undefined ? undefined : sharedEntries.get(sharedKey(scope, key));
    const prior = scope === undefined ? cache.current.entries.get(key)
      : shared ? shared.data as T
        : visible.key === key && visible.scope === scope && visible.generation === generation ? visible.data : undefined;
    setState({ key, generation, revision, scope, data: prior, loading: true });
    void load.current(controller.signal).then(data => {
      if (controller.signal.aborted || generation !== sessionGeneration()) return;
      if (scope === undefined) {
        cache.current.entries.set(key, data);
        if (cache.current.entries.size > 24) cache.current.entries.delete(cache.current.entries.keys().next().value!);
      } else {
        const id = sharedKey(scope, key);
        sharedEntries.delete(id);
        sharedEntries.set(id, { scope, key, data });
        if (sharedEntries.size > 96) sharedEntries.delete(sharedEntries.keys().next().value!);
      }
      setState({ key, generation, revision, scope, data, loading: false });
    }).catch(error => {
      if (controller.signal.aborted || generation !== sessionGeneration()) return;
      setState({ key, generation, revision, scope, data: prior, loading: false, error });
    }).finally(() => {
      if (read) sharedReads.delete(read);
    });
    return () => {
      controller.abort();
      if (read) sharedReads.delete(read);
    };
  }, [key, revision, generation, scope, enabled]);
  const current = state.key === key && state.generation === generation && state.scope === scope;
  return {
    data: enabled ? current ? state.data : cached : undefined,
    loading: enabled && (!current || state.loading || state.revision !== revision),
    error: enabled && current && state.revision === revision ? state.error : undefined,
    reload: () => { if (enabled && generation === sessionGeneration()) setRevision(value => value + 1); },
    invalidate: (prefix: string) => {
      if (generation !== sessionGeneration()) return;
      if (scope !== undefined) invalidateEvidenceZoneData(scope, prefix);
      else for (const entry of cache.current.entries.keys()) if (entry.startsWith(prefix)) cache.current.entries.delete(entry);
    },
  };
}
