import { useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { ExternalLink, Files, Star } from "lucide-react";
import { frontierIdentifierLeads } from "@evimed/domain";
import { fetchZoneItems, ZONE_ROLES, ZONE_ROLE_LABELS, type ZoneItemsPage, type ZoneRole, type ZoneItemsWindow } from "@/lib/evidenceTopicClient";
import { safeLink, starFrontierItem, unstarFrontierItem, type FrontierItem } from "@/lib/frontierClient";
import { webErrorMessage } from "@/lib/apiClient";
import { useEvidenceZoneData } from "@/components/evidence-zone/useEvidenceZoneData";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Toolbar, type ToolbarFilter } from "@/components/ui/Toolbar";
import { Input } from "@/components/ui/Input";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { Section } from "@/components/ui/Section";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { useEvidenceScope } from "../useEvidenceScope";
import { articlePath } from "./zoneText";

export type SourcePageRead = Pick<ReturnType<typeof useEvidenceZoneData<ZoneItemsPage>>, "data" | "error" | "reload">;
type ZoneSourceWorkbenchProps = {
  zoneId: string; role: ZoneRole | null; from: { to: string; label: string };
  active?: boolean; defaultPage?: SourcePageRead; sectionTitle?: string;
};
const sourceLinkClass = "rounded text-link underline underline-offset-2 focus-visible:outline-focus";

function ConferenceIdentifiers({ item }: { item: FrontierItem }) {
  const { doi, pmid, registryIds } = item;
  const links = frontierIdentifierLeads({ doi, pmid, registryIds }, { limit: registryIds.length + 2 });
  const linkedIds = new Set(links.map(link => link.id.toUpperCase()));
  const otherRegistrations = [...new Set(registryIds)].filter(id => !linkedIds.has(id.toUpperCase()));
  if (!links.length && !otherRegistrations.length) return null;
  return <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 break-all">
    <span>报道所列标识</span>
    {links.map(({ kind, id, url }) => <a key={url} href={url} target="_blank" rel="noopener noreferrer" className={sourceLinkClass}>
      {kind === "nct" ? id : `${kind.toUpperCase()} ${id}`}
    </a>)}
    {otherRegistrations.map(id => <span key={id}>注册号 {id}</span>)}
  </div>;
}

function SourceRecordMeta({ item, role }: { item: FrontierItem; role: ZoneRole | null }) {
  const showSource = role === "policy" || role === "conference";
  const url = showSource ? safeLink(item.url) : null;
  return <div className="space-y-2">
    <p>{showSource && "收录来源 "}{item.source.name} · {item.publishedAt ? `来源发布日期 ${item.publishedAt.slice(0, 10)}` : "来源未注明发布日期"}{item.evidenceTypeLabel && ` · ${item.evidenceTypeLabel}`}</p>
    {item.summary && <p className="text-text-2">{item.summary}</p>}
    {role === "conference" && <ConferenceIdentifiers item={item} />}
    {url && <a href={url} target="_blank" rel="noopener noreferrer" className={sourceLinkClass}>查看来源原文<ExternalLink className="ml-1 inline" size={16} aria-hidden="true" /></a>}
  </div>;
}

/**
 * Anatomy: source-role and publication-window filters, explicit search, paged records and saved-item controls.
 * Variants: product source profile, policies, or conference reports using the same zone memberships.
 * States: loading, retained result with retry, empty filters, paging and per-record save failure.
 * Hit area: shared rounded chips, buttons and whole-row reader links.
 * Keyboard: native form submission and links; save buttons do not activate the reader.
 * Long content: source summaries and metadata wrap; titles stay readable.
 * Theme: existing shared semantic surfaces and type; no analytical completion badge.
 * Responsive: wrapping toolbar and stacked source rows; no additional fixed sidebar.
 * Verification: source workbench tests, typecheck and authenticated browser walks.
 */
export function ZoneSourceWorkbench(props: ZoneSourceWorkbenchProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <SourceWorkspace key={`${generation}:${props.zoneId}:${props.role ?? "all"}`} {...props} generation={generation} />;
}

