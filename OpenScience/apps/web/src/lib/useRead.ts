import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

/**
 * A read in three states (2026-12-11, "an empty set is not OK unless it was checked"): what was read, a read that came back truly
 * empty, and a read that did not happen. A failed read is never drawn as an empty list or a zero; it says so, with its retry. The
 * last data read stays beside a later failure (`previous`), so a refresh that fails does not wipe what the page already showed.
 */
export type ReadState<T> =
  | { kind: "loading"; previous?: T }
  | { kind: "data"; data: T }
  | { kind: "empty" }
  | { kind: "failed"; error: unknown; previous?: T };

export function readStateOf<T>(data: T, isEmpty: (data: T) => boolean): ReadState<T> {
  return isEmpty(data) ? { kind: "empty" } : { kind: "data", data };
}

/** An array is empty when it has no items; anything else is read as data. */
export function emptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

/**
 * Run `read` whenever `deps` change and on `reload`, and keep its result as a `ReadState`. `enabled: false` leaves it loading with no
 * request (the page has nothing to read yet). A stale answer — from a read a newer one replaced, or after unmount — is dropped.
 */
export function useRead<T>(read: () => Promise<T>, deps: DependencyList, { isEmpty = emptyList, enabled = true }: { isEmpty?: (data: T) => boolean; enabled?: boolean } = {}) {
  const [state, setState] = useState<ReadState<T>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const last = useRef<T | undefined>(undefined);
  const reader = useRef(read);
  reader.current = read;
  const emptiness = useRef(isEmpty);
  emptiness.current = isEmpty;
  // What another subject read is not this subject's previous answer: new deps forget it, a retry of the same deps keeps it
  // (review R9, 2026-12-11). Declared before the read so it runs first.
  useEffect(() => {
    last.current = undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps name the subject
  }, deps);
  useEffect(() => {
    const at = ++generation.current;
    if (!enabled) { last.current = undefined; setState({ kind: "loading" }); return; }
    setState({ kind: "loading", previous: last.current });
    reader.current().then(
      // An empty answer is not kept as "what the page showed": a later failure then says it failed, with nothing beside it.
      (data) => { if (at !== generation.current) return; last.current = emptiness.current(data) ? undefined : data; setState(readStateOf(data, emptiness.current)); },
      (error: unknown) => { if (at === generation.current) setState({ kind: "failed", error, previous: last.current }); },
    );
    return () => { if (generation.current === at) generation.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps decide when to read again
  }, [...deps, enabled, attempt]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, reload };
}
