import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { FRONTIER_CONGRESSES, FRONTIER_SPECIALTY_LABELS_ZH } from "@evimed/domain";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { List, ListRow } from "@/components/ui/ListRow";
import { MenuSelect } from "@/components/ui/MenuSelect";
import { Note } from "@/components/ui/Note";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { Section } from "@/components/ui/Section";
import { ShowMore } from "@/components/ui/ShowMore";
import { fetchZoneItems, type ZoneDetail } from "@/lib/evidenceTopicClient";
import { webErrorMessage } from "@/lib/apiClient";
import { congressDates, congressPath } from "../FrontierTrackView";
import { matchZoneCongresses } from "./zoneCongressHelper";
import { ZoneSourceWorkbench, type SourcePageRead } from "./ZoneSourceWorkbench";

type CongressWorkbenchProps = { zone: ZoneDetail; from: { to: string; label: string }; active?: boolean };
const conferenceRole = "conference";

/**
 * ⑦ 学术会议动态:
 * - Conference calendar matched by topic / specialty with date range & specialty filters
 * - Linked conference reports & abstracts from the current zone
 */
export function ZoneCongressWorkbench({ zone, from, active = true }: CongressWorkbenchProps) {
  const read = useEvidenceZoneData(`workspace-congress-reports:${zone.id}`,
    signal => fetchZoneItems(zone.id, { role: conferenceRole, window: "all", signal }), { sharedScope: "native-zones" });
  return <div className="space-y-6" hidden={!active}>
    <CongressCalendar key={zone.id} zone={zone} from={from} active={active} read={read} />
    <ZoneSourceWorkbench zoneId={zone.id} role={conferenceRole} from={from} active={active}
      defaultPage={read} sectionTitle="会议报道与摘要" />
  </div>;
}

function CongressCalendar({ zone, from, active, read }: CongressWorkbenchProps & { read: SourcePageRead }) {
  const [draft, setDraft] = useState({ start: "", end: "" });
  const [range, setRange] = useState({ start: "", end: "" });
  const [specialtyFilter, setSpecialtyFilter] = useState<string>("all");
  const [visible, setVisible] = useState(6);
  if (!active) return null;
  const invalid = Boolean(draft.start && draft.end && draft.start > draft.end);
  const specialties = new Map(zone.specialties.map(({ key, label }) => [key, label]));
  const congresses = matchZoneCongresses(zone, read.data?.items ?? [], FRONTIER_CONGRESSES);
  const specialtyOptions = [...new Set(congresses.map(item => item.specialty).filter((value): value is string => Boolean(value)))]
    .map(key => ({ value: key, label: specialties.get(key) || FRONTIER_SPECIALTY_LABELS_ZH[key] || key }));
  const filtered = congresses
    .filter(congress => (!range.start || congress.end >= range.start) && (!range.end || congress.start <= range.end))
    .filter(congress => specialtyFilter === "all" || congress.specialty === specialtyFilter)
    .sort((a, b) => a.start.localeCompare(b.start) || a.name_zh.localeCompare(b.name_zh));
  const clear = () => { setDraft({ start: "", end: "" }); setRange({ start: "", end: "" }); setSpecialtyFilter("all"); setVisible(6); };
  const error = webErrorMessage(read.error, { fallback: "关联会议暂时无法读取，请重试。" });
  return <Section title="会议日历">
      <div className="space-y-4">
        {congresses.length > 0 && <form aria-label="筛选会议日期" className="zone-core-filter-panel flex flex-wrap items-end gap-3 rounded-card p-4" onSubmit={event => { event.preventDefault(); if (!invalid) { setRange(draft); setVisible(6); } }}>
          {specialtyOptions.length > 1 && (
            <div className="min-w-0 flex-[1_1_10rem] [@container(min-width:36rem)]:flex-none">
              <MenuSelect
                label="领域筛选"
                value={specialtyFilter}
                options={[{ value: "all", label: "全部领域" }, ...specialtyOptions]}
                onChange={value => { setSpecialtyFilter(value); setVisible(6); }}
              />
            </div>
          )}
          <div className="min-w-0 flex-[1_1_9rem] [@container(min-width:36rem)]:flex-none"><Input label="开始日期" type="date" value={draft.start} onChange={event => setDraft(current => ({ ...current, start: event.target.value }))} /></div>
          <div className="min-w-0 flex-[1_1_9rem] [@container(min-width:36rem)]:flex-none"><Input label="结束日期" type="date" value={draft.end} min={draft.start || undefined} error={invalid ? "结束日期不能早于开始日期。" : undefined} onChange={event => setDraft(current => ({ ...current, end: event.target.value }))} /></div>
          <Button type="submit" variant="secondary" disabled={invalid}>筛选会议</Button>
          {(range.start || range.end || draft.start || draft.end || specialtyFilter !== "all") && <Button type="button" variant="text" onClick={clear}>清除日期</Button>}
        </form>}
        {!read.data ? read.error ? <LoadError message={error} onRetry={read.reload} /> : <PendingFeedback stage="正在读取关联会议"><div aria-hidden="true" className="h-32 rounded-card bg-surface-2" /></PendingFeedback> : <>
          {Boolean(read.error) && <Note tone="warn" action={<Button variant="text" size="sm" onClick={read.reload}>重试</Button>}>{error} 已保留可读取的会议。</Note>}
          {filtered.length ? <>
            <Card padding="p-3" className="zone-core-surface-card"><List label="本专区会议日历" divided>{filtered.slice(0, visible).map(congress => <ListRow key={congress.id}
              to={congressPath(congress.id)} state={{ evidenceFrom: from }} title={congress.name_zh || congress.name_en}
              meta={[congressDates(congress.start, congress.end), congress.abstracts_at && `摘要上线 ${congress.abstracts_at}`, congress.city, congress.specialty
                ? specialties.get(congress.specialty) || FRONTIER_SPECIALTY_LABELS_ZH[congress.specialty] : null].filter(Boolean).join(" · ")}
              actions={<a href={congress.source_url} target="_blank" rel="noopener noreferrer"
                className={buttonClasses({ variant: "text", size: "sm" })}>会议来源</a>} />)}</List></Card>
            <ShowMore remaining={Math.max(0, filtered.length - visible)} unit="场会议" onMore={() => setVisible(current => current + 6)} />
          </> : <EmptyState icon={CalendarDays} title={range.start || range.end || specialtyFilter !== "all" ? "这个筛选范围内没有会议" : "本专区暂无关联会议"}
            description="可以在下方检索本专题已收录的会议报道。"
            action={range.start || range.end || specialtyFilter !== "all" ? <Button variant="text" onClick={clear}>清除筛选</Button> : undefined} />}
        </>}
      </div>
  </Section>;
}
