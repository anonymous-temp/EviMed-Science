import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Download, Loader2, MoreHorizontal, Quote, Star, X } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { FormDialog } from "@/components/ui/FormDialog";
import { DownloadProgress } from "@/components/ui/DownloadProgress";
import { Textarea } from "@/components/ui/Input";
import { MenuSelect } from "@/components/ui/MenuSelect";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Note } from "@/components/ui/Note";
import { WEB_SESSION_ENDED_EVENT, WEB_SESSION_STARTED_EVENT, WEB_SESSION_SYNC_STORAGE_KEY, WebApiError, webErrorMessage } from "@/lib/apiClient";
import {
  downloadEvimedFullText, evimedSearchFailure, exportEvimedSearchRecords, readEvimedFullTextOffer, readEvimedFullTextStatus,
  readEvimedSearchCitations, requestEvimedFullText, setEvimedSearchCollection,
  type EvimedSearchCategory, type EvimedDownloadProgress,
} from "@/lib/evimedSearchClient";

export interface EvimedSearchActionItem { id: string; title: string; actionRef?: string | null; collected?: boolean | null }
type ExportFormat = 1 | 2 | 3;
type CitationFormat = 0 | 1 | 2 | 3 | 4 | 5 | 6;
type FullTextStatus = Awaited<ReturnType<typeof readEvimedFullTextStatus>>;
type FullTextOffer = Awaited<ReturnType<typeof readEvimedFullTextOffer>>;
type FileTransfer = { phase: EvimedDownloadProgress["phase"] | "preparing" | "ready" | "cancelled"; receivedBytes: number; totalBytes?: number; filename: string };
const TRANSFER_STATUS = {
  preparing: "正在生成题录", connecting: "正在连接文件源", receiving: "正在下载文件", verifying: "正在检查文件",
  confirming: "正在确认下载", ready: "已交给浏览器保存", cancelled: "已取消下载。",
};
const SearchActionRefresh = createContext<{ refresh?: () => void; refreshLabel: string }>({ refreshLabel: "重新检索" });
const EXPORT_FORMATS: { value: ExportFormat; label: string }[] = [{ value: 1, label: "Excel" }, { value: 2, label: "PDF" }, { value: 3, label: "XML" }];
const CITATION_FORMATS: { value: CitationFormat; label: string }[] = [
  { value: 0, label: "GB/T 7714" }, { value: 1, label: "查新格式" }, { value: 2, label: "Refworks" }, { value: 3, label: "EndNote" },
  { value: 4, label: "NoteFirst" }, { value: 5, label: "Bibtex" }, { value: 6, label: "NoteExpress" },
];

function useActionSessionValid(identity: string): boolean {
  const [invalidIdentity, setInvalidIdentity] = useState<string | null>(null);
  useEffect(() => {
    const invalidate = () => setInvalidIdentity(identity);
    const sync = (event: StorageEvent) => { if (event.key === WEB_SESSION_SYNC_STORAGE_KEY || event.key === null) invalidate(); };
    window.addEventListener(WEB_SESSION_STARTED_EVENT, invalidate);
    window.addEventListener(WEB_SESSION_ENDED_EVENT, invalidate);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(WEB_SESSION_STARTED_EVENT, invalidate);
      window.removeEventListener(WEB_SESSION_ENDED_EVENT, invalidate);
      window.removeEventListener("storage", sync);
    };
  }, [identity]);
  return invalidIdentity !== identity;
}

function actionMessage(error: unknown, fallback: string): string {
  if (error instanceof WebApiError && error.code?.startsWith("evimed_search_")) return evimedSearchFailure(error).message;
  return webErrorMessage(error, { fallback });
}

function isCancelled(error: unknown): boolean { return error instanceof DOMException && error.name === "AbortError"; }

