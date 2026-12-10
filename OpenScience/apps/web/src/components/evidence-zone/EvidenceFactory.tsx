import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import { ClipboardCheck } from "lucide-react";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Toolbar, type ToolbarProps } from "@/components/ui/Toolbar";
import { List } from "@/components/ui/ListRow";
import { Tag } from "@/components/ui/Tag";
import { Note } from "@/components/ui/Note";
import { ShowMore } from "@/components/ui/ShowMore";
import { FormDialog } from "@/components/ui/FormDialog";
import { Checkbox } from "@/components/ui/Checkbox";
import { Textarea } from "@/components/ui/Input";
import { EmptyState } from "@/components/cards/EmptyState";
import { EvidenceZoneCardReader } from "./EvidenceZoneCardReader";
import { EvidenceZoneError, EvidenceZoneSkeleton } from "./EvidenceZoneStates";
import { useEvidenceZoneData } from "./useEvidenceZoneData";
import { evidenceZoneRequest } from "@/lib/evimedEvidenceZoneClient";
import { approveFactoryReview, canProcessFactoryReview, canRegenerateFactoryReview, fetchFactoryReviews, regenerateFactoryReview, type EvidenceFactoryReview } from "@/lib/evimedEvidenceFactoryClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { evimedSearchFailure } from "@/lib/evimedSearchClient";
import { webErrorMessage } from "@/lib/apiClient";
import { formatDateTime } from "@/lib/format";
import { toast } from "@/lib/toast";

const FACTORY_MODES = ["scope", "factoryTopic", "factoryReview"] as const;
const REASONS = ["主题不够聚焦", "标题不清晰", "内容重复", "摘要不完整", "证据不足", "其他"];
export interface EvidenceFactorySlots { toolbar: ToolbarProps; children: ReactNode }
export interface EvidenceFactoryProps {
  topicId?: string;
  reviewId?: string;
  onReviewChange?(infoId: string | null): void;
  render?: (slots: EvidenceFactorySlots) => ReactNode;
}
function compose(slots: EvidenceFactorySlots, render?: EvidenceFactoryProps["render"]) {
  return render ? render(slots) : <><Toolbar {...slots.toolbar} />{slots.children}</>;
}

/**
 * Anatomy: permission-gated review queue, complete evidence reader and confirmed review actions.
 * Variants: whole queue or one external topic; caller-composed shell or embeddable body.
 * States: review-row loading, confirmed empty, retained refresh failure, mutation feedback and regeneration.
 * Hit area: shared title Buttons, toolbar controls and persistent review actions.
 * Keyboard: native forms, reader focus trap, guarded confirmation and draft-safe regeneration.
 * Long content: incremental rows and the existing bounded reader with a contents menu.
 * Theme: existing paper, text, status and action roles.
 * Responsive: a single readable list; no nested page shell or fixed-width workbench.
 * Verification: EvidenceFactory.test.tsx covers permissions, request identities, drafts and async boundaries.
 */
export function EvidenceFactory(props: EvidenceFactoryProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <FactoryAccess key={`${generation}:${props.topicId ?? "all"}`} {...props} />;
}
function FactoryAccess(props: EvidenceFactoryProps) {
  const permission = useEvidenceZoneData("factory-permission", signal => evidenceZoneRequest("create-permission", {}, signal));
  if (permission.error) return compose({ toolbar: {}, children: <EvidenceZoneError error={permission.error} retry={permission.reload} /> }, props.render);
  if (permission.loading && permission.data === undefined) return compose({ toolbar: {}, children: <EvidenceZoneSkeleton variant="review" /> }, props.render);
  if (permission.data !== 1 && permission.data !== "1") return compose({ toolbar: {}, children: <EmptyState icon={ClipboardCheck} title="当前账号暂无审核权限" reason="证据工厂仅向有审核权限的账号开放。" /> }, props.render);
  return <FactoryContent {...props} />;
}

