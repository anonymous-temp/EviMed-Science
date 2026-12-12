import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { DataTable, type DataColumn } from "@/components/ui/DataTable";
import { Panel } from "@/components/ui/Panel";
import { SelectionCheckbox } from "@/components/ui/SelectionCheckbox";
import { Toolbar } from "@/components/ui/Toolbar";
import { webErrorMessage } from "@/lib/apiClient";
import { formatDateTime } from "@/lib/format";
import { fetchBeanRecords, fetchMembershipOrders, formatMembershipAmount, paymentStatus, type BeanRecord, type MembershipOrder, type MembershipPage } from "@/lib/evimedMembershipClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { MembershipInvoiceDialog } from "./MembershipInvoiceDialog";
import { MembershipReadError } from "./MembershipReadError";

const PAGE_SIZE = 10;
const STATUS_OPTIONS = [{ value: "", label: "全部状态" }, { value: "0", label: "待支付" }, { value: "1", label: "已支付" }, { value: "3", label: "已开票" }, { value: "2", label: "已关闭" }];
const STATUS_LABELS = { pending: "待支付", paid: "已支付", invoiced: "已开票", closed: "已关闭", unknown: "状态待确认" };
type PageRead<T> = { key: string; revision: string; data: MembershipPage<T> | null; at: string | null; busy: boolean; error: string | null; failure: unknown };

/** Cache only within this mounted account surface; account boundaries invalidate both rows and in-flight reads. */
function useHistoryPage<T>(key: string, active: boolean, refreshKey: number, generation: number, read: (signal: AbortSignal) => Promise<MembershipPage<T>>) {
  const cache = useRef(new Map<string, PageRead<T>>());
  const [retryKey, setRetryKey] = useState(0);
  const [snapshot, setSnapshot] = useState<PageRead<T> | null>(null);
  const accountKey = `${generation}:${key}`, revision = `${refreshKey}:${retryKey}`;
  const current = snapshot?.key === accountKey ? snapshot : cache.current.get(accountKey);
  useEffect(() => { cache.current.clear(); }, [generation]);
  useEffect(() => {
    if (!active) return;
    const cached = cache.current.get(accountKey);
    if (cached?.revision === revision && !cached.error) { setSnapshot(cached); return; }
    const controller = new AbortController();
    let disposed = false;
    const before: PageRead<T> = { key: accountKey, revision, data: cached?.data ?? null, at: cached?.at ?? null, busy: true, error: null, failure: null };
    setSnapshot(before);
    void read(controller.signal).then(data => {
      if (disposed || generation !== sessionGeneration()) return;
      const next = { ...before, data, at: new Date().toISOString(), busy: false };
      cache.current.set(accountKey, next); setSnapshot(next);
    }).catch(error => {
      if (disposed || generation !== sessionGeneration()) return;
      const next = { ...before, busy: false, error: webErrorMessage(error, { fallback: "记录读取失败，请重试。" }), failure: error };
      cache.current.set(accountKey, next); setSnapshot(next);
    });
    return () => { disposed = true; controller.abort(); };
  }, [accountKey, active, generation, read, revision]);
  return { data: current?.data ?? null, at: current?.at ?? null, error: current?.error ?? null, failure: current?.failure ?? null,
    busy: active && (!current || current.busy || current.revision !== revision), retry: () => setRetryKey(value => value + 1) };
}

type DisplayRow<T> = { key: string; item: T | null };
function displayRows<T>(rows: T[] | undefined, key: (row: T, index: number) => string, loading: boolean): DisplayRow<T>[] {
  return rows?.length ? rows.map((item, index) => ({ key: key(item, index), item })) : loading ? Array.from({ length: 4 }, (_, index) => ({ key: `pending-${index}`, item: null })) : [];
}
function Line({ short = false }: { short?: boolean }) {
  return <span aria-hidden="true" className={`block h-3 rounded bg-surface-2 motion-safe:animate-pulse ${short ? "w-16" : "w-3/4"}`} />;
}
const dateText = (value: string) => value ? formatDateTime(value, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) || value : "—";
const beanText = (value: number | null, signed = false) => value === null ? "—" : `${signed && value > 0 ? "+" : ""}${value.toLocaleString("zh-CN", { maximumFractionDigits: 4 })}`;

/**
 * Component: MembershipHistory; owner: H; rules: DS09/21/22, membership migration.
 * Anatomy: scoped filters/actions, stable record cells, recovery/status line, pagination and invoice dialog.
 * Variants: orders and Lingdou records; the parent owns the single view tab row.
 * States: initial loading, filtered/first-use empty, cached content, refresh failure and invoice outcomes.
 * Hit area: shared Button and SelectionCheckbox controls; row actions never require a row click.
 * Keyboard: native selection, toolbar filters, paging and guarded FormDialog focus restoration.
 * Long content: full product names and order identifiers wrap; narrow tables scroll locally.
 * Theme: semantic surfaces/text/action tokens with no parallel billing palette.
 * Responsive: toolbar controls fold; the named table keeps all fields inside its own scroll region.
 * Verification: MembershipHistory.test.tsx; browser geometry and production payment/invoice acceptance remain separate.
 */