function SourceWorkspace({ zoneId, role: initialRole, from, generation, active = true, defaultPage, sectionTitle }: ZoneSourceWorkbenchProps & { generation: number }) {
  const [role, setRole] = useState<ZoneRole | null>(initialRole);
  const [window, setWindow] = useState<ZoneItemsWindow>("all");
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const providedPage = window === "all" && !q && !cursor && role === initialRole ? defaultPage : undefined;
  const requestedPage = useEvidenceZoneData(`workspace-sources:${zoneId}:${role ?? "all"}:${window}:${q}:${cursor ?? "first"}`,
    signal => fetchZoneItems(zoneId, { role, window, q, cursor, signal }), { sharedScope: "native-zones", enabled: !providedPage });
  const read = providedPage ?? requestedPage;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const capture = useEvidenceScope(`${generation}:${zoneId}:${initialRole ?? "all"}`);
  if (!active) return null;
  async function toggle(item: FrontierItem) {
    if (saving !== null || generation !== sessionGeneration()) return;
    const current = capture();
    const activeScope = () => current() && generation === sessionGeneration();
    const starred = saved[item.id] ?? item.state.starred;
    setSaving(item.id); setSaveError(null);
    try {
      await (starred ? unstarFrontierItem(item.id) : starFrontierItem(item.id));
      if (activeScope()) setSaved(previous => ({ ...previous, [item.id]: !starred }));
    } catch (error) {
      if (activeScope()) setSaveError(webErrorMessage(error, { fallback: "收藏未成功，请重试。" }));
    } finally { if (activeScope()) setSaving(null); }
  }
  const error = webErrorMessage(read.error, { fallback: "资料暂时无法读取，请重试。" });
  const content = <div className="space-y-4">
    <Card className="zone-core-filter-panel">
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); setCursors([]); setQ(draft.trim()); }}>
        <div className="min-w-0 flex-1"><Input label="检索本专题已收录资料" value={draft} onChange={event => setDraft(event.target.value)} maxLength={200} placeholder="产品、适应证、机构或政策关键词" /></div>
        <Button type="submit">检索</Button>
      </form>
      <div className="mt-4"><Toolbar label="专题资料筛选" filters={[
        ...(!initialRole ? [{ kind: "chips", label: "资料维度", value: role ?? "all", onChange: (value: string) => { setRole(value === "all" ? null : value as ZoneRole); setCursors([]); }, options: [
          { value: "all", label: "全部资料" }, ...ZONE_ROLES.map(value => ({ value, label: ZONE_ROLE_LABELS[value], count: read.data?.roleCounts[value] })),
        ] } satisfies ToolbarFilter] : []),
        { kind: "chips", label: "收录时间", value: window, onChange: value => { setWindow(value as ZoneItemsWindow); setCursors([]); }, options: [
          { value: "all", label: "全部收录" }, { value: "30d", label: "近 30 天收录" }, { value: "90d", label: "近 90 天收录" },
        ] },
      ]} /></div>
    </Card>
    {saveError && <Note tone="warn" action={<Button variant="text" size="sm" onClick={() => setSaveError(null)}>关闭提示</Button>}>{saveError}</Note>}
    {!read.data ? read.error ? <LoadError message={error} onRetry={read.reload} /> : <PendingFeedback stage="正在读取专题资料"><div aria-hidden="true" className="h-40 rounded-card bg-surface-2" /></PendingFeedback> : <>
      {Boolean(read.error) && <Note tone="warn" action={<Button variant="text" size="sm" onClick={read.reload}>重试</Button>}>{error}</Note>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-ui text-text-2">{role ? ZONE_ROLE_LABELS[role] : "专题资料"} · {read.data.total ?? read.data.items.length} 条收录 · 第 {cursors.length + 1} 页</span>
        <Link className={buttonClasses({ variant: "text", size: "sm" })} to="/app/frontier?view=all&starred=1">查看我的收藏</Link>
      </div>
      {read.data.items.length ? <Card padding="p-3" className="zone-core-surface-card"><List label="专题来源资料" divided>{read.data.items.map(item => <ListRow key={item.id}
        to={articlePath(item.id)} state={{ evidenceFrom: from }} title={item.title}
        meta={<SourceRecordMeta item={item} role={role} />}
        actions={<Button variant="text" size="sm" disabled={saving !== null} aria-pressed={saved[item.id] ?? item.state.starred} className={(saved[item.id] ?? item.state.starred) ? "text-accent [&_svg]:fill-current" : undefined} onClick={() => void toggle(item)}><Star size={16} aria-hidden="true" />{(saved[item.id] ?? item.state.starred) ? "已收藏" : "收藏"}</Button>} />)}</List></Card>
        : <EmptyState icon={Files} title="当前条件下没有收录资料" description="可调整关键词或时间范围；没有收录不代表没有相关研究或政策。" action={<Button variant="text" onClick={() => { setDraft(""); setQ(""); setWindow("all"); setCursors([]); }}>清除检索条件</Button>} />}
      <div className="flex justify-end gap-2"><Button variant="secondary" disabled={!cursors.length} onClick={() => setCursors(previous => previous.slice(0, -1))}>上一页</Button><Button variant="secondary" disabled={!read.data.nextCursor} onClick={() => { const next = read.data?.nextCursor; if (next) setCursors(previous => [...previous, next]); }}>下一页</Button></div>
    </>}
  </div>;
  return sectionTitle ? <Section title={sectionTitle}>{content}</Section> : content;
}