interface QueueState { key: string; rows: EvidenceFactoryReview[]; page: number; total: number | null; hasMore: boolean; loading: boolean; loaded: boolean; error?: unknown; failedReset?: boolean }
function useFactoryQueue(topicId: string | undefined, topicName: string) {
  const key = JSON.stringify([topicId, topicName]), controller = useRef<AbortController | null>(null), version = useRef(0);
  const [state, setState] = useState<QueueState>({ key, rows: [], page: 0, total: null, hasMore: false, loading: true, loaded: false });
  const current = useRef(state); current.current = state;
  const load = useCallback(async (reset = true) => {
    if (!reset && controller.current && !controller.current.signal.aborted && current.current.loading) return;
    controller.current?.abort();
    const nextController = new AbortController(); controller.current = nextController;
    const revision = ++version.current, generation = sessionGeneration();
    const previous = current.current.key === key ? current.current : { key, rows: [], page: 0, total: null, hasMore: false, loading: false, loaded: false };
    const page = reset ? 1 : previous.page + 1;
    setState({ ...previous, loading: true, error: undefined });
    try {
      const result = await fetchFactoryReviews({ topicId, topicName, page }, nextController.signal);
      if (nextController.signal.aborted || revision !== version.current || generation !== sessionGeneration()) return;
      const rows = [...new Map([...(reset ? [] : previous.rows), ...result.items].map(row => [row.infoId, row])).values()];
      setState({ key, rows, page, total: result.total, hasMore: result.hasMore && (reset || rows.length > previous.rows.length), loading: false, loaded: true });
    } catch (error) {
      if (!nextController.signal.aborted && revision === version.current && generation === sessionGeneration()) setState({ ...previous, loading: false, error, failedReset: reset });
    }
  }, [key, topicId, topicName]);
  useEffect(() => { void load(); return () => controller.current?.abort(); }, [load]);
  return { ...(state.key === key ? state : { key, rows: [], page: 0, total: null, hasMore: false, loading: true, loaded: false }), load };
}

