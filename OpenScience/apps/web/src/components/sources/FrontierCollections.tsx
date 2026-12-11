import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { Newspaper, Star } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { Button, buttonClasses } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { ShowMore } from "@/components/ui/ShowMore";
import { frontierErrorMessage, listFrontierItems, type FrontierItem } from "@/lib/frontierClient";
import { toggleFrontierStar } from "@/lib/frontierStar";
import { formatDate } from "@/lib/format";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY } from "@/lib/sessionLifecycle";

/** The account's Frontier stars, read from their original store rather than copied to medical search. */
export function FrontierCollections({ enabled, refreshKey = 0 }: { enabled: boolean; refreshKey?: number }) {
  const location = useLocation();
  const [items, setItems] = useState<FrontierItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; operation: "read" | "more" } | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const removed = useRef(new Set<string>());

  useEffect(() => {
    const clear = () => {
      generation.current++;
      removed.current.clear();
      setItems(null); setCursor(null); setError(null); setBusyId(null); setLoadingMore(false);
      setRevision(value => value + 1);
    };
    const sync = (event: StorageEvent) => { if (event.key === WEB_SESSION_SYNC_STORAGE_KEY || event.key === null) clear(); };
    window.addEventListener(WEB_SESSION_STARTED_EVENT, clear);
    window.addEventListener(WEB_SESSION_ENDED_EVENT, clear);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(WEB_SESSION_STARTED_EVENT, clear);
      window.removeEventListener(WEB_SESSION_ENDED_EVENT, clear);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    const fence = generation;
    const current = ++fence.current;
    removed.current.clear();
    setItems(null); setCursor(null); setError(null); setBusyId(null); setLoadingMore(false);
    if (enabled) void listFrontierItems({ view: "all", starred: true }).then(page => {
      if (generation.current !== current) return;
      setItems(page.items); setCursor(page.nextCursor);
    }).catch(caught => {
      if (generation.current === current) setError({ message: frontierErrorMessage(caught), operation: "read" });
    });
    return () => { fence.current++; };
  }, [enabled, refreshKey, revision]);

  const more = async () => {
    if (!cursor || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true); setError(null);
    try {
      const page = await listFrontierItems({ view: "all", starred: true, cursor });
      if (generation.current !== current) return;
      setItems(previous => {
        const existing = page.restarted ? [] : previous ?? [];
        const seen = new Set(existing.map(item => item.id));
        return [...existing, ...page.items.filter(item => !seen.has(item.id) && !removed.current.has(item.id))];
      });
      setCursor(page.nextCursor);
    } catch (caught) {
      if (generation.current === current) setError({ message: frontierErrorMessage(caught), operation: "more" });
    } finally { if (generation.current === current) setLoadingMore(false); }
  };

  // Unstarring takes the item off this list at once and puts it back where it was on a refusal (`toggleFrontierStar`).
  const unstar = async (id: string) => {
    if (busyId) return;
    const current = generation.current;
    const target = items?.find(item => item.id === id);
    if (!target) return;
    const position = items?.indexOf(target) ?? 0;
    setBusyId(id); setError(null);
    await toggleFrontierStar({ id, state: { ...target.state, starred: true } }, (state) => {
      if (generation.current !== current || typeof state.starred !== "boolean") return;
      if (!state.starred) { removed.current.add(id); setItems(previous => previous?.filter(item => item.id !== id) ?? null); }
      else { removed.current.delete(id); setItems(previous => previous && !previous.some(item => item.id === id) ? [...previous.slice(0, position), target, ...previous.slice(position)] : previous); }
    });
    if (generation.current === current) setBusyId(null);
  };

  if (!enabled) return null;
  const retry = () => {
    if (error?.operation === "more") void more();
    else setRevision(value => value + 1);
  };
  return <div>
    {error && <LoadError className="mb-3" message={error.message} onRetry={retry} />}
    {items === null && !error && <p role="status" className="px-3 py-5 text-ui text-text-2">正在读取前沿收藏</p>}
    {items?.length === 0 && (cursor
      ? <Note className="px-3 py-5" action={<Button size="sm" variant="secondary" disabled={loadingMore} onClick={() => void more()}>显示更多</Button>}>已加载的动态没有收藏。</Note>
      : <EmptyState icon={Newspaper} title="还没有收藏前沿动态" action={<Link to="/app/frontier" className={buttonClasses({ variant: "secondary" })}>浏览前沿动态</Link>} />)}
    {items && items.length > 0 && <List label="前沿收藏列表" divided>{items.map(item => <ListRow key={item.id}
      to={`/app/frontier/items/${encodeURIComponent(item.id)}`}
      state={{ evidenceFrom: { to: `${location.pathname}${location.search}`, label: "知识库收藏" } }}
      title={item.title}
      meta={<span className="line-clamp-2">{[item.genreLabel, item.source.name, formatDate(item.publishedAt ?? item.timelineAt, "prose")].filter(Boolean).join(" · ")}{item.summary && ` · ${item.summary}`}</span>}
      actions={<IconButton icon={Star} size="sm" label={`取消收藏：${item.title}`} className="text-favorite [&_svg]:fill-current" disabled={busyId !== null} onClick={() => void unstar(item.id)} />}
    />)}</List>}
    {cursor && <ShowMore remaining={null} unit="条" loading={loadingMore} onMore={() => void more()} />}
  </div>;
}
