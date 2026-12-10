import { useState } from "react";
import { Check, Minus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Panel, PanelRow } from "@/components/ui/Panel";
import { FormDialog } from "@/components/ui/FormDialog";
import { EmptyState } from "@/components/cards/EmptyState";
import { cn } from "@/lib/cn";
import { fetchMembershipPlans, fetchBeanProducts, formatMembershipAmount, LEGACY_MEMBERSHIP_FEATURES, type CreateMembershipOrderInput, type MembershipOverview } from "@/lib/evimedMembershipClient";
import { useMembershipRead } from "./useMembershipRead";
import { MembershipReadError } from "./MembershipReadError";

export interface MembershipPurchase extends CreateMembershipOrderInput { title: string; displayAmount: number | null }

/**
 * Anatomy: period selector, aligned plan comparison and enterprise contact dialog.
 * Variants: membership plans or bean recharge products.
 * States: loading, empty, stale/error and ready; prices remain unknown when absent.
 * Hit area: shared controls; a purchase opens review before creating an order.
 * Keyboard: native select/buttons and trapped contact dialog.
 * Long content: complete benefits wrap within equal-width plan columns.
 * Theme: semantic paper, border, text and accent tokens.
 * Responsive: stacked plans on small screens, comparison columns on wide screens.
 * Verification: membership component tests; live payment is separately accepted.
 */
export function MembershipCatalog({ overview, revision, onPurchase }: { overview: MembershipOverview | null; revision: number; onPurchase: (purchase: MembershipPurchase) => void }) {
  const [retry, setRetry] = useState(0);
  const plans = useMembershipRead(fetchMembershipPlans, revision + retry);
  const [cycle, setCycle] = useState("monthly");
  const [contact, setContact] = useState(false);
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-section font-semibold text-text">选择适合你的会员方案</h2>
      <Select aria-label="会员付费周期" value={cycle} onChange={event => setCycle(event.target.value)} className="w-36">
        <option value="monthly">按月付费</option><option value="yearly">按年付费</option>
      </Select>
    </div>
    {plans.error && <MembershipReadError failure={plans.failure} message={plans.error} onRetry={() => setRetry(value => value + 1)} />}
    {!plans.data && plans.loading ? <CatalogSkeleton /> : plans.data?.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {plans.data.map(plan => {
        const tier = plan.tiers.find(item => item.interval === cycle);
        const current = overview?.version === plan.key && !overview.expired;
        const enterprise = plan.key === "enterprise", free = plan.key === "free";
        return <section key={plan.key} aria-label={plan.name} data-membership-plan="" data-current={current ? "true" : undefined} className={cn("flex min-w-0 flex-col rounded-panel border bg-surface p-6", current ? "border-accent" : "border-border")}>
          <div className="flex min-h-8 items-center justify-between gap-3">
            <h3 className="text-body font-semibold text-text">{plan.name}</h3>
            {current && <span data-membership-current-pill="" className="inline-flex h-6 items-center rounded-full px-2.5 text-caption text-accent">当前方案</span>}
          </div>
          <div className="mt-3 min-h-14">
            <div className="text-title font-semibold tabular-nums text-text">{enterprise ? "定制方案" : free ? "免费" : tier?.price !== null && tier?.price !== undefined ? `${formatMembershipAmount(tier.price)} 元` : "暂不可购买"}</div>
            <div className="mt-1 min-h-5 text-caption text-text-3">{tier ? cycle === "yearly" ? "每年支付总额" : "每月支付总额" : enterprise ? "机构与团队服务" : ""}</div>
          </div>
          <div className="min-h-12 py-3 text-ui text-text-2">{plan.description}</div>
          <Button className="w-full" variant={current ? "primary" : "secondary"} disabled={!enterprise && (free || !tier || tier.price === null || plans.loading || Boolean(plans.error))} onClick={() => {
            if (enterprise) { setContact(true); return; }
            if (tier) onPurchase({ kind: "membership", goodsId: tier.goodsId, quantity: tier.quantity, requestId: crypto.randomUUID(), title: `${plan.name} · ${cycle === "yearly" ? "年付" : "月付"}`, displayAmount: tier.price });
          }}>{enterprise ? "联系顾问" : free ? "免费方案" : overview?.version === plan.key ? "续费" : "开通"}</Button>
          <ul className="mt-5 flex-1 space-y-3 border-t border-border pt-4 text-ui text-text-2">
            {plan.features.map((feature, index) => <li key={`${feature.label}-${index}`} className="flex items-start gap-2.5">{feature.available === false ? <Minus size={16} className="mt-1 shrink-0 text-text-3" aria-hidden="true" /> : <Check size={16} className="mt-1 shrink-0 text-accent" aria-hidden="true" />}<span>{feature.available === false && <span className="sr-only">不包含：</span>}{feature.label}</span></li>)}
            {!plan.features.length && <li>权益以订单说明为准</li>}
          </ul>
        </section>;
      })}
    </div> : !plans.error && <EmptyState title="暂无可购买的会员方案" reason="稍后可以重新查看。" />}
    <Panel title="更多方案">
      <PanelRow label="免费版" description={LEGACY_MEMBERSHIP_FEATURES.free.filter(item => item.available).map(item => item.label).join("；")} control={<span>{overview?.version === "free" ? "当前方案" : "基础体验"}</span>} />
      <PanelRow label="企业版" description={LEGACY_MEMBERSHIP_FEATURES.enterprise.map(item => item.label).join("；")} control={<Button variant="secondary" onClick={() => setContact(true)}>联系顾问</Button>} />
    </Panel>
    {contact && <FormDialog title="企业版咨询" onClose={() => setContact(false)} footer={<Button variant="secondary" onClick={() => setContact(false)}>关闭</Button>}><div className="flex flex-col items-center gap-4 py-4 text-ui text-text-2"><img src="/membership/enterprise-contact.png" width={224} height={224} className="h-56 w-56 rounded bg-surface object-contain" alt="企业版顾问联系二维码" /><span>微信扫码联系顾问，咨询团队方案与服务。</span></div></FormDialog>}
  </div>;
}