function FactoryContent({ topicId, reviewId, onReviewChange, render }: EvidenceFactoryProps) {
  const location = useLocation();
  const [draft, setDraft] = useState(""), [query, setQuery] = useState("");
  const queue = useFactoryQueue(topicId, query);
  const [published, setPublished] = useState<Set<string>>(() => new Set());
  const rows = queue.rows.filter(row => !published.has(row.infoId));
  const total = queue.total === null ? null : Math.max(0, queue.total - (queue.rows.length - rows.length));
  const [localId, setLocalId] = useState(""), [selectedRecord, setSelectedRecord] = useState<EvidenceFactoryReview | null>(null);
  const [dialog, setDialog] = useState<"publish" | "regenerate" | "reward" | null>(null);
  const [busy, setBusy] = useState(false), [writeError, setWriteError] = useState<unknown>();
  const mutation = useRef(false), mutationController = useRef<AbortController | null>(null), active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; mutationController.current?.abort(); }; }, []);
  const selectedId = reviewId ?? localId;
  const selected = rows.find(row => row.infoId === selectedId) ?? (selectedRecord?.infoId === selectedId && !published.has(selectedId) ? selectedRecord : null);
  const select = (row: EvidenceFactoryReview | null) => { if (mutation.current) return; setSelectedRecord(row); setLocalId(row?.infoId ?? ""); setDialog(null); setWriteError(undefined); onReviewChange?.(row?.infoId ?? null); };
  useEffect(() => {
    if (selectedId && !selected && queue.hasMore && !queue.loading && !queue.error && !busy) void queue.load(false);
  }, [selectedId, selected, queue, busy]);
  const submit = async (kind: "approve" | "regenerate", suggestion = "") => {
    if (!selected || mutation.current || !(kind === "approve" ? canProcessFactoryReview(selected) : canRegenerateFactoryReview(selected))) return false;
    mutation.current = true; setBusy(true); setWriteError(undefined);
    const generation = sessionGeneration(), request = new AbortController(); mutationController.current = request;
    try {
      if (kind === "approve") await approveFactoryReview(selected, request.signal);
      else await regenerateFactoryReview(selected, suggestion, request.signal);
      if (!active.current || request.signal.aborted || generation !== sessionGeneration()) return false;
      if (kind === "approve") setPublished(previous => new Set([...previous, selected.infoId]));
      setDialog(null); setSelectedRecord(null); setLocalId(""); onReviewChange?.(null);
      toast.success(kind === "approve" ? "发布成功，卡片已进入证据专区" : "建议已提交，卡片正在重新生成", { sessionGeneration: generation });
      await queue.load();
      return true;
    } catch (error) { if (active.current && !request.signal.aborted && generation === sessionGeneration()) setWriteError(error); return false; }
    finally { mutation.current = false; if (active.current && generation === sessionGeneration()) setBusy(false); }
  };
  const toolbar: ToolbarProps = {
    search: { label: "按专区名称筛选审核卡片", placeholder: "输入专区名称", value: draft, onChange: setDraft, onSubmit: () => setQuery(draft.trim().slice(0, 50)), onClear: () => { setDraft(""); setQuery(""); } },
    summary: total === null ? undefined : `${total.toLocaleString("zh-CN")} 条待处理`,
    actions: <>{!location.pathname.startsWith("/app/evidence-cards") && <Link to="/app/evidence-cards" className={buttonClasses({ variant: "text", size: "sm" })}>制作卡片</Link>}<Button variant="text" size="sm" disabled={busy} loading={queue.loading && queue.loaded} onClick={() => void queue.load()}>刷新</Button><Button variant="text" size="sm" onClick={() => setDialog("reward")}>审核奖励规则</Button></>,
  };
  const children = <>
    {Boolean(queue.error) && <EvidenceZoneError error={queue.error} retry={() => void queue.load(queue.failedReset ?? true)} retained={queue.loaded} />}
    {!queue.loaded && queue.loading ? <EvidenceZoneSkeleton variant="review" /> : queue.loaded && rows.length === 0 ? <EmptyState icon={ClipboardCheck} title={query ? "没有匹配的待审核卡片" : "暂无待审核卡片"}
      reason={!query ? "新的专区投稿会显示在这里。" : undefined} action={query ? <Button variant="secondary" onClick={() => { setDraft(""); setQuery(""); }}>清除筛选</Button> : undefined} /> : <div aria-busy={queue.loading || undefined}><List divided>{rows.map(row => <li key={row.infoId} className="space-y-3 py-5">
      <div className="flex flex-wrap items-center gap-3 text-caption text-text-3"><span>{row.topicName || "未命名专区"}</span><Tag tone={row.regenerating ? "neutral" : "warn"}>{row.regenerating ? "正在重新生成" : "待审核"}</Tag></div>
      <Button variant="text" className="h-auto min-h-sm justify-start whitespace-normal px-0 py-0 text-left font-semibold" onClick={() => select(row)}>{row.title}</Button>
      {row.summary && <p data-prose="" className="max-w-measure line-clamp-3 text-ui text-text-2">{row.summary}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-3">{row.author && <span>{row.author}</span>}{formatDateTime(row.createdAt) && <time dateTime={row.createdAt}>{formatDateTime(row.createdAt)}</time>}</div>
    </li>)}</List></div>}
    {queue.hasMore && <ShowMore remaining={queue.total !== null && queue.total > queue.rows.length ? queue.total - queue.rows.length : null} unit="条卡片" loading={queue.loading} onMore={() => void queue.load(false)} />}
    {selectedId && !selected && queue.loaded && !queue.loading && !queue.hasMore && !queue.error && <Note action={<Button variant="text" size="sm" onClick={() => select(null)}>返回审核列表</Button>}>该审核记录已处理，或不在当前筛选结果中。</Note>}
    {selected && createPortal(<EvidenceZoneCardReader card={selected.card} onClose={() => select(null)} busy={busy} routeModeParams={FACTORY_MODES} footerActions={({ ready, busy: readerBusy, dirty }) => <>
      <div className="flex min-h-control items-center text-ui text-text-2">{dirty ? "请先提交或清空讨论草稿，再处理这张卡片。" : selected.regenerating ? "卡片正在重新生成，可刷新列表查看最新状态。" : !canRegenerateFactoryReview(selected) ? "暂时无法确认审核权限，请刷新列表后重试。" : !canProcessFactoryReview(selected) ? "发布权限暂时无法确认，仍可提交改进建议。" : `核对内容与参考资料后，发布至“${selected.topicName || "所属证据专区"}”。`}</div>
      <div className="grid grid-cols-2 gap-3"><Button variant="secondary" disabled={!ready || readerBusy || dirty || !canRegenerateFactoryReview(selected)} onClick={() => { setWriteError(undefined); setDialog("regenerate"); }}>重新生成</Button><Button disabled={!ready || readerBusy || dirty || !canProcessFactoryReview(selected)} onClick={() => { setWriteError(undefined); setDialog("publish"); }}>发布</Button></div>
    </>} />, document.body)}
    {dialog === "publish" && selected && createPortal(<FormDialog title="确认发布" busy={busy} routeGuard={{ modeParams: FACTORY_MODES }} onClose={() => { if (!mutation.current) { setDialog(null); setWriteError(undefined); } }} footer={<div className="flex justify-end gap-3"><Button variant="secondary" data-autofocus="" disabled={busy} onClick={() => { setDialog(null); setWriteError(undefined); }}>取消</Button><Button loading={busy} onClick={() => void submit("approve")}>确认发布</Button></div>}>
      <div className="space-y-4 text-ui leading-relaxed text-text"><p className="font-semibold">{selected.title}</p><p>发布至“{selected.topicName || "所属证据专区"}”后，用户将能查看这张卡片。</p><FactoryActionError error={writeError} /></div>
    </FormDialog>, document.body)}
    {dialog === "regenerate" && selected && createPortal(<RegenerateDialog key={selected.infoId} busy={busy} error={writeError} onClose={() => { if (!mutation.current) { setDialog(null); setWriteError(undefined); } }} onSubmit={suggestion => submit("regenerate", suggestion)} />, document.body)}
    {dialog === "reward" && createPortal(<FormDialog title="审核奖励规则" onClose={() => setDialog(null)} footer={<div className="flex justify-end"><Button onClick={() => setDialog(null)}>我知道了</Button></div>}>
      <div className="space-y-4 text-ui leading-relaxed text-text"><p>完成一次有效审核，可获得 5 灵豆。</p><ol className="list-decimal space-y-2 pl-5"><li>完整阅读卡片内容与参考资料。</li><li>核对内容后确认发布。</li><li>重复提交、恶意操作或空内容不计奖励。</li></ol></div>
    </FormDialog>, document.body)}
  </>;
  return compose({ toolbar, children }, render);
}

