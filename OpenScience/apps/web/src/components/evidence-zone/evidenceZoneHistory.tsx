import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useLocation, useNavigationType } from "react-router";
import { useShowMore } from "@/components/ui/ShowMore";
import type { EvidenceZoneCard } from "@/lib/evimedEvidenceZoneClient";
import { subscribeBeforeHistoryPop } from "@/lib/historyPopCapture";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";

export interface EvidenceZoneReaderPosition {
  sort: string;
  query: string;
  page: number;
  slices: { key: string; pages: Map<number, EvidenceZoneCard[]> };
}

interface ZoneHistoryEntry {
  scroll?: number;
  visible?: number;
  reader?: EvidenceZoneReaderPosition;
}

const history = new Map<string, ZoneHistoryEntry>();
subscribeSessionBoundary(() => history.clear());

/** A history entry owns its reading position, even when two visits use the same URL. */
export function useEvidenceZoneHistoryKey(part = "") {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  const { key, pathname, search } = useLocation();
  return `${generation}:${JSON.stringify([key, pathname, search, part])}`;
}

function remember(key: string, entry: ZoneHistoryEntry) {
  if (!key.startsWith(`${sessionGeneration()}:`)) return;
  const previous = history.get(key);
  history.delete(key);
  history.set(key, { ...previous, ...entry });
  if (history.size > 60) history.delete(history.keys().next().value!);
}

export function readZoneReaderPosition(key: string) {
  return history.get(key)?.reader;
}

export function rememberZoneReaderPosition(key: string, position: EvidenceZoneReaderPosition) {
  remember(key, { reader: position });
}

export function useEvidenceZoneWindow<T>(rows: readonly T[], resetKey: string) {
  const key = useEvidenceZoneHistoryKey(resetKey);
  const shown = useShowMore(rows, { first: history.get(key)?.visible ?? 24, step: 24, resetKey: key });
  return { ...shown, more: () => {
    remember(key, { visible: shown.visible.length + 24 });
    shown.more();
  } };
}

/** Placed in a zone PageShell body, so this restores its inner scroll region on Back/Forward. */
export function EvidenceZoneScrollPosition() {
  const key = useEvidenceZoneHistoryKey();
  const action = useNavigationType();
  const anchor = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const scroller = anchor.current?.closest<HTMLElement>(".overflow-y-auto");
    if (!scroller) return;
    const target = action === "POP" ? history.get(key)?.scroll : undefined;
    let restoring = target !== undefined;
    let observer: ResizeObserver | undefined;
    const save = () => {
      if (!restoring) remember(key, { scroll: scroller.scrollTop });
    };
    const release = () => { restoring = false; observer?.disconnect(); };
    const interact = () => { release(); save(); };
    const restore = () => {
      if (!restoring || target === undefined) return;
      scroller.scrollTop = target;
      if (Math.abs(scroller.scrollTop - target) < 1) release();
    };
    restore();
    save();
    if (restoring && typeof ResizeObserver !== "undefined" && scroller.firstElementChild) {
      observer = new ResizeObserver(restore);
      observer.observe(scroller.firstElementChild);
    }
    scroller.addEventListener("scroll", save, { passive: true });
    scroller.addEventListener("wheel", release, { passive: true });
    scroller.addEventListener("pointerdown", interact, { capture: true, passive: true });
    scroller.addEventListener("keydown", interact, true);
    // Back/Forward can arrive before the outgoing region's next scroll event.
    const stopSaving = subscribeBeforeHistoryPop(save);
    return () => {
      release();
      scroller.removeEventListener("scroll", save);
      scroller.removeEventListener("wheel", release);
      scroller.removeEventListener("pointerdown", interact, true);
      scroller.removeEventListener("keydown", interact, true);
      stopSaving();
    };
  }, [action, key]);
  return <span ref={anchor} hidden />;
}
