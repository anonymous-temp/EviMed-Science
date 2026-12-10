import { ShowMore, useShowMore } from "@/components/ui/ShowMore";
import { List } from "@/components/ui/ListRow";
import type { ZoneProductProfile } from "@/lib/evidenceZoneWorkspaceClient";
import { ZoneProductFactRow } from "./ZoneProductFactRow";
import { PRODUCT_DIMENSIONS } from "./zoneProductDimensions";

/** Compare calendar dates at their supplied precision, including year-only PubMed dates. */
function calendarDate(date: string | null) {
  return /^(\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?)(?=$|[T\s])/.exec(date?.trim() ?? "")?.[1] ?? "";
}

/**
 * Anatomy: Year headings and shared lists of source-linked product records.
 * Variants: Dated records followed by records with unknown dates.
 * States: Supplied entries, explicit empty message and incremental reveal.
 * Hit area: Existing fact links, disclosures and ShowMore.
 * Keyboard: Native links and disclosure controls remain in source order.
 * Long content: Fact rows wrap while retaining dates and provenance.
 * Theme: Shared list dividers and restrained research-category year markers.
 * Responsive: Year markers sit beside the list only in a sufficiently wide container.
 * Verification: ZoneCoreWorkspace tests cover timeline ordering and incremental reveal.
 */
export function ZoneProductTimeline({ profile, from }: {
  profile: ZoneProductProfile;
  from: { to: string; label: string };
}) {
  const entries = PRODUCT_DIMENSIONS.flatMap(dimension => profile[dimension.key].map(fact => ({
    dimension, fact, date: calendarDate(fact.date),
  })));
  // ISO prefixes sort chronologically. Stable ties keep each source's order;
  // an empty prefix puts undated records after every dated record.
  entries.sort((left, right) => right.date.localeCompare(left.date));
  const { visible, remaining, more } = useShowMore(entries, { first: 8, step: 12, resetKey: profile.id });
  const years = new Map<string, typeof entries>();
  for (const entry of visible) {
    const year = entry.date.slice(0, 4);
    const group = years.get(year);
    if (group) group.push(entry);
    else years.set(year, [entry]);
  }

  if (!entries.length) return <p className="rounded-control bg-home-rail px-4 py-5 text-ui text-text-2">当前没有可展示的时间线记录。</p>;
  return <section aria-label="产品证据时间线" className="min-w-0 space-y-4">
    {[...years].map(([year, group]) => {
      const label = year ? `${year} 年` : "未确定日期";
      return <section key={year} aria-label={label}
        className="grid min-w-0 gap-1 border-t border-border pt-3 [@container(min-width:36rem)]:grid-cols-[5.5rem_minmax(0,1fr)] [@container(min-width:36rem)]:gap-4">
        <h4 className="flex items-baseline gap-1.5 text-body font-semibold leading-normal tabular-nums text-category-research [@container(min-width:36rem)]:pt-4">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current" />{label}
        </h4>
        <List label={label} divided className="min-w-0 [@container(min-width:36rem)]:border-l [@container(min-width:36rem)]:border-border [@container(min-width:36rem)]:pl-4">
          {group.map(({ dimension, fact }) => <ZoneProductFactRow key={`${dimension.key}:${fact.id}`}
            fact={fact} from={from} dimension={dimension} />)}
        </List>
      </section>;
    })}
    <ShowMore remaining={remaining} onMore={more} unit="条" />
  </section>;
}