function FactoryActionError({ error, validation }: { error?: unknown; validation?: string }) {
  const location = useLocation();
  const message = validation || (error ? webErrorMessage(error, { fallback: "操作未完成，请重试。" }) : "");
  return <div role="alert" className="min-h-16 text-ui text-error">{message}{Boolean(error) && evimedSearchFailure(error).action === "login" && <Link className={buttonClasses({ variant: "text", size: "sm" })} to={`/login?reauth=evimed&next=${encodeURIComponent(location.pathname + location.search)}`}>重新登录</Link>}</div>;
}

function RegenerateDialog({ busy, error, onClose, onSubmit }: { busy: boolean; error: unknown; onClose(): void; onSubmit(suggestion: string): Promise<boolean> }) {
  const formId = useId(), input = useRef<HTMLTextAreaElement>(null);
  const [suggestion, setSuggestion] = useState(""), [reasons, setReasons] = useState<string[]>([]), [attempted, setAttempted] = useState(false);
  const invalid = !suggestion.trim() || suggestion.trim().length > 300;
  return <FormDialog title="填写改进建议" onClose={onClose} busy={busy} dirty={Boolean(suggestion || reasons.length)} routeGuard={{ modeParams: FACTORY_MODES }} footer={<div className="flex justify-end"><Button type="submit" form={formId} loading={busy}>提交重新生成</Button></div>}>
    <form id={formId} className="space-y-4" onSubmit={event => { event.preventDefault(); setAttempted(true); if (invalid) { input.current?.focus(); return; } void onSubmit(suggestion); }}>
      <fieldset disabled={busy}><legend className="text-ui font-semibold text-text">常见问题</legend><div className="grid gap-x-4 sm:grid-cols-2">{REASONS.map(reason => <Checkbox key={reason} label={reason} checked={reasons.includes(reason)} onChange={event => setReasons(previous => event.target.checked ? [...previous, reason] : previous.filter(item => item !== reason))} />)}</div></fieldset>
      <Textarea ref={input} label="具体改进建议" data-autofocus="" required rows={5} maxLength={300} value={suggestion} disabled={busy} onChange={event => setSuggestion(event.target.value)} hint={`已填写 ${suggestion.length}/300 字。上方选项不能代替文字说明。`} />
      <FactoryActionError validation={attempted && invalid ? "请填写 1–300 字的具体改进建议。" : undefined} error={error} />
    </form>
  </FormDialog>;
}