export function BeanCatalog({ revision, onPurchase }: { revision: number; onPurchase: (purchase: MembershipPurchase) => void }) {
  const [retry, setRetry] = useState(0);
  const products = useMembershipRead(fetchBeanProducts, revision + retry);
  const [custom, setCustom] = useState("50");
  const amount = Number(custom), valid = /^\d+(\.\d)?$/.test(custom) && amount >= 50 && amount < 100000;
  return <div className="space-y-4">
    {products.error && <MembershipReadError failure={products.failure} message={products.error} onRetry={() => setRetry(value => value + 1)} />}
    {!products.data && products.loading ? <CatalogSkeleton /> : products.data?.length ? <Panel title="灵豆充值">
      {products.data.map(product => {
        const customized = product.id === "9999";
        return <PanelRow key={product.id} label={customized ? "自定义充值" : `${product.beans?.toLocaleString("zh-CN") ?? "—"} 灵豆`} description={product.bonus ? `另赠 ${product.bonus.toLocaleString("zh-CN")} 灵豆` : product.description || undefined}
          control={<Button variant="secondary" disabled={products.loading || Boolean(products.error) || (customized ? !valid : product.price === null)} onClick={() => onPurchase({ kind: "lingdou", goodsId: product.id, quantity: product.quantity, ...(customized ? { customize: amount } : {}), requestId: crypto.randomUUID(), title: customized ? "自定义灵豆充值" : product.title || `${product.beans ?? ""} 灵豆`, displayAmount: customized ? amount : product.price })}>{customized ? "确认金额" : `${formatMembershipAmount(product.price)} 元充值`}</Button>}>
          {customized && <div className="max-w-sm"><Input label="充值金额（元）" value={custom} inputMode="decimal" onChange={event => setCustom(event.target.value)} hint="50 元起，低于 100,000 元；最多一位小数。" /><div className="min-h-6 pt-1 text-caption text-danger" role="status">{!valid ? "请输入范围内的有效金额" : ""}</div></div>}
        </PanelRow>;
      })}
    </Panel> : !products.error && <EmptyState title="暂无可购买的灵豆套餐" reason="稍后可以重新查看。" />}
  </div>;
}

function CatalogSkeleton() {
  return <div role="status" aria-label="正在读取套餐" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map(index => <div key={index} className="space-y-5 rounded-card border border-border bg-surface p-5"><SkeletonBlock className="h-8 w-24" /><SkeletonBlock className="h-14 w-32" /><SkeletonBlock className="h-12 w-full" /><SkeletonBlock className="h-control w-full" /><SkeletonBlock className="h-32 w-full" /></div>)}</div>;
}

function SkeletonBlock({ className }: { className: string }) { return <div aria-hidden="true" className={cn("animate-pulse rounded bg-surface-2 motion-reduce:animate-none", className)} />; }