export function MembershipHistory({ view, refreshKey = 0, onResumeOrder }: {
  view: "orders" | "beans";
  refreshKey?: number;
  onResumeOrder(orderNo: string): void;
}) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <HistoryContent key={generation} generation={generation} view={view} refreshKey={refreshKey} onResumeOrder={onResumeOrder} />;
}

function HistoryContent({ view, refreshKey, generation, onResumeOrder }: {
  view: "orders" | "beans"; refreshKey: number; generation: number; onResumeOrder(orderNo: string): void;
}) {
  const [orderPage, setOrderPage] = useState(1), [beanPage, setBeanPage] = useState(1), [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string[]>([]), [invoiceOrders, setInvoiceOrders] = useState<MembershipOrder[] | null>(null);
  const [invoiceReceipt, setInvoiceReceipt] = useState(false);
  const readOrders = useCallback((signal: AbortSignal) => fetchMembershipOrders({ pageNum: orderPage, pageSize: PAGE_SIZE, status: status === "" ? "" : Number(status) }, signal), [orderPage, status]);
  const readBeans = useCallback((signal: AbortSignal) => fetchBeanRecords({ pageNum: beanPage, pageSize: PAGE_SIZE }, signal), [beanPage]);
  const orders = useHistoryPage(`orders:${status}:${orderPage}`, view === "orders", refreshKey, generation, readOrders);
  const beans = useHistoryPage(`beans:${beanPage}`, view === "beans", refreshKey, generation, readBeans);
  const current = view === "orders" ? orders : beans;
  const page = view === "orders" ? orderPage : beanPage;
  const eligible = orders.data?.items.filter(row => row.status === 1 && row.id) ?? [];
  const chosen = eligible.filter(row => selected.includes(row.id));
  const blocked = orders.busy || Boolean(orders.error);
  const changeStatus = (value: string) => { setStatus(value); setOrderPage(1); setSelected([]); setInvoiceReceipt(false); };
  const orderColumns: DataColumn<DisplayRow<MembershipOrder>>[] = [
    { key: "order", header: <span className="flex items-center gap-3"><SelectionCheckbox label="选择本页可开票订单" checked={eligible.length > 0 && chosen.length === eligible.length} mixed={chosen.length > 0 && chosen.length < eligible.length} disabled={blocked || !eligible.length} onChange={checked => setSelected(checked ? eligible.map(row => row.id) : [])} /><span>商品 / 订单号</span></span>, rowHeader: true,
      cell: ({ item }) => <div className="flex min-h-20 items-start gap-3 py-1"><span className="shrink-0 pt-0.5"><SelectionCheckbox label={item ? `选择订单 ${item.orderNo || item.id}` : "正在加载订单"} checked={Boolean(item && selected.includes(item.id))} disabled={!item || blocked || item.status !== 1 || !item.id} onChange={checked => item && setSelected(ids => checked ? [...new Set([...ids, item.id])] : ids.filter(id => id !== item.id))} /></span><div className="min-w-0 flex-1 space-y-1.5">{item ? <><p className="break-words font-semibold">{item.title || "商品名称暂不可用"}</p><p className="break-all text-caption text-text-3">{item.orderNo || "订单号暂不可用"}</p></> : <><Line /><Line short /></>}</div></div> },
    { key: "dates", header: "创建 / 付款时间", width: "w-40", cell: ({ item }) => <div className="space-y-1.5 whitespace-nowrap text-caption">{item ? <><p>{dateText(item.createdAt)}</p><p className="text-text-3">{item.paidAt ? dateText(item.paidAt) : "尚无付款记录"}</p></> : <><Line /><Line /></>}</div> },
    { key: "amount", header: "金额（元）", align: "right", width: "w-28", cell: ({ item }) => item ? formatMembershipAmount(item.amount) : <Line short /> },
    { key: "status", header: "状态", width: "w-24", cell: ({ item }) => item ? <span className={item.status === 0 ? "text-accent" : "text-text-2"}>{STATUS_LABELS[paymentStatus(item)]}</span> : <Line short /> },
    { key: "action", header: <span className="sr-only">订单操作</span>, width: "w-24", cell: ({ item }) => <div className="min-h-sm">{item?.status === 0 && <Button size="sm" variant="text" disabled={blocked || !item.orderNo} onClick={() => onResumeOrder(item.orderNo)}>继续支付</Button>}</div> },
  ];
  const beanColumns: DataColumn<DisplayRow<BeanRecord>>[] = [
    { key: "title", header: "详情", rowHeader: true, cell: ({ item }) => <div className="flex min-h-14 items-center break-words">{item ? item.title || "灵豆变动" : <Line />}</div> },
    { key: "date", header: "日期", width: "w-44", cell: ({ item }) => item ? <span className="whitespace-nowrap text-caption text-text-3">{dateText(item.createdAt)}</span> : <Line /> },
    { key: "change", header: "灵豆变更", align: "right", width: "w-28", cell: ({ item }) => item ? <span className={item.change !== null && item.change > 0 ? "text-accent" : "text-text"}>{beanText(item.change, true)}</span> : <Line short /> },
    { key: "balance", header: "变更后余额", align: "right", width: "w-32", cell: ({ item }) => item ? beanText(item.balance) : <Line short /> },
  ];
  const updatePage = (next: number) => { setSelected([]); setInvoiceReceipt(false); if (view === "orders") setOrderPage(next); else setBeanPage(next); };
  return <Panel>
    <div className="px-4 py-3">
      <Toolbar label={view === "orders" ? "订单筛选与操作" : "灵豆明细操作"}
        filters={view === "orders" ? [{ kind: "chips", label: "订单状态", options: STATUS_OPTIONS, value: status, neutral: "", onChange: changeStatus, scroll: true, pinned: true }] : []}
        summary={<span className="inline-block min-w-24 tabular-nums">{view === "orders" ? `已选 ${chosen.length} 笔` : current.data?.total != null ? `共 ${current.data.total.toLocaleString("zh-CN")} 条` : "灵豆明细"}</span>}
        actionPlan={{ primary: view === "orders" ? { id: "invoice", label: "申请开票", disabled: blocked || !chosen.length, onSelect: () => setInvoiceOrders(chosen) } : undefined,
          secondary: [{ id: "refresh", label: "刷新记录", icon: RefreshCw, loading: current.busy, onSelect: current.retry }] }} />
    </div>
    <div className="px-4 py-2" data-history-feedback="">
      {current.error ? <MembershipReadError className="min-h-control py-0.5" failure={current.failure} message={current.error} retainedAt={current.data ? current.at : null} onRetry={current.retry} /> : <p role="status" className="flex min-h-control items-center text-caption text-text-3">{current.busy ? current.data ? "正在更新，已保留上次记录。" : view === "orders" ? "正在读取订单" : "正在读取灵豆明细" : invoiceReceipt && view === "orders" ? "开票申请已提交，请留意接收邮箱。" : view === "orders" ? "选择已支付订单申请开票；待支付订单可继续付款。" : "记录灵豆增减与每笔变动后的余额。"}</p>}
    </div>
    <div className="px-4 pb-1 pt-3" aria-busy={current.busy || undefined}>
      {view === "orders" ? <DataTable label="我的订单" columns={orderColumns} rows={displayRows(orders.data?.items, (row, index) => `${row.id || row.orderNo}:${index}`, orders.busy)} rowKey={row => row.key} ground="surface" minWidth="min-w-[44rem]" emptyText={orders.error ? "订单暂未读取成功。" : status ? "没有符合该状态的订单，可切换至全部状态查看。" : "还没有订单，开通会员或充值灵豆后会在这里显示。"} />
        : <DataTable label="灵豆明细" columns={beanColumns} rows={displayRows(beans.data?.items, (row, index) => `${row.id || row.createdAt}:${index}`, beans.busy)} rowKey={row => row.key} ground="surface" minWidth="min-w-[36rem]" emptyText={beans.error ? "灵豆明细暂未读取成功。" : "还没有灵豆变动记录。"} />}
    </div>
    <nav aria-label={view === "orders" ? "订单分页" : "灵豆明细分页"} className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p className="text-caption tabular-nums text-text-3">第 {page} 页{current.data?.total != null ? ` · 共 ${current.data.total.toLocaleString("zh-CN")} 条` : " · 总数暂不可用"}</p>
      <div className="flex items-center gap-2"><Button size="sm" variant="secondary" disabled={current.busy || page <= 1} onClick={() => updatePage(page - 1)}><ChevronLeft size={16} aria-hidden="true" />上一页</Button><Button size="sm" variant="secondary" disabled={current.busy || Boolean(current.error) || !current.data?.hasMore} onClick={() => updatePage(page + 1)}>下一页<ChevronRight size={16} aria-hidden="true" /></Button></div>
    </nav>
    {invoiceOrders && <MembershipInvoiceDialog orders={invoiceOrders} onClose={() => setInvoiceOrders(null)} onSubmitted={() => { setInvoiceOrders(null); setSelected([]); setInvoiceReceipt(true); orders.retry(); }} />}
  </Panel>;
}
