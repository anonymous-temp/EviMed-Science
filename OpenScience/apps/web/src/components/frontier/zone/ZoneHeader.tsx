import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { Clock3, Stethoscope } from "lucide-react";
import { cn } from "@/lib/cn";
import { Disclosure } from "@/components/ui/Disclosure";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import { Tag } from "@/components/ui/Tag";
import { FEED_ZONE_NOTE, dateClock, feedDay } from "../frontierText";
import { itemsHref, zoneOwnerLine, zonePath, zoneSpecialties } from "./zoneText";

/** Link the whole label and value so the number can be read and opened as one fact. */
function CoverageCount({ label, value, unit = "", href }: { label: string; value: number; unit?: string; href?: string }) {
  const content = <>{label} <strong className={cn("text-ui font-semibold tabular-nums", href ? "text-link underline decoration-1 underline-offset-2 group-hover:decoration-2" : "text-text")}>{value}</strong>{unit && ` ${unit}`}</>;
  return href ? <Link to={href} aria-label={`${label} ${value} ${unit || "条"}，查看`}
    className="group inline-flex min-h-sm items-baseline gap-x-1.5 rounded-control px-1.5 py-1 text-caption text-text-2 hover:bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus coarse:min-h-11">
    {content}
  </Link> : <span className="inline-flex items-baseline gap-x-1.5 text-caption text-text-2">{content}</span>;
}

/**
 * Anatomy: keywords, scope and a single coverage line under the zone's page title.
 * Variants: reading views show scope and coverage; compact working views fold scope.
 * States: timestamp and card counts appear only when supplied; lifecycle notices stay visible.
 * Hit area: each linked count includes its time window; the scope disclosure has a native summary.
 * Keyboard: native links and disclosure retain keyboard access and visible focus.
 * Long content: keywords, scope and specialty names wrap; the scope uses a reading measure.
 * Theme: research identifiers use the research palette and interactive numbers use link ink.
 * Responsive: the coverage line wraps at each fact and the compact summary opens on its own row.
 * Verification: FrontierZonePage.test.tsx covers keyword, window, timestamp and archive semantics.
 */
export function ZoneHeader({ zone, path, cards, linked = true, compact = false }: {
  zone: ZoneDetail;
  path: string;
  cards: number;
  linked?: boolean;
  compact?: boolean;
}) {
  const owner = zoneOwnerLine(zone);
  const specialties = zoneSpecialties(zone);
  const taken = zone.countsAt ? dateClock(zone.countsAt) : "";
  const hasCounts = zone.counts.all > 0;
  const lastDay = feedDay(zone.lastItemAt);
  const facts: ReactNode[] = [
    ...(zone.lifecycle === "quiet" ? [<span key="quiet" className="tabular-nums">{lastDay ? `最近更新于 ${lastDay}` : "近期没有新动态"}</span>] : []),
    ...(specialties ? [<span key="specialty" className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-text-2"><Stethoscope size={16} aria-hidden="true" className="shrink-0 text-category-research" />{specialties}</span>] : []),
    ...(owner ? [<span key="owner">{owner}</span>] : []),
    ...(hasCounts ? [
      <CoverageCount key="week" label="近 7 天" value={zone.counts.week} href={linked ? itemsHref(path, { window: "7d" }) : undefined} />,
      <CoverageCount key="month" label="近 30 天" value={zone.counts.month} href={linked ? itemsHref(path, { window: "30d" }) : undefined} />,
      <CoverageCount key="all" label="全部" value={zone.counts.all} unit="条" href={linked ? itemsHref(path, { window: "all" }) : undefined} />,
    ] : []),
    ...(cards > 0 ? [<CoverageCount key="cards" label="证据卡片" value={cards} unit="张" href={linked ? `${path}?tab=cards` : undefined} />] : []),
    ...(taken ? [<span key="taken" className="inline-flex flex-wrap items-center gap-x-1.5 text-meta tabular-nums"><Clock3 size={16} aria-hidden="true" />截至 {taken}{FEED_ZONE_NOTE}</span>] : []),
  ];
  const scopeAndCoverage = (zone.scope || facts.length > 0) ? <div className="min-w-0 space-y-2.5">
    {zone.scope && <p data-prose="" className="max-w-measure-body text-ui leading-relaxed text-text-2">{zone.scope}</p>}
    {facts.length > 0 && <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control bg-home-rail px-3 py-1.5 text-caption text-text-3 sm:gap-x-3">
      {facts.map((fact, index) => <Fragment key={index}>
        {index > 0 && <span aria-hidden="true" className="text-border-strong">·</span>}
        {fact}
      </Fragment>)}
    </p>}
  </div> : null;
  return (
    <div className={cn("min-w-0 rounded-panel", !compact && "bg-surface p-4 sm:p-5")}>
      <div className="min-w-0 space-y-3">
      {zone.lifecycle === "archived" && <Archived zone={zone} lastDay={lastDay} />}
      {(zone.keywords.length > 0 || (compact && scopeAndCoverage)) && <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {zone.keywords.length > 0 && <ul aria-label="关键词" className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-1">
          {zone.keywords.map((keyword, index) => <Fragment key={`${index}:${keyword}`}>
            {index > 0 && <li aria-hidden="true" className="text-caption text-text-3">×</li>}
            <li className="min-w-0 max-w-full"><Tag className="h-auto min-h-tag max-w-full whitespace-normal break-words bg-category-research-soft px-2 text-category-research">{keyword}</Tag></li>
          </Fragment>)}
        </ul>}
        {compact && scopeAndCoverage && <Disclosure summary="专区范围与收录" className="min-w-0 open:basis-full"
          summaryClassName="w-fit px-1.5 text-caption text-text-2 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus coarse:min-h-11">
          {scopeAndCoverage}
        </Disclosure>}
      </div>}
      {!compact && scopeAndCoverage}
      </div>
    </div>
  );
}

/**
 * 「不再更新」: what an archived zone says before anything else (it stays readable at its address). Where a merge or a split archived
 * it, the zones that took over are links, so a bookmark, a notice or an old link leads on.
 */
function Archived({ zone, lastDay }: { zone: ZoneDetail; lastDay: string }) {
  return (
    <p className="flex max-w-measure-body flex-wrap items-baseline gap-x-1.5 gap-y-1 text-ui text-text-2">
      <span>这个专区不再更新{lastDay ? `，最后更新于 ${lastDay}` : ""}。</span>
      {zone.successors.length > 0 && (
        <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
          <span>现在请看：</span>
          {zone.successors.map((successor, index) => (
            <Fragment key={successor.id}>
              {index > 0 && <span aria-hidden="true">、</span>}
              <Link to={zonePath(successor)} className="rounded text-link underline decoration-1 underline-offset-2 hover:decoration-2">{successor.title}</Link>
            </Fragment>
          ))}
        </span>
      )}
    </p>
  );
}