/** Save only a response already admitted by its action endpoint; no account credential enters the file URL. */
function saveFile(blob: Blob, filename: string) {
  if (!blob.size) throw new Error("Empty download");
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_").replace(/[.\s]+$/g, "").slice(0, 220) || "download";
  anchor.hidden = true;
  document.body.appendChild(anchor);
  try { anchor.click(); } finally { anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}

function ActionFailure({ error, fallback, onRetry }: { error: unknown; fallback: string; onRetry?: () => void }) {
  const { refresh, refreshLabel } = useContext(SearchActionRefresh);
  const login = error instanceof WebApiError && (error.status === 401 || ["evimed_search_login_required", "evimed_search_credential_expired"].includes(error.code ?? ""));
  const expired = error instanceof WebApiError && error.code === "evimed_search_reference_invalid";
  const balance = error instanceof WebApiError && error.code === "evimed_search_balance_insufficient";
  const profile = error instanceof WebApiError && error.code === "evimed_search_profile_required";
  const next = encodeURIComponent(`${window.location.pathname}${window.location.search}`);
  const search = new URL(window.location.href); search.searchParams.delete("detail");
  return <div role="alert" className="space-y-2 text-ui text-error">
    <div>{actionMessage(error, fallback)}</div>
    {login ? <a href={`/login?reauth=evimed&next=${next}`} className={buttonClasses({ variant: "secondary", size: "sm" })}>重新登录</a>
      : balance ? <a href="/app/membership?tab=beans" className={buttonClasses({ variant: "secondary", size: "sm" })}>查看会员与灵豆</a>
      : profile ? <a href="/app/membership?profile=edit" className={buttonClasses({ variant: "secondary", size: "sm" })}>完善个人资料</a>
      : expired ? refresh ? <Button variant="secondary" size="sm" actionKind="start" onClick={refresh}>{refreshLabel}</Button>
        : <a href={`${search.pathname}${search.search}`} className={buttonClasses({ variant: "secondary", size: "sm" })}>{refreshLabel}</a>
      : onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>重试</Button>}
  </div>;
}

function ExportMenu({ category, actionRefs, label = "题录导出", compact = true, onDownload, triggerClassName, triggerLabel = label }: {
  category: EvimedSearchCategory; actionRefs: string[]; label?: string; compact?: boolean; onDownload?(trigger: HTMLButtonElement | null): void; triggerClassName?: string; triggerLabel?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [transfer, setTransfer] = useState<FileTransfer | null>(null);
  const lastFormat = useRef<ExportFormat>(1);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  const run = async (format: ExportFormat) => {
    if (active.current || !actionRefs.length || actionRefs.length > 20) return;
    const controller = new AbortController(); active.current = controller;
    lastFormat.current = format;
    setPending(true); setError(null);
    setTransfer({ phase: "preparing", filename: `题录.${format === 1 ? "xlsx" : format === 2 ? "pdf" : "xml"}`, receivedBytes: 0 });
    try {
      const answer = await exportEvimedSearchRecords(category, actionRefs, format, controller.signal);
      if (controller.signal.aborted) return;
      const bytes = Uint8Array.from(atob(answer.base64), (value) => value.charCodeAt(0));
      const blob = new Blob([bytes], { type: answer.contentType });
      saveFile(blob, answer.filename);
      setTransfer({ phase: "ready", filename: answer.filename, receivedBytes: blob.size, totalBytes: blob.size });
    } catch (caught) { if (!controller.signal.aborted && !isCancelled(caught)) setError(caught); }
    finally { if (active.current === controller) { active.current = null; if (!controller.signal.aborted) setPending(false); } }
  };
  const cancelDownload = () => {
    if (!active.current) return;
    active.current.abort(); active.current = null;
    setPending(false);
    setTransfer(current => current ? { ...current, phase: "cancelled" } : null);
  };
  const closeFeedback = () => { if (!active.current) { setTransfer(null); setError(null); } };
  const formats: MenuEntry[] = EXPORT_FORMATS.map(format => ({ label: format.label, disabled: pending,
    onSelect: () => { void run(format.value); } }));
  const items: MenuEntry[] = onDownload
    ? [{ label: "原文下载", icon: Download, onSelect: () => onDownload(trigger.current) }, ...(category === "literature" ? ["separator" as const, { heading: "题录导出" }, ...formats] : [])]
    : formats;
  return <div className="min-w-0 max-w-full">
    <Menu label={onDownload ? "更多操作" : label} items={items}>
      {onDownload ? <IconButton ref={trigger} icon={pending ? Loader2 : MoreHorizontal} label={pending ? "正在导出题录" : "更多操作"} size="sm"
        aria-busy={pending || undefined} className={pending ? "[&_svg]:animate-spin motion-reduce:[&_svg]:animate-none" : undefined} />
        : <Button ref={trigger} variant={compact ? "text" : "secondary"} size="sm" className={triggerClassName} aria-label={label} loading={pending} disabled={!actionRefs.length || actionRefs.length > 20}>
        <Download size={16} aria-hidden="true" />{triggerLabel}<ChevronDown size={16} aria-hidden="true" />
      </Button>}
    </Menu>
    {(transfer || error !== null) && createPortal(<FormDialog title={error !== null ? "题录导出失败" : "题录下载"} onClose={closeFeedback} busy={pending} returnFocusRef={trigger}
      footer={<div className="flex justify-end gap-2">
        {transfer?.phase === "cancelled" && <Button variant="secondary" onClick={() => { void run(lastFormat.current); }}>重新下载</Button>}
        <Button variant={pending ? "secondary" : "primary"} className="w-28" onClick={pending ? cancelDownload : closeFeedback}>
          {pending ? "取消下载" : error !== null ? "关闭" : "完成"}
        </Button>
      </div>}>
      <div className="min-h-40">
        {error !== null ? <ActionFailure error={error} fallback="题录导出失败，请重试。" onRetry={() => { void run(lastFormat.current); }} />
          : transfer?.phase === "cancelled" ? <div role="status" className="text-ui text-text-2">已取消下载。</div>
            : transfer && <DownloadProgress filename={transfer.filename} status={TRANSFER_STATUS[transfer.phase]}
              receivedBytes={transfer.phase === "preparing" ? undefined : transfer.receivedBytes} totalBytes={transfer.totalBytes} complete={transfer.phase === "ready"} />}
      </div>
    </FormDialog>, document.body)}
  </div>;
}

/**
 * Component: CitationDialog; owner: H; rules: DS09, DS21, DESIGN.md component adoption.
 * Anatomy: Format selector, labelled persistent citation field, local recovery and copy actions.
 * Variants: Seven existing citation formats; plain-text clipboard delivery.
 * States: Pending clears old content; the same readonly field remains through success, empty and failure.
 * Hit area: Shared menu/button controls; the disabled pending field cannot be copied as a quote.
 * Keyboard: FormDialog owns focus; native textarea selection and existing menu navigation remain available.
 * Long content: Six readonly rows scroll; error and recovery messages wrap without clipping.
 * Theme: Shared control/type tokens; decorative skeleton rows occupy the actual textarea content box.
 * Responsive: The shared textarea supplies mobile type and natural row height, without an extra height reservation.
 * Verification: Action tests cover DOM identity, stale reads and clipboard guards; browser geometry remains separate.
 */
function CitationDialog({ category, item, onClose }: { category: EvimedSearchCategory; item: EvimedSearchActionItem; onClose(): void }) {
  const contentId = useId();
  const copyErrorId = `${contentId}-copy-error`;
  const copyEpoch = useRef(0);
  const [format, setFormat] = useState<CitationFormat>(0);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [quotes, setQuotes] = useState<{ label: string; text: string }[]>([]);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const resetRead = useCallback(() => {
    copyEpoch.current += 1;
    setPending(true); setError(null); setQuotes([]); setCopied(false); setCopyError("");
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    resetRead();
    void readEvimedSearchCitations(category, [item.actionRef!], format, controller.signal).then((answer) => {
      if (!controller.signal.aborted) setQuotes(answer.quotes);
    }).catch((caught: unknown) => { if (!controller.signal.aborted) setError(caught); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => { controller.abort(); copyEpoch.current += 1; };
  }, [category, item.actionRef, format, revision, resetRead]);
  const content = quotes.map((quote) => quote.text).filter(Boolean).join("\n\n");
  const changeFormat = (next: CitationFormat) => {
    if (next === format) return;
    resetRead(); setFormat(next);
  };
  const retry = () => { resetRead(); setRevision(value => value + 1); };
  const copy = async () => {
    if (pending || error !== null || !content) return;
    const epoch = copyEpoch.current;
    try {
      await navigator.clipboard.writeText(content);
      if (epoch === copyEpoch.current) { setCopied(true); setCopyError(""); }
    } catch {
      if (epoch === copyEpoch.current) setCopyError("复制失败，请选中下方引用内容后手动复制。");
    }
  };
  return <FormDialog title="引用文献" onClose={onClose}>
    <div className="space-y-4">
      <div className="text-ui font-semibold text-text">{item.title}</div>
      <MenuSelect<CitationFormat> label="引用格式" value={format} options={CITATION_FORMATS} onChange={changeFormat} initialFocus />
      <div>
        <label htmlFor={contentId} className="mb-2 block text-ui text-text">引用内容</label>
        <div className="relative">
          <Textarea id={contentId} readOnly rows={6} value={pending ? "" : content} disabled={pending || error !== null || !content}
            aria-busy={pending || undefined} aria-describedby={copyError ? copyErrorId : undefined} className="block resize-none text-ui" />
          {pending && <>
            <div aria-hidden="true" className="pointer-events-none absolute inset-px grid animate-pulse grid-rows-6 overflow-hidden rounded px-3 py-2">
              {["w-11/12", "w-full", "w-3/4", "w-5/6", "w-4/5", "w-1/2"].map((width, index) => <div key={index} className="flex items-center">
                <span className={`h-3 rounded bg-surface-3 ${width}`} />
              </div>)}
            </div>
            <span role="status" className="sr-only">正在读取引用格式</span>
          </>}
        </div>
        {!pending && error !== null && <div className="mt-2"><ActionFailure error={error} fallback="引用读取失败，请重试。" onRetry={retry} /></div>}
        {!pending && error === null && !content && <div className="mt-2"><Note action={<Button variant="text" size="sm" onClick={retry}>重新读取</Button>}>暂无可用的引用格式。</Note></div>}
        {copyError && <p id={copyErrorId} role="alert" className="mt-2 text-ui text-error">{copyError}</p>}
      </div>
      <div className="flex justify-end gap-2"><Button variant="text" onClick={onClose}>关闭</Button>
        <Button className="w-28" disabled={pending || error !== null || !content} onClick={() => { void copy(); }}>{copied ? "已复制" : "复制引用"}</Button></div>
    </div>
  </FormDialog>;
}

function OfferDetails({ offer }: { offer: FullTextOffer }) {
  const message = offer.kind === "owned" ? "已获取该原文，再次下载不消耗次数或灵豆。"
    : offer.kind === "unlimited" ? "当前权益不限下载次数。"
      : offer.kind === "beans" ? `免费次数已用完，本次下载消耗 ${offer.amount} 灵豆。`
        : `本次下载消耗 1 次${offer.daily > 0 ? "每日免费" : "奖励"}次数。`;
  return <div className="space-y-2 rounded bg-surface-2 p-3 text-ui text-text">
    {!offer.unlimited && offer.kind !== "owned" && <dl className="flex flex-wrap gap-x-4 gap-y-1 text-text-2">
      <div className="flex gap-2"><dt>今日免费</dt><dd className="tabular-nums">{offer.daily} 次</dd></div>
      {offer.permanent > 0 && <div className="flex gap-2"><dt>奖励次数</dt><dd className="tabular-nums">{offer.permanent} 次</dd></div>}
    </dl>}
    <div className={offer.amount > 0 ? "font-semibold" : undefined}>{message}</div>
  </div>;
}

function FullTextDialog({ category, item, onClose, returnFocusRef }: {
  category: EvimedSearchCategory; item: EvimedSearchActionItem; onClose(): void; returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const [status, setStatus] = useState<FullTextStatus | null>(null);
  const [offer, setOffer] = useState<FullTextOffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [transfer, setTransfer] = useState<FileTransfer | null>(null);
  const transferPhase = useRef<FileTransfer["phase"] | null>(null);
  const readController = useRef<AbortController | null>(null);
  const writeController = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const read = useCallback(async (quiet = false) => {
    readController.current?.abort();
    const controller = new AbortController(); readController.current = controller;
    if (!quiet) { setLoading(true); setError(null); setNotice(""); setTransfer(null); transferPhase.current = null; }
    try {
      const next = await readEvimedFullTextStatus(category, item.actionRef!, controller.signal);
      if (controller.signal.aborted) return;
      setStatus(next);
      if (next.canDownload) {
        const currentOffer = await readEvimedFullTextOffer(category, item.actionRef!, controller.signal);
        if (!controller.signal.aborted) setOffer(currentOffer);
      } else setOffer(null);
      if (!controller.signal.aborted) setError(null);
    } catch (caught) { if (!controller.signal.aborted) setError(caught); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [category, item.actionRef]);
  useEffect(() => {
    alive.current = true;
    void read();
    return () => { alive.current = false; readController.current?.abort(); writeController.current?.abort(); };
  }, [read]);
  useEffect(() => {
    if (status?.status !== 1 || status.canDownload) return undefined;
    let attempts = 0;
    let cancelled = false;
    let timer: number;
    const poll = async () => {
      if (!writeController.current) { attempts += 1; await read(true); }
      if (cancelled) return;
      if (attempts >= 6) { setNotice("原文仍在获取中，可以稍后刷新状态。"); return; }
      timer = window.setTimeout(() => { void poll(); }, 10_000);
    };
    timer = window.setTimeout(() => { void poll(); }, 10_000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [status?.status, status?.canDownload, read]);
  const request = async () => {
    if (writeController.current) return;
    const controller = new AbortController(); writeController.current = controller;
    setWorking(true); setError(null);
    try {
      const next = await requestEvimedFullText(category, item.actionRef!, controller.signal);
      if (!controller.signal.aborted) { setStatus(next); await read(); }
    } catch (caught) { if (!controller.signal.aborted) setError(caught); }
    finally { if (alive.current && writeController.current === controller) { writeController.current = null; setWorking(false); } }
  };
  const download = async () => {
    if (!offer || writeController.current) return;
    const controller = new AbortController(); writeController.current = controller;
    setWorking(true); setError(null); setNotice("");
    transferPhase.current = "connecting";
    setTransfer({ phase: "connecting", filename: offer.filename, receivedBytes: 0 });
    try {
      const file = await downloadEvimedFullText(category, offer, controller.signal, progress => {
        if (controller.signal.aborted || !alive.current) return;
        transferPhase.current = progress.phase;
        setTransfer({ ...progress, filename: offer.filename });
      });
      if (!controller.signal.aborted) {
        saveFile(file.blob, file.filename);
        transferPhase.current = "ready";
        setTransfer({ phase: "ready", filename: file.filename, receivedBytes: file.blob.size, totalBytes: file.blob.size });
      }
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(caught);
        // A failed authorization never replays a charge. A new offer needs another deliberate confirmation.
        setOffer(null);
        setTransfer(null); transferPhase.current = null;
      }
    } finally { if (alive.current && writeController.current === controller) { writeController.current = null; setWorking(false); } }
  };
  const cancelDownload = () => {
    // The callback updates this ref synchronously before the entitlement request
    // begins, so a stale render can never cancel an outcome already being confirmed.
    if (!["connecting", "receiving", "verifying"].includes(transferPhase.current ?? "")) return;
    writeController.current?.abort(); writeController.current = null;
    transferPhase.current = "cancelled";
    setWorking(false);
    setTransfer(current => current ? { ...current, phase: "cancelled" } : null);
  };
  const transferring = working && transfer !== null;
  const received = transfer?.phase === "ready";
  return <FormDialog title="原文下载" onClose={onClose} busy={working} returnFocusRef={returnFocusRef}
    footer={<div className="grid min-h-control grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-2">
      <div className="min-h-control min-w-0">
        {!received && <Button variant="text" className="w-full max-w-28 px-2" disabled={working && (!transferring || transfer?.phase === "confirming")}
          onClick={transferring ? cancelDownload : onClose}>{transferring ? "取消下载" : "取消"}</Button>}
      </div>
      <div className="flex min-h-control min-w-0 justify-end">
        {received ? <Button className="w-full max-w-40 px-2" onClick={onClose}>完成</Button>
          : <>
            {!loading && status?.status === 1 && !offer && <Button variant="secondary" className="w-full max-w-40 px-2" disabled={working} onClick={() => { void read(); }}>刷新状态</Button>}
            {offer && <Button className="w-full max-w-40 px-2" actionKind="external" loading={working} disabled={loading || error !== null} onClick={() => { void download(); }}>
              {offer.amount > 0 ? `确认下载 · ${offer.amount} 灵豆` : "确认下载"}
            </Button>}
          </>}
      </div>
    </div>}>
    <div className="space-y-4">
      <div className="line-clamp-2 text-ui font-semibold text-text">{item.title}</div>
      <div className="min-h-40">
      {transfer?.phase === "cancelled" ? <div role="status" className="text-ui text-text-2">已取消下载。</div>
        : transfer ? <DownloadProgress filename={transfer.filename} status={TRANSFER_STATUS[transfer.phase]} receivedBytes={transfer.phase === "connecting" ? undefined : transfer.receivedBytes}
          totalBytes={transfer.totalBytes} complete={received} />
          : loading ? <div role="status" className="py-4 text-ui text-text-2">正在检查原文与下载权益</div>
        : error !== null ? <ActionFailure error={error} fallback="暂时无法获取原文，请重试。" onRetry={() => { void read(); }} />
          : offer ? <OfferDetails offer={offer} />
            : status?.status === 1 ? <div role="status" className="text-ui text-text-2">原文正在获取中。</div>
              : status?.canRequest ? <Note action={<Button variant="secondary" actionKind="start" onClick={() => { void request(); }}>获取原文</Button>}>可申请获取这篇原文。</Note>
                : <Note action={<Button variant="text" size="sm" onClick={() => { void read(); }}>刷新状态</Button>}>暂时没有可下载的原文。</Note>}
      </div>
      <div role="status" className="min-h-5 text-caption text-text-2">
        {received ? "请在浏览器下载记录中查看保存位置。" : transfer?.phase === "confirming" ? "文件已接收，正在完成下载确认。" : notice}
      </div>
    </div>
  </FormDialog>;
}

function ItemActions({ category, item, compact = true, quiet = false, onCollectedChange, onCollectionPendingChange }: {
  category: EvimedSearchCategory; item: EvimedSearchActionItem; compact?: boolean; quiet?: boolean; onCollectedChange?(collected: boolean): void; onCollectionPendingChange?(pending: boolean): void;
}) {
  const [collected, setCollected] = useState(Boolean(item.collected));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [dialog, setDialog] = useState<"citation" | "download" | null>(null);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => { setCollected(Boolean(item.collected)); }, [item.collected]);
  useEffect(() => () => { active.current?.abort(); }, []);
  const notifyPending = (pending: boolean) => {
    try { onCollectionPendingChange?.(pending); }
    catch { /* A host observer cannot prevent a write or keep its duplicate guard locked. */ }
  };
  const collect = async () => {
    if (active.current) return;
    const controller = new AbortController(); active.current = controller;
    setWorking(true); setError(null);
    try {
      notifyPending(true);
      const answer = await setEvimedSearchCollection(category, item.actionRef!, !collected, controller.signal);
      if (!controller.signal.aborted) { setCollected(answer.collected); onCollectedChange?.(answer.collected); }
    } catch (caught) { if (!controller.signal.aborted) setError(caught); }
    finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setWorking(false);
      notifyPending(false);
    }
  };
  return <div className="max-w-full space-y-2">
    <div role="group" aria-label={`${item.title}的操作`} className="flex flex-wrap items-center gap-1">
      {compact ? <>
        <IconButton icon={working ? Loader2 : Star} label={collected ? "已收藏" : "收藏"} size="sm"
          aria-pressed={collected} aria-busy={working || undefined} aria-disabled={working || undefined}
          className={working ? "[&_svg]:animate-spin motion-reduce:[&_svg]:animate-none" : collected ? "text-accent hover:text-accent [&_svg]:fill-current" : undefined}
          onClick={() => { void collect(); }} />
        {category === "literature" && <IconButton icon={Quote} label="引用" size="sm" onClick={() => setDialog("citation")} />}
        <ExportMenu category={category} actionRefs={[item.actionRef!]} onDownload={trigger => { dialogTrigger.current = trigger; setDialog("download"); }} />
      </> : <>
      <Button variant={quiet ? "text" : "secondary"} size="sm" aria-pressed={collected} loading={working}
        className={collected ? "text-accent hover:text-accent" : undefined} onClick={() => { void collect(); }}>
        <Star size={16} aria-hidden="true" className={collected ? "fill-current" : undefined} />{collected ? "已收藏" : "收藏"}
      </Button>
      {category === "literature" && <>
        <Button variant={quiet ? "text" : "secondary"} size="sm" onClick={() => setDialog("citation")}><Quote size={16} aria-hidden="true" />引用</Button>
        <ExportMenu category={category} actionRefs={[item.actionRef!]} compact={quiet} />
      </>}
      <Button variant={quiet ? "text" : "secondary"} size="sm" onClick={event => { dialogTrigger.current = event.currentTarget; setDialog("download"); }}><Download size={16} aria-hidden="true" />原文下载</Button>
      </>}
    </div>
    {error !== null && createPortal(<FormDialog title="收藏失败" onClose={() => setError(null)}>
      <ActionFailure error={error} fallback="收藏操作失败，请重试。" onRetry={() => { void collect(); }} />
    </FormDialog>, document.body)}
    {dialog === "citation" && createPortal(<CitationDialog category={category} item={item} onClose={() => setDialog(null)} />, document.body)}
    {dialog === "download" && createPortal(<FullTextDialog category={category} item={item} onClose={() => setDialog(null)} returnFocusRef={dialogTrigger} />, document.body)}
  </div>;
}

/**
 * Component: EvimedSearchActions; owner: H; rules: DS21, DESIGN.md component adoption.
 * Anatomy: Collection and citation controls, export formats and the full-text dialog.
 * Variants: Compact icon strip; labelled reader controls, optionally quiet beside a primary library action.
 * States: Pending mutations guard repeat intent and notify the host through settlement, including cancellation; errors retain recovery; session changes abort work.
 * Hit area: Shared small IconButton targets with tooltips; reader uses labelled small Buttons.
 * Keyboard: Named controls, menu traversal and dialog focus return use shared primitives.
 * Long content: Download progress, errors and recovery open in dialogs without resizing rows or tools.
 * Theme: Semantic neutral controls with a filled gold star and soft gold ground for a saved item.
 * Responsive: Compact controls share the provenance line; menus use viewport collision placement.
 * Verification: Action and route regressions; Chrome verifies menu placement and row navigation.
 */
export function EvimedSearchActions(props: {
  category: EvimedSearchCategory; item: EvimedSearchActionItem; compact?: boolean; quiet?: boolean; onCollectedChange?(collected: boolean): void;
  onCollectionPendingChange?(pending: boolean): void; onRefresh?(): void; refreshLabel?: string;
}) {
  const sessionValid = useActionSessionValid(`${props.category}:${props.item.actionRef}`);
  if (!sessionValid || props.category === "trials" || !props.item.actionRef) return null;
  return <SearchActionRefresh.Provider value={{ refresh: props.onRefresh, refreshLabel: props.refreshLabel ?? "重新检索" }}><ItemActions key={`${props.category}:${props.item.actionRef}`} {...props} /></SearchActionRefresh.Provider>;
}

/**
 * Component: EvimedSearchBatchActions; owner: H; rules: DS21, stable conditional layout.
 * Anatomy: Fixed-width export control with a compact clear action.
 * Variants: Literature only; normal summary or compact knowledge-column control; the host reserves the inactive footprint.
 * States: Selection count updates in place; exports guard duplicates and retain preparation, browser handoff and recovery in dialogs.
 * Hit area: Shared small Button and IconButton targets.
 * Keyboard: Menu traversal and native buttons; the host restores focus after clearing.
 * Long content: One- and two-digit counts share the same trigger width.
 * Theme: Existing neutral actions and semantic type tokens.
 * Responsive: Non-wrapping controls fit the workspace summary slot.
 * Verification: Action and route tests; browser geometry across selection states.
 */
export function EvimedSearchBatchActions({ category, items, onClear, onRefresh, refreshLabel, compact = false }: {
  category: EvimedSearchCategory; items: readonly EvimedSearchActionItem[]; onClear?(): void; onRefresh?(): void; refreshLabel?: string; compact?: boolean;
}) {
  const actionRefs = [...new Set(items.map((item) => item.actionRef).filter((value): value is string => Boolean(value)))];
  const sessionValid = useActionSessionValid(`${category}:${JSON.stringify(actionRefs)}`);
  if (!sessionValid || category !== "literature" || !actionRefs.length) return null;
  return <SearchActionRefresh.Provider value={{ refresh: onRefresh, refreshLabel: refreshLabel ?? "重新检索" }}><div role="group" aria-label="已选文献操作" className="flex items-center gap-2">
    <ExportMenu key={JSON.stringify(actionRefs)} category={category} actionRefs={actionRefs} label={`导出已选 ${actionRefs.length} 篇`}
      triggerLabel={compact ? `导出 ${actionRefs.length} 篇` : undefined} compact={compact} triggerClassName={compact ? "w-32 tabular-nums" : "w-40 tabular-nums"} />
    {onClear && <IconButton icon={X} label="清空选择" size="sm" onClick={onClear} />}
  </div></SearchActionRefresh.Provider>;
}
