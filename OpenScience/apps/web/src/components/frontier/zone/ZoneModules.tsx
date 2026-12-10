import { useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/cn";
import {
  ZONE_MODULE_LABELS,
  type ZoneDrugRow,
  type ZoneEventRow,
  type ZoneModule,
  type ZoneModuleKey,
  type ZoneProgress,
  type ZoneRole,
  type ZoneItemsWindow,
} from "@/lib/evidenceTopicClient";
import type { FrontierItem } from "@/lib/frontierClient";
import { List, ListRow } from "@/components/ui/ListRow";
import { Outline, useOutline } from "@/components/ui/Outline";
import { Section } from "@/components/ui/Section";
import { overviewParts } from "@/app/routes/FrontierTopicPage";
import { INLINE_ACTION, feedDay } from "../frontierText";
import { ZoneCardBlock } from "./ZoneCardBlock";
import { articlePath, eventPath, itemMeta, itemsHref } from "./zoneText";

export interface ZoneModulesProps {
  modules: readonly ZoneModule[];
  /** The zone's own address, which a 「查看全部」 narrows to a tab of. */
  path: string;
  /** Where an item or a card opened from here returns to. */
  from: { to: string; label: string };
  /** Analytical workspaces available from the overview, following the lead evidence. */
  navigation?: ReactNode;
}

const OVERVIEW_ORDER: readonly ZoneModuleKey[] = [
  "progress", "key-updates", "cards", "approved-drugs", "guidelines", "key-studies", "trials", "safety", "policy", "congress", "industry", "multi-source", "latest",
];
const FULL_WIDTH_MODULES = new Set<ZoneModuleKey>(["key-updates", "cards", "approved-drugs", "latest"]);

/**
 * Anatomy: one lead brief, workspace navigation, then the sources and records behind the theme.
 * Variants: a dated list leads when a written brief is absent. Secondary sections share one editorial grid.
 * States: the caller owns reads; empty modules stay absent and readable results remain mounted.
 * Hit area: title/source links and each module's existing filtered-list destination.
 * Keyboard: shared contents disclosure and native reader links.
 * Long content: full titles wrap; linked lists preview three records, complete lists stay intact.
 * Theme: a research-coloured edge identifies the lead brief; rounded white panels separate the source collections.
 * Responsive: paired compact sections only when the reading column itself is wide enough.
 * Verification: FrontierZonePage.test.tsx covers ordering, navigation, sources and status separation.
 */
export function ZoneModules({ modules, path, from, navigation }: ZoneModulesProps) {
  const body = useRef<HTMLDivElement>(null);
  const ordered = [...modules].sort((a, b) => OVERVIEW_ORDER.indexOf(a.key) - OVERVIEW_ORDER.indexOf(b.key));
  const first = ordered[0];
  const lead = first?.key === "progress" || first?.key === "key-updates" ? first : null;
  const secondary = lead ? ordered.slice(1) : ordered;
  const { entries, active, select } = useOutline(body, { idPrefix: "zone", refresh: [modules], skip: "li, nav, [data-zone-navigation]" });
  return (
    <div ref={body} className="min-w-0 space-y-6 [container-type:inline-size]">
      {lead && <div className={cn("rounded-panel p-4 sm:p-6", lead.key === "progress" ? "relative overflow-hidden border border-faint bg-surface before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-category-research" : "bg-surface")}>
        <ModuleView module={lead} path={path} from={from} />
      </div>}
      {navigation && <div data-zone-navigation="">{navigation}</div>}
      {secondary.length > 0 && <div className="space-y-5">
        {entries.length > 2 && <Outline label="内容导航" layout="folded" entries={entries} active={active} onSelect={select} />}
        <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-6 [@container(min-width:43rem)]:grid-cols-2">
          {secondary.map((module) => (
            <div key={module.key} className={cn("min-w-0 rounded-panel bg-surface p-4 sm:p-5", FULL_WIDTH_MODULES.has(module.key) && "col-span-full")}>
              <ModuleView module={module} path={path} from={from} />
            </div>
          ))}
        </div>
      </div>}
    </div>
  );
}

/** 「查看全部 ›」: the heading's far end, a text link to the 动态 tab narrowed to what the module holds. */
function SeeAll({ path, role, window, label = "查看全部 ›" }: { path: string; role: ZoneRole | null; window: ZoneItemsWindow; label?: string }) {
  return <Link to={itemsHref(path, { role, window })} className={cn(INLINE_ACTION, "-mr-1.5 px-1.5 text-text-3 hover:text-text")}>{label}</Link>;
}

function ModuleView({ module, path, from }: { module: ZoneModule; path: string; from: ZoneModulesProps["from"] }): ReactNode {
  const title = ZONE_MODULE_LABELS[module.key];
  switch (module.key) {
    case "progress":
      return <ProgressModule title={title} progress={module.progress} from={from} />;
    case "cards":
      return module.cards.length === 0 ? null : (
        <Section title={title} toolbar={module.total > module.cards.length ? <Link to={`${path}?tab=cards`} className={cn(INLINE_ACTION, "-mr-1.5 px-1.5 text-text-3 hover:text-text")}>查看全部 ›</Link> : undefined}>
          <ul aria-label={title} className="space-y-3">{module.cards.map((card) => <ZoneCardBlock key={`${card.provider}:${card.id}`} card={card} from={from} />)}</ul>
        </Section>
      );
    case "approved-drugs":
      return module.rows.length === 0 ? null : <Section title="获批与研究信息"><ApprovedDrugs rows={module.rows} path={path} from={from} /></Section>;
    case "multi-source":
      return module.events.length === 0 ? null : <Section title={title}><MultiSource events={module.events} from={from} /></Section>;
    default:
      return module.items.length === 0 ? null : (
        <Section title={title} toolbar={module.more ? <SeeAll path={path} role={module.more.role} window={module.more.window} label={module.key === "latest" ? "查看全部动态 ›" : undefined} /> : undefined}>
          <ItemRows label={title} items={module.more ? module.items.slice(0, 3) : module.items} dated={module.key === "key-updates"} from={from} />
        </Section>
      );
  }
}

/* ------------------------------------------------------------------ progress */

/** 「截至 10月29日」: when the 最新进展 was written, in Beijing time. */
function writtenOn(progress: Pick<ZoneProgress, "at">): string {
  const day = feedDay(progress.at);
  return day ? `截至 ${day}` : "";
}

/**
 * 「最新进展」: three to five sentences of what is new, written only from the zone's own items, each fact marked with the item it came
 * from — the mark a small link to that item's reading page, named by the item's title for a screen reader. No "AI" in the heading: its
 * credit is the marks, not a label (plan 6.3).
 */
function ProgressModule({ title, progress, from }: { title: string; progress: ZoneProgress; from: ZoneModulesProps["from"] }) {
  const parts = overviewParts(progress.text, progress.refs);
  const written = writtenOn(progress);
  return (
    <Section title={title} headingClassName="text-category-research" toolbar={written ? <time dateTime={progress.at} className="text-caption tabular-nums text-text-2">{written}</time> : undefined}>
      <p data-prose="" className="whitespace-pre-line break-words text-reading leading-7 text-text sm:leading-8">
        {parts.map((part, index) => (typeof part === "string" ? part : (
          <sup key={index} className="text-caption leading-none">
            <Link to={articlePath(part.itemId)} state={{ evidenceFrom: from }} aria-label={part.title}
              className="rounded px-px leading-none tabular-nums text-link hover:underline">[{part.n}]</Link>
          </sup>
        )))}
      </p>
    </Section>
  );
}

/* --------------------------------------------------------------------- items */

/**
 * Compact rows, not the feed's cards (the overview has to stay scannable): the title is the reader's link, the one line under it says
 * who, when and what kind. A key update leads with its day, which is the point of that module.
 */
function ItemRows({ label, items, dated, from }: { label: string; items: readonly FrontierItem[]; dated: boolean; from: ZoneModulesProps["from"] }) {
  return (
    <List label={label}>
      {items.map((item) => (
        <ListRow key={item.id} to={articlePath(item.id)} state={{ evidenceFrom: from }} title={<span data-prose="" className={dated ? "font-semibold" : undefined}>{item.title}</span>}
          leading={dated ? <span className="w-16 whitespace-nowrap pt-0.5 text-caption font-normal tabular-nums text-category-research">{feedDay(item.timelineAt)}</span> : undefined}
          meta={dated ? [item.source.name, item.genreLabel].filter(Boolean).join(" · ") : itemMeta(item)} />
      ))}
    </List>
  );
}

/* --------------------------------------------------------------------- drugs */

/**
 * Approval facts and study sources are independent. An absent approval is unknown, never a negative decision or research approval.
 */
function ApprovedDrugs({ rows, path, from }: { rows: readonly ZoneDrugRow[]; path: string; from: ZoneModulesProps["from"] }) {
  return (
    <List label="药物获批与研究信息" divided>
      {rows.map((row) => {
        const approval = row.approval && [row.approval.agency, row.approval.date ? feedDay(row.approval.date) : null, row.approval.kind].filter(Boolean).join(" · ");
        return <li key={row.key ?? row.label} className="min-w-0 space-y-2 py-4 [overflow-wrap:anywhere]">
          <h3 className="text-ui font-semibold text-text">{row.label}</h3>
          <dl className="grid min-w-0 gap-2 text-ui [@container(min-width:43rem)]:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-caption text-text-3">获批依据</dt>
              <dd>{row.approval ? row.approval.itemId
                ? <Link to={articlePath(row.approval.itemId)} state={{ evidenceFrom: from }} className="rounded text-link hover:underline">{approval}</Link>
                : approval : <span className="text-text-3">当前未取得</span>}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-text-3">研究用途</dt>
              <dd>{row.study
                ? <Link to={articlePath(row.study.itemId)} state={{ evidenceFrom: from }} className="rounded text-link hover:underline">{row.study.title}</Link>
                : <span className="text-text-3">当前未取得</span>}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-text-3">近 30 天</dt>
              <dd>{row.count30 > 0
                ? <Link to={itemsHref(path, { q: row.label, window: "30d" })} className="rounded text-link hover:underline">{row.count30} 条</Link>
                : <span className="text-text-3">0</span>}</dd>
            </div>
          </dl>
        </li>;
      })}
    </List>
  );
}

/* -------------------------------------------------------------- multi-source */

/** 「3 家机构报道 · 含一手材料」: the same thing reported by several institutions; a row opens the event with all of them. */
function MultiSource({ events, from }: { events: readonly ZoneEventRow[]; from: ZoneModulesProps["from"] }) {
  return (
    <List label="多方报道">
      {events.map((event) => (
        <ListRow key={event.eventId} to={eventPath(event.eventId)} state={{ evidenceFrom: from }} title={<span data-prose="">{event.title}</span>}
          meta={[`${event.reports} 家机构报道`, event.hasPrimary ? "含一手材料" : null].filter(Boolean).join(" · ")} />
      ))}
    </List>
  );
}
