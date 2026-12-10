import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { FilePlus2 } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/Button";
import { FormDialog } from "@/components/ui/FormDialog";
import { Tooltip } from "@/components/ui/Tooltip";
import { addEvimedCollectionToLibrary, evimedSearchFailure, type EvimedCollectionCategory } from "@/lib/evimedSearchClient";
import { readerPath } from "@/lib/knowledgeNav";
import { sessionGeneration } from "@/lib/sessionLifecycle";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY } from "@/lib/apiClient";
import { toast } from "@/lib/toast";
import type { SourceRecord } from "@/lib/sourceClient";

/**
 * Component: CollectionLibraryAction; owner: H; rules: DS21, DS22.
 * Anatomy: A reader action saves the current readable record and links to the resulting knowledge document.
 * Variants: Literature, guidelines and drug labels; the server owns signed-record validation and repeat-save identity.
 * States: Idle, guarded pending, retryable failure and a saved document link.
 * Hit area: Shared buttons/links; saving never starts a paid full-text request.
 * Keyboard: Native action and focused shared recovery dialog.
 * Long content: Failure/recovery stays in an overlay; the action keeps a fixed footprint.
 * Theme: The reader's primary action; existing text and dialog roles.
 * Responsive: Fixed-width action in the reader heading; no extra workflow rail.
 * Verification: Action tests cover duplicate activation, session/unmount races, failure and saved-document navigation.
 */
export function CollectionLibraryAction({ category, detailRef, onAdded, onRefresh }: {
  category: EvimedCollectionCategory; detailRef: string; onAdded(source: SourceRecord): void; onRefresh?(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<SourceRecord | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof evimedSearchFailure> | null>(null);
  const location = useLocation();
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    const clear = () => {
      operation.current?.abort(); operation.current = null;
      setBusy(false); setSource(null); setFailure(null);
    };
    const sync = (event: StorageEvent) => { if (event.key === WEB_SESSION_SYNC_STORAGE_KEY || event.key === null) clear(); };
    window.addEventListener(WEB_SESSION_STARTED_EVENT, clear);
    window.addEventListener(WEB_SESSION_ENDED_EVENT, clear);
    window.addEventListener("storage", sync);
    return () => {
      operation.current?.abort();
      window.removeEventListener(WEB_SESSION_STARTED_EVENT, clear);
      window.removeEventListener(WEB_SESSION_ENDED_EVENT, clear);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const save = async () => {
    if (operation.current) return;
    const controller = new AbortController();
    const generation = sessionGeneration();
    operation.current = controller;
    setBusy(true); setFailure(null);
    const valid = () => !controller.signal.aborted && generation === sessionGeneration();
    try {
      const saved = await addEvimedCollectionToLibrary(category, detailRef, controller.signal);
      if (!valid()) return;
      setSource(saved.source); onAdded(saved.source);
      toast.success(saved.reused ? "这条收藏已在资料中" : saved.changed ? "已更新资料" : "已加入资料");
    } catch (error) {
      if (valid()) setFailure(evimedSearchFailure(error));
    } finally {
      if (operation.current === controller) operation.current = null;
      if (valid()) setBusy(false);
    }
  };
  const path = source ? readerPath(source.id, { scope: null, kind: null, q: "" }) : null;
  return <>
    {path ? <Link to={path} className={buttonClasses({ size: "sm", className: "w-28" })}>查看资料</Link>
      : <Tooltip content="保存当前可读内容及来源；文献可能仅有摘要。">
        <Button size="sm" className="w-28" loading={busy} onClick={() => void save()}>
          <FilePlus2 size={16} aria-hidden="true" />加入资料
        </Button>
      </Tooltip>}
    {failure && <FormDialog title="未能加入资料" onClose={() => setFailure(null)}
      footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setFailure(null)}>关闭</Button>
        {failure.action === "login" ? <Link className={buttonClasses()} to={`/login?reauth=evimed&next=${encodeURIComponent(location.pathname + location.search)}`}>重新登录</Link>
          : failure.action === "search" && onRefresh ? <Button onClick={() => { setFailure(null); onRefresh(); }}>刷新收藏</Button>
          : <Button onClick={() => void save()}>重试</Button>}</div>}>
      <p role="alert" className="text-ui text-text">{failure.message}</p>
    </FormDialog>}
  </>;
}
