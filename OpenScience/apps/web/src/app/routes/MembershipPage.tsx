import { useState, useSyncExternalStore } from "react";
import { Link, useSearchParams } from "react-router";
import { ChevronLeft, RefreshCw } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Button, buttonClasses } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { Panel, PanelRow } from "@/components/ui/Panel";
import { EmptyState } from "@/components/cards/EmptyState";
import { MembershipCatalog, BeanCatalog, type MembershipPurchase } from "@/components/membership/MembershipCatalog";
import { MembershipHistory } from "@/components/membership/MembershipHistory";
import { MembershipCheckout } from "@/components/membership/MembershipCheckout";
import { MembershipProfileDialog } from "@/components/membership/MembershipProfileDialog";
import { useMembershipRead } from "@/components/membership/useMembershipRead";
import { fetchMembershipOverview, fetchBeanBalance, MEMBERSHIP_AGENT_NAMES, type MembershipOverview } from "@/lib/evimedMembershipClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { evimedSearchFailure } from "@/lib/evimedSearchClient";
import { WebApiError } from "@/lib/apiClient";
import { formatDateTime } from "@/lib/format";

type MemberView = "membership" | "beans" | "orders" | "ledger";
const VIEWS = [{ value: "membership", label: "会员权益" }, { value: "beans", label: "灵豆充值" }, { value: "orders", label: "我的订单" }, { value: "ledger", label: "灵豆明细" }] as const;
const number = (value: number | null | undefined) => value === null || value === undefined ? "暂不可用" : value.toLocaleString("zh-CN");
const date = (value: string) => value ? formatDateTime(value) || value : "未注明";

/**
 * Anatomy: account summary, addressed membership tabs, focused catalogue/history and checkout dialog.
 * Variants: original EviMed benefits, beans, orders and ledger; AI allowance remains in settings.
 * States: skeleton/unknown, empty, stale refresh, reauthentication and current account values.
 * Hit area: shared Buttons/Tabs and explicit entry from account settings.
 * Keyboard: native navigation and modal focus handling; hidden tabs retain drafts only.
 * Long content: names and benefits wrap; order tables own local overflow.
 * Theme: existing warm paper, ink and action roles; no independent palette.
 * Responsive: one PageShell column, stacked summary on small screens.
 * Verification: client, checkout and history behavior tests; payment acceptance is separate.
 */
export function MembershipPage() {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <MemberCenter key={generation} />;
}

