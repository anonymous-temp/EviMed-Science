import { useEffect, useState } from "react";
import { CheckCircle2, Circle, ClipboardList, ExternalLink, Search, ShieldAlert, Sparkles } from "lucide-react";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { Section } from "@/components/ui/Section";
import { Tag } from "@/components/ui/Tag";
import { productRequest } from "@/lib/productClient";
import { safeWebHref } from "@/lib/readPages";
import {
  DEFAULT_PRICING_DRAFT,
  NRDL_ASSESSMENT_STEPS,
  NRDL_PATHWAYS,
  computePricingSummary,
  type AssessmentStepKey,
  type NrdlPathwayKey,
  type PricingDraft,
} from "./nrdlAccessModel";

type AccessFact = {
  id: string; title: string; url: string; detail: string; quote: string | null; status: "effective" | "announced";
  catalogNoticeUrl?: string; publishedOn?: string; effectiveFrom?: string; paymentStandard?: string | null;
};

type AccessMaterials = {
  scopeTitle: string;
  directory: { status: "available" | "unavailable" | "unsupported"; total: number; page?: number; limit?: number; facts: AccessFact[] };
};

interface SavedAccessState {
  pathway: NrdlPathwayKey;
  comparatorId: string | null;
  checkedDocs: string[];
  pricing: PricingDraft;
}

