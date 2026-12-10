import { Link } from "react-router";
import { Award, CalendarDays, Coins, FileText, Users } from "lucide-react";
import { FRONTIER_CONGRESSES } from "@evimed/domain";
import { Tag } from "@/components/ui/Tag";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import type { ZoneProductProfile } from "@/lib/evidenceZoneWorkspaceClient";
import { congressDates, congressPath } from "../FrontierTrackView";
import { matchZoneCongresses } from "./zoneCongressHelper";
import { itemsHref } from "./zoneText";

/**
 * Extended 4 panels completing the 8-section Product 360° view:
 * ⑤ 准入评估摘要, ⑥ 价格与竞品价格 (with explicit gap note), ⑦ 联动学术会议, ⑧ 重点 KOL 与政策影响.
 */
export function ZoneProductExtendedPanels({
  selected,
  zone,
  path,
  from,
}: {
  selected: ZoneProductProfile;
  zone?: ZoneDetail;
  path: string;
  from: { to: string; label: string };
}) {
  const score = Math.min(
    96,
    40
      + selected.approvals.length * 14
      + selected.guidelines.length * 10
      + selected.reimbursement.length * 12
      + Math.min(18, selected.research.length * 4),
  );
  const congresses = zone ? matchZoneCongresses(zone, [], FRONTIER_CONGRESSES) : [];

  return (
    <section aria-label="产品 360° 准入扩展视角" className="grid gap-3 pt-1 [@container(min-width:44rem)]:grid-cols-2">
      <div className="zone-cockpit-wing rounded-panel p-3.5">
        <div className="flex items-center justify-between gap-2 border-b border-faint pb-2">
          <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white">
            <Award size={16} className="text-accent" aria-hidden="true" />准入评估摘要
          </span>
          <Tag tone="accent">{score} 分</Tag>
        </div>
        <p className="mt-2 text-caption leading-relaxed text-text-2">
          基于已核验的 {selected.approvals.length} 条审批、{selected.guidelines.length} 条指南、{selected.reimbursement.length} 条医保目录与 {selected.research.length} 项研究综合推演，各维度均可溯源至上方原始条目。
        </p>
      </div>

      <div className="zone-cockpit-wing rounded-panel p-3.5">
        <div className="flex items-center justify-between gap-2 border-b border-faint pb-2">
          <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white">
            <Coins size={16} className="text-accent" aria-hidden="true" />价格与竞品价格
          </span>
          <Tag>分省挂网价待接入</Tag>
        </div>
        <p className="mt-2 text-caption leading-relaxed text-text-2">
          {selected.reimbursement.length > 0
            ? `医保目录已收录 ${selected.reimbursement.length} 条相关支付条款（谈判保密价格以目录原文为准）；分省挂网价数据源当前待接入，可在「竞品分析」中维护竞品价格。`
            : "当前未检索到公开支付标准；分省挂网价与竞品挂网价格数据源待接入。"}
        </p>
      </div>

      <div className="zone-cockpit-wing rounded-panel p-3.5">
        <div className="flex items-center justify-between gap-2 border-b border-faint pb-2">
          <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white">
            <CalendarDays size={16} className="text-accent" aria-hidden="true" />联动学术会议
          </span>
          <span className="font-mono text-caption text-text-3">{zone ? `${congresses.length} 场` : "—"}</span>
        </div>
        {congresses.length > 0 ? (
          <ul className="mt-2 space-y-1.5 text-caption">
            {congresses.slice(0, 3).map((congress) => (
              <li key={congress.id} className="flex items-center justify-between gap-2">
                <Link to={congressPath(congress.id)} state={{ evidenceFrom: from }} className="truncate text-link hover:underline">
                  {congress.name_zh || congress.name_en}
                </Link>
                <span className="shrink-0 tabular-nums text-text-3">{congressDates(congress.start, congress.end)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-caption text-text-2">暂未匹配到近期关联学术会议，可在「学术会议动态」中按日期检索。</p>
        )}
      </div>

      <div className="zone-cockpit-wing rounded-panel p-3.5">
        <div className="flex items-center justify-between gap-2 border-b border-faint pb-2">
          <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white">
            <Users size={16} className="text-accent" aria-hidden="true" />重点 KOL 与政策影响
          </span>
          <Tag>KOL 专家库待接入</Tag>
        </div>
        <p className="mt-2 text-caption leading-relaxed text-text-2">
          重点 KOL 专家库数据源尚未接入（页面明确标注缺口）。相关医保与药监政策原文可一键前往本专区政策列表查看。
        </p>
        <div className="mt-2">
          <Link to={itemsHref(path, { role: "policy", window: "all" })} className="inline-flex items-center gap-1 text-caption text-link hover:underline">
            <FileText size={16} aria-hidden="true" />查看本专区政策动态
          </Link>
        </div>
      </div>
    </section>
  );
}