function MemberCenter() {
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab"), view: MemberView = VIEWS.some(item => item.value === rawTab) ? rawTab as MemberView : "membership";
  const [visited, setVisited] = useState<Set<MemberView>>(() => new Set([view]));
  const [revision, setRevision] = useState(0);
  const overview = useMembershipRead(fetchMembershipOverview, revision);
  const beans = useMembershipRead(fetchBeanBalance, revision);
  const [purchase, setPurchase] = useState<MembershipPurchase | undefined>();
  const resume = params.get("orderNo") ?? undefined;
  const editingProfile = params.get("profile") === "edit";
  const setEditingProfile = (open: boolean) => setParams(previous => { const updated = new URLSearchParams(previous); if (open) updated.set("profile", "edit"); else updated.delete("profile"); return updated; }, { replace: true });
  const changeView = (next: string) => {
    if (!VIEWS.some(item => item.value === next)) return;
    setVisited(previous => new Set([...previous, next as MemberView]));
    setParams(previous => { const updated = new URLSearchParams(previous); updated.set("tab", next); return updated; }, { replace: true });
  };
  const closeCheckout = () => {
    setPurchase(undefined);
    setParams(previous => { const updated = new URLSearchParams(previous); updated.delete("orderNo"); updated.delete("payType"); updated.delete("productType"); return updated; }, { replace: true });
  };
  const openOrder = (orderNo: string) => { setPurchase(undefined); setParams(previous => { const updated = new URLSearchParams(previous); updated.set("orderNo", orderNo); return updated; }, { replace: true }); };
  const openOrders = () => {
    setPurchase(undefined); setVisited(previous => new Set([...previous, "orders"]));
    setParams(previous => { const updated = new URLSearchParams(previous); updated.delete("orderNo"); updated.delete("payType"); updated.delete("productType"); updated.set("tab", "orders"); return updated; }, { replace: true });
    setRevision(value => value + 1);
  };
  const loginNeeded = [overview.failure, beans.failure].some(failure => failure && (evimedSearchFailure(failure).action === "login" || failure instanceof WebApiError && failure.code === "evimed_membership_login_required"));
  const nextPath = `/app/membership${params.size ? `?${params.toString()}` : ""}`;
  if (loginNeeded) return <div data-membership-canvas="" className="h-full min-h-0"><PageShell title="会员中心"><div data-membership-empty=""><EmptyState title="请登录 EviMed 会员账号" description="登录后查看已有会员、灵豆余额和订单。" action={<Link to={`/login?reauth=evimed&next=${encodeURIComponent(nextPath)}`} className={buttonClasses()}>重新登录</Link>} /></div></PageShell></div>;
  return <div data-membership-canvas="" className="h-full min-h-0"><PageShell title="会员中心" width="page" fullWidthStickyChrome
    back={<Link data-membership-back="" className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-ui text-text-2 transition-colors duration-fast hover:text-text" to="/app/account"><ChevronLeft size={16} aria-hidden="true" />账户设置</Link>}
    actions={<div data-membership-header-actions="" className="flex flex-wrap items-center gap-2"><Button variant="secondary" onClick={() => setEditingProfile(true)}>个人资料</Button><Button variant="text" loading={overview.loading || beans.loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={16} aria-hidden="true" />刷新</Button></div>}
    tabs={{ label: "会员中心", items: VIEWS, value: view, onChange: changeView, panelId: "membership-view" }}
    introduction={<>
      <section data-membership-hero="" data-theme="dark" aria-label="会员概览" className="text-text" aria-busy={overview.loading || beans.loading}>
        <div className="grid gap-5 px-6 py-5 sm:grid-cols-3 sm:gap-0 sm:divide-x sm:divide-border">
          <SummaryValue label="当前会员" value={overview.data?.planName ?? (overview.loading ? "正在读取" : "暂不可用")} detail={overview.data?.expired ? "会员已到期，可续费恢复权益" : overview.data?.expiresAt ? `${overview.data.identity} · 有效期至 ${date(overview.data.expiresAt)}` : overview.data?.identity ?? "会员状态待确认"} />
          <SummaryValue label="灵豆余额" value={number(beans.data)} detail="用于 EviMed 会员服务" />
          <SummaryValue label="原文下载权益" value={overview.data?.quota?.unlimited ? "不限次数" : overview.data?.quota?.daily != null ? `今日剩余 ${number(overview.data.quota.daily)} 次` : "今日额度暂不可用"} detail={overview.data?.quota && !overview.data.quota.unlimited ? overview.data.quota.permanent != null ? `长期额度 ${number(overview.data.quota.permanent)} 次` : "长期额度暂不可用" : "下载前将确认实际消耗"} />
        </div>
        <div data-membership-hero-foot="" className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 text-caption text-text-3">
          <span>这里管理 EviMed 会员与灵豆，AI 对话额度单独查看。</span>
          <Link to="/app/account?tab=usage" data-membership-usage-link="" className="inline-flex h-sm items-center rounded-full px-3 text-caption transition-colors duration-fast">查看 AI 用量</Link>
        </div>
      </section>
    </>}>
    <div className="space-y-6">
      {(overview.error || beans.error) && <InlineAlert onRetry={() => setRevision(value => value + 1)}>{overview.error || beans.error}</InlineAlert>}
      <div hidden={view !== "membership"}>{(visited.has("membership") || view === "membership") && <div className="space-y-6"><MembershipCatalog overview={overview.data} revision={revision} onPurchase={setPurchase} />{overview.data && <CurrentEntitlements overview={overview.data} />}</div>}</div>
      <div hidden={view !== "beans"}>{(visited.has("beans") || view === "beans") && <BeanCatalog revision={revision} onPurchase={setPurchase} />}</div>
      <div hidden={view !== "orders" && view !== "ledger"}>{(visited.has("orders") || visited.has("ledger") || view === "orders" || view === "ledger") && <MembershipHistory view={view === "ledger" ? "beans" : "orders"} refreshKey={revision} onResumeOrder={openOrder} />}</div>
    </div>
    {(purchase || resume) && <MembershipCheckout key={purchase?.requestId ?? resume} purchase={purchase} existingOrderNo={resume} onClose={closeCheckout} onOrders={openOrders} onPaid={() => setRevision(value => value + 1)} />}
    {editingProfile && !purchase && !resume && <MembershipProfileDialog onClose={() => setEditingProfile(false)} onSaved={() => setRevision(value => value + 1)} />}
  </PageShell></div>;
}

function SummaryValue({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="min-w-0 sm:px-5 sm:first:pl-0 sm:last:pr-0"><div className="text-caption text-text-3">{label}</div><div className="mt-1.5 min-h-7 text-heading font-semibold tabular-nums text-text">{value}</div><div className="mt-1.5 min-h-5 text-caption text-text-3">{detail}</div></div>;
}

function CurrentEntitlements({ overview }: { overview: MembershipOverview }) {
  const free = Object.entries(overview.freeCount).filter(([key]) => MEMBERSHIP_AGENT_NAMES[key]);
  if (!overview.functions.length && !free.length) return null;
  return <Panel title="已有权益">
    {overview.functions.map((entry, index) => <PanelRow key={`${entry.name}-${index}`} label={entry.name} control={date(entry.expiresAt)} />)}
    {free.map(([key, count]) => <PanelRow key={key} label={MEMBERSHIP_AGENT_NAMES[key]} description="EviMed 医疗智能体剩余免费次数" control={count === null ? "暂不可用" : `${number(count)} 次`} />)}
  </Panel>;
}