function loadAccessState(zoneId: string): SavedAccessState {
  try {
    const raw = window.localStorage.getItem(`evimed:nrdl-access:${zoneId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedAccessState>;
      return {
        pathway: parsed.pathway && NRDL_PATHWAYS.some(p => p.key === parsed.pathway) ? parsed.pathway : "negotiate-new",
        comparatorId: typeof parsed.comparatorId === "string" ? parsed.comparatorId : null,
        checkedDocs: Array.isArray(parsed.checkedDocs) ? parsed.checkedDocs.filter((x): x is string => typeof x === "string") : [],
        pricing: { ...DEFAULT_PRICING_DRAFT, ...(parsed.pricing ?? {}) },
      };
    }
  } catch {
    // Ignore storage errors.
  }
  return { pathway: "negotiate-new", comparatorId: null, checkedDocs: [], pricing: DEFAULT_PRICING_DRAFT };
}

/**
 * ⑤ 医保准入分析（NRDL）:
 * - Four access pathways (谈判新增 / 竞价新增 / 协议到期续约 / 协议期内续约)
 * - Six-step NRDL assessment model (风险评估 → 参照药建议 → 价值挖掘 → 专家覆盖 → 材料递交 → 谈判报价)
 * - Linked official national reimbursement directory lookup
 */
export function ZoneAccessWorkbench({ zoneId, active = true }: { zoneId: string; active?: boolean }) {
  const [saved, setSaved] = useState<SavedAccessState>(() => loadAccessState(zoneId));
  const [step, setStep] = useState<AssessmentStepKey>("risk");
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  useEffect(() => {
    setSaved(loadAccessState(zoneId));
  }, [zoneId]);

  const updateSaved = (updater: (current: SavedAccessState) => SavedAccessState) => {
    setSaved(current => {
      const next = updater(current);
      try {
        window.localStorage.setItem(`evimed:nrdl-access:${zoneId}`, JSON.stringify(next));
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  };

  const params = new URLSearchParams({ function: "access", q: query, page: String(page) });
  const read = useEvidenceZoneData(`workspace-access:${zoneId}:${params}`, signal => productRequest<AccessMaterials>(
    `/frontier/zones/${encodeURIComponent(zoneId)}/workspace?${params}`, "GET", undefined, { signal }),
  { sharedScope: "native-zones" });

  if (!active) return null;

  const directory = read.data?.directory;
  const facts = directory?.facts ?? [];
  const pages = directory?.limit ? Math.ceil(directory.total / directory.limit) : 0;
  const currentPage = directory?.page ?? 1;
  const pathway = NRDL_PATHWAYS.find(item => item.key === saved.pathway) ?? NRDL_PATHWAYS[0];
  const comparator = facts.find(item => item.id === saved.comparatorId) ?? facts[0] ?? null;
  const restrictedCount = facts.filter(item => Boolean(item.quote)).length;
  const pricingSummary = computePricingSummary(saved.pricing);
  const checkedSet = new Set(saved.checkedDocs);

  return <div className="space-y-4">
    {/* Four NRDL Access Pathways */}
    <Card className="zone-core-surface-card">
      <Section level="sub" title="医保准入路径（NRDL 四种准入方式）">
        <div className="grid gap-2 [@container(min-width:44rem)]:grid-cols-4">
          {NRDL_PATHWAYS.map(item => {
            const selected = item.key === saved.pathway;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={selected}
                onClick={() => updateSaved(prev => ({ ...prev, pathway: item.key }))}
                className={`flex flex-col gap-1 rounded-card border p-3 text-left transition-colors focus-visible:outline-focus ${
                  selected ? "border-accent bg-accent-soft" : "border-border bg-surface-2 hover:border-border-control"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui font-semibold text-white">{item.label}</span>
                  <Tag tone={selected ? "accent" : "neutral"}>{item.badge}</Tag>
                </div>
                <p className="line-clamp-2 text-caption text-text-2">{item.summary}</p>
              </button>
            );
          })}
        </div>
        <p className="mt-3 rounded-card bg-surface-2 px-3 py-2 text-caption text-text-2">
          <strong className="text-white">定价/续约口径：</strong>{pathway.pricingRule}
        </p>
      </Section>
    </Card>

    {/* Six-Step Assessment Model */}
    <Card className="zone-core-surface-card">
      <Section level="sub" title="六步准入评估模型">
        <div role="tablist" aria-label="六步准入评估步骤" className="grid gap-2 [@container(min-width:44rem)]:grid-cols-6">
          {NRDL_ASSESSMENT_STEPS.map(item => {
            const selected = item.key === step;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setStep(item.key)}
                className={`rounded-card border px-2.5 py-2 text-left transition-colors focus-visible:outline-focus ${
                  selected ? "border-accent bg-accent-soft text-white" : "border-border bg-surface-2 text-text-2 hover:border-border-control"
                }`}
              >
                <span className="font-mono text-caption text-accent">0{item.index}</span>
                <p className="mt-0.5 text-caption font-semibold">{item.label}</p>
              </button>
            );
          })}
        </div>

        <div className="mt-3 rounded-card border border-border bg-surface-2 p-3.5">
          {step === "risk" && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-ui font-semibold text-white">
                <ShieldAlert size={16} className="text-accent" aria-hidden="true" />
                准入风险评估 · {read.data?.scopeTitle || "当前专区"}
              </div>
              <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-3">
                <div className="rounded-card bg-surface p-3">
                  <p className="text-caption text-text-3">目录同类竞争密度</p>
                  <p className="mt-1 font-mono text-body font-semibold tabular-nums text-white">{directory?.total ?? 0} 条现行目录</p>
                  <p className="mt-1 text-caption text-text-2">
                    {(directory?.total ?? 0) >= 8 ? "目录已充分覆盖，新增需突出差异化临床获益" : "目录竞争相对可控，重点锚定参照药"}
                  </p>
                </div>
                <div className="rounded-card bg-surface p-3">
                  <p className="text-caption text-text-3">限定支付范围约束</p>
                  <p className="mt-1 font-mono text-body font-semibold tabular-nums text-white">{restrictedCount} 条含支付限定</p>
                  <p className="mt-1 text-caption text-text-2">
                    {restrictedCount > 0 ? "需提前核对限定人群措辞，防止超适应证拒付" : "本页条目以常规无限定为主"}
                  </p>
                </div>
                <div className="rounded-card bg-surface p-3">
                  <p className="text-caption text-text-3">准入路径匹配</p>
                  <p className="mt-1 text-body font-semibold text-accent">{pathway.label}</p>
                  <p className="mt-1 text-caption text-text-2">需满足对应年度申报窗口与基金预算影响测算要求</p>
                </div>
              </div>
            </div>
          )}

          {step === "comparator" && (
            <div className="space-y-2.5">
              <p className="text-ui font-semibold text-white">参照药建议（源自本专区正式医保目录）</p>
              {comparator ? (
                <div className="rounded-card border border-accent bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-ui font-semibold text-white">当前选定参照药：{comparator.title}</span>
                    <Tag tone="accent">{comparator.status === "effective" ? "现行目录" : "已发布待生效"}</Tag>
                  </div>
                  <p className="mt-1 text-caption text-text-2">{comparator.detail}</p>
                  {comparator.quote && <p className="mt-1 text-caption text-text-2">限定范围：{comparator.quote}</p>}
                  <p className="mt-1 text-caption text-text-3">
                    {comparator.paymentStandard === "*" ? "支付标准未公开（谈判保密）" : comparator.paymentStandard ? `支付标准：${comparator.paymentStandard}` : "可直接在下方目录列表中点击「设为参照药」切换。"}
                  </p>
                </div>
              ) : (
                <p className="text-caption text-text-2">下方暂未召回目录条目，可通过筛选检索指定参照药。</p>
              )}
            </div>
          )}

          {step === "value" && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-ui font-semibold text-white">
                <Sparkles size={16} className="text-accent" aria-hidden="true" />
                准入价值四维挖掘（申报摘要标准框架）
              </div>
              <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-2">
                {[
                  { title: "临床价值（有效性 / 安全性）", desc: "对比选定参照药的关键 RCT 终点、指南推荐等级与不良反应改善证据。" },
                  { title: "经济性（CEA / BIA）", desc: "围绕年治疗费用与医保基金 3 年净增量，论证成本效果阈值区间。" },
                  { title: "创新性（机制 / 剂型 / 依从性）", desc: "明确靶点创新、给药频次优化或特殊人群填补空白的客观依据。" },
                  { title: "公平性（公共健康与可及性）", desc: "评估目标患病率、临床管理难度及医保基金可承受度。" },
                ].map(card => (
                  <div key={card.title} className="rounded-card bg-surface p-3">
                    <p className="text-ui font-semibold text-white">{card.title}</p>
                    <p className="mt-1 text-caption text-text-2">{card.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === "expert" && (
            <div className="space-y-2">
              <p className="text-ui font-semibold text-white">专家覆盖动作清单</p>
              <p className="text-caption text-text-2">外部 KOL 专家库数据源当前待接入；以下为综合组 / 专业组评审前标准覆盖动作：</p>
              <ul className="grid gap-2 text-caption text-text-2 [@container(min-width:40rem)]:grid-cols-2">
                <li className="rounded-card bg-surface p-2.5">1. 临床专业组：梳理核心适应证未满足需求与指南推荐证据</li>
                <li className="rounded-card bg-surface p-2.5">2. 药学与医保专家：核对参照药选择口径与剂型规格换算</li>
                <li className="rounded-card bg-surface p-2.5">3. 药物经济学专家：复核模型假设、效用值与敏感性分析</li>
                <li className="rounded-card bg-surface p-2.5">4. 学会/协会共识：准备学术进展与真实世界用药反馈材料</li>
              </ul>
            </div>
          )}

          {step === "submission" && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-ui font-semibold text-white">{pathway.label} · 必备申报材料清单</p>
                <span className="font-mono text-caption tabular-nums text-accent">
                  已完成 {pathway.requiredDocs.filter(doc => checkedSet.has(`${pathway.key}:${doc}`)).length}/{pathway.requiredDocs.length}
                </span>
              </div>
              <ul className="space-y-1.5">
                {pathway.requiredDocs.map(doc => {
                  const key = `${pathway.key}:${doc}`;
                  const checked = checkedSet.has(key);
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        aria-pressed={checked}
                        onClick={() => updateSaved(prev => {
                          const next = new Set(prev.checkedDocs);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return { ...prev, checkedDocs: [...next] };
                        })}
                        className="flex w-full items-center gap-2.5 rounded-card bg-surface px-3 py-2 text-left text-caption hover:bg-surface-2 focus-visible:outline-focus"
                      >
                        {checked
                          ? <CheckCircle2 size={16} className="shrink-0 text-accent" aria-hidden="true" />
                          : <Circle size={16} className="shrink-0 text-text-3" aria-hidden="true" />}
                        <span className={checked ? "line-through text-text-3" : "text-white"}>{doc}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {step === "pricing" && (
            <div className="space-y-3">
              <p className="text-ui font-semibold text-white">谈判报价与年治疗费用测算</p>
              <div className="grid gap-3 [@container(min-width:44rem)]:grid-cols-4">
                <Input
                  label="当前年治疗费（元）"
                  type="number"
                  value={saved.pricing.listAnnualCost}
                  onChange={event => updateSaved(prev => ({ ...prev, pricing: { ...prev.pricing, listAnnualCost: event.target.value } }))}
                />
                <Input
                  label="参照药年费（元）"
                  type="number"
                  value={saved.pricing.comparatorAnnualCost}
                  onChange={event => updateSaved(prev => ({ ...prev, pricing: { ...prev.pricing, comparatorAnnualCost: event.target.value } }))}
                />
                <Input
                  label="目标降幅（%）"
                  type="number"
                  value={saved.pricing.targetDiscountPct}
                  onChange={event => updateSaved(prev => ({ ...prev, pricing: { ...prev.pricing, targetDiscountPct: event.target.value } }))}
                />
                <Input
                  label="底线降幅（%）"
                  type="number"
                  value={saved.pricing.floorDiscountPct}
                  onChange={event => updateSaved(prev => ({ ...prev, pricing: { ...prev.pricing, floorDiscountPct: event.target.value } }))}
                />
              </div>
              <div className="grid gap-2 [@container(min-width:40rem)]:grid-cols-3">
                <div className="rounded-card bg-surface p-3">
                  <p className="text-caption text-text-3">目标谈判后年费</p>
                  <p className="mt-1 font-mono text-section font-semibold tabular-nums text-accent">
                    {pricingSummary.targetCost !== null ? `¥${pricingSummary.targetCost.toLocaleString("zh-CN")}` : "—"}
                  </p>
                </div>
                <div className="rounded-card bg-surface p-3">
                  <p className="text-caption text-text-3">底线报价年费</p>
                  <p className="mt-1 font-mono text-section font-semibold tabular-nums text-white">
                    {pricingSummary.floorCost !== null ? `¥${pricingSummary.floorCost.toLocaleString("zh-CN")}` : "—"}
                  </p>
                </div>
                <div className="rounded-card bg-surface p-3">
                  <p className="text-caption text-text-3">相对参照药比值</p>
                  <p className="mt-1 font-mono text-section font-semibold tabular-nums text-white">
                    {pricingSummary.ratioVsComp !== null ? `${pricingSummary.ratioVsComp}×` : "—"}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </Section>
    </Card>

    {/* Official National Reimbursement Directory Lookup (retained intact) */}
    <Card className="zone-core-filter-panel">{read.data && <p className="mb-3 text-caption text-text-2">查询范围 · {read.data.scopeTitle}</p>}
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault(); const next = draft.trim();
      if (page === 1 && next === query) read.reload();
      setQuery(next); setPage(1);
    }}>
      <div className="min-w-0 flex-1 basis-56"><Input label="筛选本专区目录" placeholder="按药品名称或支付条件筛选" maxLength={120} value={draft} onChange={event => setDraft(event.target.value)} /></div>
      <Button type="submit" loading={read.loading && Boolean(query)}><Search size={16} aria-hidden="true" />筛选</Button>
      {query && <Button variant="secondary" onClick={() => { setDraft(""); setQuery(""); setPage(1); }}>清除筛选</Button>}
    </form></Card>
    {Boolean(read.error) && <LoadError message="暂时无法读取医保准入资料" onRetry={read.reload} />}
    {!read.data && read.loading && <PendingFeedback stage="正在读取医保准入资料"><div aria-hidden="true" className="h-28 rounded-card bg-surface-2" /></PendingFeedback>}
    {directory && <Card className="zone-core-surface-card">
        <Section level="sub" title="正式目录条目" count={directory.total}>
          {!directory.limit && directory.total > directory.facts.length && <Note className="mb-2"
            result={["显示前 ", { n: directory.facts.length }, " 条，可按药品名称或支付条件筛选。"]} />}
          {directory.facts.length ? <List label="正式目录条目" divided>{directory.facts.map(fact => {
            const notice = safeWebHref(fact.catalogNoticeUrl);
            const isComparator = comparator?.id === fact.id;
            return <ListRow key={fact.id} title={fact.title} href={safeWebHref(fact.url) ?? undefined}
              meta={<div className="space-y-1 [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><Tag>{fact.status === "effective" ? "现行目录" : "已发布，待生效"}</Tag>
                  {fact.publishedOn && <span>目录发布 {fact.publishedOn}</span>}
                  {fact.effectiveFrom && <span>条目生效 {fact.effectiveFrom}</span>}
                </div>
                <p>{fact.detail}</p>
                {fact.quote && <p>目录限定范围原文 · {fact.quote}</p>}
                {fact.paymentStandard && <p>{fact.paymentStandard === "*" ? "支付标准未公开" : `支付标准 · ${fact.paymentStandard}`}</p>}
              </div>}
              actions={<div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant={isComparator ? "secondary" : "text"}
                  size="sm"
                  onClick={() => { updateSaved(prev => ({ ...prev, comparatorId: fact.id })); setStep("comparator"); }}
                >
                  {isComparator ? "已选参照药" : "设为参照药"}
                </Button>
                {notice && <a href={notice} target="_blank" rel="noopener noreferrer" className={buttonClasses({ variant: "text", size: "sm" })}>官方通知<ExternalLink size={16} aria-hidden="true" /></a>}
              </div>} />;
          })}</List>
            : directory.status === "unavailable" ? <LoadError message="正式目录暂时无法读取" onRetry={read.reload} />
            : directory.status === "unsupported" ? <EmptyState icon={ClipboardList} title="暂无可用的正式目录版本" />
            : <EmptyState icon={ClipboardList} title={query ? "未找到符合筛选条件的目录条目" : "当前专区暂无相关目录条目"} />}
          {directory.page !== undefined && pages > 1 && <div role="group" aria-label="医保准入资料分页" className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <span className="text-caption tabular-nums text-text-2">{currentPage} / {pages} 页</span>
            <Button variant="secondary" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</Button>
            <Button variant="secondary" size="sm" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}>下一页</Button>
          </div>}
        </Section>
      </Card>}
  </div>;
}
