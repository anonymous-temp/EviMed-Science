import type { ReactNode } from "react";
import { ArrowLeft, BookOpen, Stethoscope, Tags } from "lucide-react";
import { Link } from "react-router";
import { PLATFORM_ZONE_CATALOGUE, directoryEntriesForZone, type PlatformZoneDirectoryEntry } from "@/components/frontier/platformZoneCatalogue";
import type { ZoneSummary } from "@/lib/evidenceTopicClient";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { Section } from "@/components/ui/Section";
import { Tag } from "@/components/ui/Tag";
import { EmptyState } from "@/components/cards/EmptyState";

export const CATALOGUE_KINDS = [
  { value: "specialty", label: "临床专科" },
  { value: "discipline", label: "学科" },
  { value: "disease", label: "疾病" },
  { value: "extension", label: "平台扩展" },
] as const;
export type CatalogueKind = PlatformZoneDirectoryEntry["kind"];

/**
 * Anatomy: one classification's nodes, then a selected node's existing topic zones.
 * Variants: clinical subjects, disciplines, disease themes and explicit platform extensions.
 * States: curated entries may have no zones; unverified disease codes remain pending.
 * Hit area: shared node rows, parent navigation and source links.
 * Keyboard: native links/buttons retain ordinary document order.
 * Long content: node names and scope wrap; no artificial empty zones are created.
 * Theme: shared neutral cards and rounded rows; no independent palette.
 * Responsive: one column with the caller's adaptive zone grid.
 * Verification: platform directory tests cover cross-catalogue identity and source metadata.
 */
export function PlatformZoneCatalogueBrowser<T extends Pick<ZoneSummary, "id" | "title" | "keywords" | "specialties">>({ kind, selected, showUnmapped = false, query, zones, onSelect, renderZones }: {
  kind: CatalogueKind;
  selected: PlatformZoneDirectoryEntry | undefined;
  showUnmapped?: boolean;
  query: string;
  zones: readonly T[];
  onSelect: (id: string) => void;
  renderZones: (zones: T[]) => ReactNode;
}) {
  const label = CATALOGUE_KINDS.find(item => item.value === kind)!.label;
  const associated = (id: string) => zones.filter(zone => directoryEntriesForZone(zone).some(match => match.entry.id === id));
  const search = query.trim().toLocaleLowerCase();
  const allEntries = PLATFORM_ZONE_CATALOGUE.filter(entry => entry.kind === kind);
  const unmapped = zones.filter(zone => !directoryEntriesForZone(zone).some(match => match.entry.kind === kind));
  const visibleUnmapped = unmapped.filter(zone => !search || `${zone.title} ${zone.keywords.join(" ")}`.toLocaleLowerCase().includes(search));
  const entries = PLATFORM_ZONE_CATALOGUE.filter(entry => entry.kind === kind && (!search || `${entry.name} ${entry.code ?? ""}`.toLocaleLowerCase().includes(search) || associated(entry.id).some(zone => `${zone.title} ${zone.keywords.join(" ")}`.toLocaleLowerCase().includes(search))));
  const source = PLATFORM_ZONE_CATALOGUE.find(entry => entry.kind === kind)!;
  const Icon = kind === "specialty" ? Stethoscope : kind === "discipline" ? BookOpen : Tags;
  if (!selected && !showUnmapped) return <Section title={label} count={`已整理 ${allEntries.length} 个条目`}>
    <Note className="mb-3" result={["已关联 ", { n: `${zones.length - unmapped.length} / ${zones.length}` }, " 个专区；未关联 ", { n: unmapped.length, onOpen: () => onSelect("unmapped"), label: `查看 ${unmapped.length} 个未关联专区` }, " 个。当前为现有专区相关条目，完整目录仍在补充。"]} />
    <Card><List label={`${label}目录`} divided>{entries.map(entry => <ListRow key={entry.id} title={entry.name} onOpen={() => onSelect(entry.id)}
      leading={<Icon size={20} aria-hidden="true" className="text-text-3" />}
      meta={entry.code ?? (entry.kind === "extension" ? "平台扩展" : "代码待核对")}
      trailing={<Tag>{associated(entry.id).length} 个专区</Tag>} />)}
      {visibleUnmapped.length > 0 && <ListRow title="未关联到此目录的专区" onOpen={() => onSelect("unmapped")} leading={<Tags size={20} aria-hidden="true" className="text-text-3" />} meta="保留原专区与内容，待补充目录关系" trailing={<Tag>{visibleUnmapped.length} 个专区</Tag>} />}
      </List>
      {!entries.length && !visibleUnmapped.length && <EmptyState title="没有符合条件的目录条目" />}
    </Card>
    <Note className="mt-3" action={<a className="rounded text-link underline underline-offset-4" href={source.sourceUrl} target="_blank" rel="noreferrer">标准依据</a>}>{source.version}</Note>
  </Section>;
  if (showUnmapped || !selected) return <div className="space-y-6">
    <Card><div className="space-y-3">
      <Button variant="text" size="sm" onClick={() => onSelect("")}><ArrowLeft size={16} aria-hidden="true" />{label}目录</Button>
      <h2 className="text-section font-semibold">未关联到此目录的专区</h2>
      <Note result={["共 ", { n: unmapped.length }, ` 个专区尚未建立与${label}目录的对应关系，仍可打开原专区、关注并查看内容。`]} />
    </div></Card>
    <Section title="待关联专题" count={`${visibleUnmapped.length} / ${zones.length} 个专区`}>
      {visibleUnmapped.length ? renderZones(visibleUnmapped) : <EmptyState title="没有待关联的专区" />}
    </Section>
  </div>;
  const matches = associated(selected.id).filter(zone => !search || `${selected.name} ${selected.code ?? ""} ${zone.title} ${zone.keywords.join(" ")}`.toLocaleLowerCase().includes(search));
  return <div className="space-y-6">
    <Card>
      <div className="space-y-3">
        <Button variant="text" size="sm" onClick={() => onSelect("")}><ArrowLeft size={16} aria-hidden="true" />{label}目录</Button>
        <h2 className="text-section font-semibold">{selected.name}</h2>
        <div className="flex flex-wrap items-center gap-2 text-caption text-text-3"><Tag>{selected.code ?? (selected.kind === "extension" ? "平台扩展" : "代码待核对")}</Tag><span>{selected.version}</span></div>
        <Note action={<a className="rounded text-link underline underline-offset-4" href={selected.sourceUrl} target="_blank" rel="noreferrer">查看标准依据</a>}>{selected.note}</Note>
      </div>
    </Card>
    <Section title="关联专题" count={`${matches.length} / ${zones.length} 个专区`} toolbar={<Tag>目录关联</Tag>}>
      {matches.length ? renderZones(matches) : <EmptyState title="暂无关联专题" action={<Link className="rounded text-link underline underline-offset-4" to={`/app/frontier?view=all&q=${encodeURIComponent(selected.name)}`}>检索相关动态</Link>} />}
    </Section>
  </div>;
}
