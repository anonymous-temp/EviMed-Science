import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { BookOpen, Copy, Download, FileText, Sparkles } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input, Textarea } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Section } from "@/components/ui/Section";
import { List, ListRow } from "@/components/ui/ListRow";
import { EmptyState } from "@/components/cards/EmptyState";
import { downloadInlineArtifact } from "@/lib/artifactFile";
import { formatDateTime } from "@/lib/format";
import { webErrorMessage } from "@/lib/apiClient";
import { sessionGeneration, subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import { createZonePackage, draftZonePackageField, fetchZonePackage, fetchZonePackageMaterials, fetchZonePackages, zonePackageCardKey, type ZonePackageResult } from "@/lib/evidenceZonePackageClient";
import { useEvidenceScope } from "@/components/frontier/useEvidenceScope";
import { EvidenceZoneError, EvidenceZoneSkeleton } from "./EvidenceZoneStates";
import { invalidateEvidenceZoneData, useEvidenceZoneData } from "./useEvidenceZoneData";

const CACHE = "zone-evidence-packages";

/**
 * Anatomy: explicit purpose and material selection, persisted versions and downloadable summary snapshot.
 * Variants: embedded in any authorized native zone; news and supplier cards keep their own identities.
 * States: independent collection/history failures, guarded creation and retained readable versions.
 * Hit area: labelled checkboxes and shared buttons; all row hover surfaces remain rounded.
 * Keyboard: native form and list controls; no automatic selection or inferred inclusion.
 * Long content: wrapping titles and collapsible summaries; source originals are not copied.
 * Theme: existing semantic tokens and primitives.
 * Responsive: text fields stack when narrow; material choices share the page scroll.
 * Verification: ZonePackageWorkbench.test.tsx covers selections, versions, errors and session isolation.
 */
type PackageWorkbenchProps = { zoneId: string; active?: boolean };

export function ZonePackageWorkbench({ zoneId, active = true }: PackageWorkbenchProps) {
  const generation = useSyncExternalStore(subscribeSessionBoundary, sessionGeneration, sessionGeneration);
  return <Workbench key={`${generation}:${zoneId}`} zoneId={zoneId} active={active} />;
}

function Workbench({ zoneId, active }: PackageWorkbenchProps) {
  const materials = useEvidenceZoneData(`materials:${zoneId}`, signal => fetchZonePackageMaterials(zoneId, signal), { sharedScope: CACHE });
  const history = useEvidenceZoneData(`history:${zoneId}`, signal => fetchZonePackages(zoneId, signal), { sharedScope: CACHE });
  const [purpose, setPurpose] = useState("");
  const [scope, setScope] = useState("");
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [cardIds, setCardIds] = useState<string[]>([]);
  const [materialType, setMaterialType] = useState<"items" | "cards">("items");
  const [visibleItems, setVisibleItems] = useState(8);
  const [visibleCards, setVisibleCards] = useState(8);
  const [materialQuery, setMaterialQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [created, setCreated] = useState<ZonePackageResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState<{ purpose: boolean; scope: boolean }>({ purpose: false, scope: false });
  const [draftError, setDraftError] = useState<{ field: "purpose" | "scope"; reason: unknown }>();
  const [draftNotice, setDraftNotice] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [materialAttempted, setMaterialAttempted] = useState(false);
  const [error, setError] = useState<unknown>();
  const writing = useRef(false);
  const draftRequests = useRef<{ purpose?: AbortController; scope?: AbortController }>({});
  const edits = useRef({ purpose: 0, scope: 0 });
  const selectionKey = useRef("");
  const purposeId = useId();
  const scopeId = useId();
  useEffect(() => () => {
    draftRequests.current.purpose?.abort();
    draftRequests.current.scope?.abort();
  }, []);
  const purposeInput = useRef<HTMLTextAreaElement>(null);
  const scopeInput = useRef<HTMLTextAreaElement>(null);
  const materialSelection = useRef<HTMLDivElement>(null);
  const capture = useEvidenceScope(zoneId);
  const read = useEvidenceZoneData(`package:${zoneId}:${selectedId}`, signal => fetchZonePackage(zoneId, selectedId, signal), { sharedScope: CACHE, enabled: Boolean(selectedId) && created?.package.id !== selectedId });
  if (!active) return null;
  const current = created?.package.id === selectedId ? created : read.data;
  const versions = [...new Map([...(created?.versions ?? []), ...(history.data?.versions ?? [])].map(version => [version.id, version])).values()];
  const items = [...new Map((materials.data?.items ?? []).map(item => [item.id, item])).values()];
  const cards = [...new Map((materials.data?.cards ?? []).map(card => [zonePackageCardKey(card), card])).values()];
  const query = materialQuery.trim().toLocaleLowerCase();
  const matchingItems = query ? items.filter(item => `${item.title} ${item.source.name}`.toLocaleLowerCase().includes(query)) : items;
  const matchingCards = query ? cards.filter(card => `${card.title} ${card.producer.name}`.toLocaleLowerCase().includes(query)) : cards;
  const selectedItems = itemIds.filter(id => items.some(item => item.id === id));
  const selectedCards = cardIds.filter(id => cards.some(card => zonePackageCardKey(card) === id));
  selectionKey.current = JSON.stringify([selectedItems, selectedCards]);
  const selected = selectedItems.length + selectedCards.length;
  const canDraft = !busy && (!(itemIds.length || cardIds.length) || Boolean(materials.data && !materials.loading && !materials.error));
  const canCreate = Boolean(materials.data && !materials.loading && !materials.error && purpose.trim() && scope.trim() && selected && selectedItems.length <= 100 && selectedCards.length <= 50);
  const toggle = (ids: string[], id: string, checked: boolean) => checked ? [...new Set([...ids, id])] : ids.filter(value => value !== id);
  const draft = async (field: "purpose" | "scope") => {
    if (!canDraft || draftRequests.current[field] || writing.current) return;
    const controller = new AbortController();
    draftRequests.current[field] = controller;
    const initialEdit = edits.current[field];
    const initialSelection = selectionKey.current;
    const valid = capture();
    setDraftError(undefined); setDraftNotice("");
    setDrafting(previous => ({ ...previous, [field]: true }));
    try {
      const result = await draftZonePackageField(zoneId, { itemIds: selectedItems, cardIds: selectedCards }, field, controller.signal);
      if (!valid() || controller.signal.aborted) return;
      if (typeof result?.value !== "string" || !result.value.trim()) throw new Error("Draft response did not contain a value.");
      if (edits.current[field] !== initialEdit || selectionKey.current !== initialSelection) {
        setDraftNotice("输入或所选材料已改变，请重新生成。");
        return;
      }
      if (field === "purpose") setPurpose(result.value); else setScope(result.value);
    } catch (reason) {
      if (valid() && !controller.signal.aborted) setDraftError({ field, reason });
    } finally {
      if (draftRequests.current[field] === controller) delete draftRequests.current[field];
      if (valid()) setDrafting(previous => ({ ...previous, [field]: false }));
    }
  };
  const save = async () => {
    if (writing.current || draftRequests.current.purpose || draftRequests.current.scope || !materials.data || materials.loading || materials.error) return;
    setMaterialAttempted(true);
    setAttempted(true);
    if (!purpose.trim()) { purposeInput.current?.focus(); return; }
    if (!scope.trim()) { scopeInput.current?.focus(); return; }
    if (!selected) { materialSelection.current?.focus(); return; }
    if (selectedItems.length > 100 || selectedCards.length > 50 || !canCreate || drafting.purpose || drafting.scope) return;
    writing.current = true; setBusy(true); setError(undefined);
    const valid = capture();
    try {
      const result = await createZonePackage(zoneId, { purpose: purpose.trim(), scope: scope.trim(), itemIds: selectedItems, cardIds: selectedCards });
      if (valid()) {
        setAttempted(false); setMaterialAttempted(false);
        setCreated(result); setSelectedId(result.package.id); invalidateEvidenceZoneData(CACHE, `history:${zoneId}`);
      }
    } catch (reason) { if (valid()) setError(reason); }
    finally { writing.current = false; if (valid()) setBusy(false); }
  };
  const refreshMaterials = () => materials.reload();
  return <div className="space-y-6">
    <Section title="整理证据包" toolbar={<Button variant="text" size="sm" loading={materials.loading} disabled={Boolean(busy)} onClick={refreshMaterials}>刷新材料</Button>}>
      <div className="space-y-4">
        <div className="zone-core-surface-card min-w-0 rounded-panel p-4 [container-type:inline-size] sm:p-5">
          <div className="mb-4 flex items-center gap-2">
            <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-category-resources-soft text-category-resources"><FileText size={16} /></span>
            <h3 className="text-ui font-semibold text-text">证据包说明</h3>
          </div>
        <div className="grid min-w-0 gap-4 [@container(min-width:38rem)]:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={purposeId} className="mb-2 block text-ui text-text">用途 <span aria-hidden="true" className="text-error">*</span></label>
            <div className="relative">
              <Textarea id={purposeId} ref={purposeInput} rows={3} required aria-invalid={attempted && !purpose.trim() || undefined}
                aria-describedby={attempted && !purpose.trim() ? `${purposeId}-validation` : undefined}
                className="min-h-28 pb-11" placeholder="例如：汇总本季度治疗进展" maxLength={500} value={purpose} disabled={busy}
                onChange={event => { edits.current.purpose += 1; setPurpose(event.target.value); }} />
              <Button variant="text" size="sm" className="absolute bottom-2 right-2"
                aria-label={purpose ? "重新生成用途" : "AI 生成用途"} loading={drafting.purpose}
                disabled={!canDraft} onClick={() => void draft("purpose")}>
                <Sparkles size={16} aria-hidden="true" />{purpose ? "重新生成" : "AI 生成"}
              </Button>
            </div>
            {attempted && !purpose.trim() && <p id={`${purposeId}-validation`} role="alert" className="mt-2 text-ui text-error">请填写用途。</p>}
          </div>
          <div className="min-w-0">
            <label htmlFor={scopeId} className="mb-2 block text-ui text-text">纳入范围 <span aria-hidden="true" className="text-error">*</span></label>
            <div className="relative">
              <Textarea id={scopeId} ref={scopeInput} rows={3} required aria-invalid={attempted && !scope.trim() || undefined}
                aria-describedby={attempted && !scope.trim() ? `${scopeId}-validation` : undefined}
                className="min-h-28 pb-11" placeholder="说明疾病、人群、治疗主题或时间范围" maxLength={2000} value={scope} disabled={busy}
                onChange={event => { edits.current.scope += 1; setScope(event.target.value); }} />
              <Button variant="text" size="sm" className="absolute bottom-2 right-2"
                aria-label={scope ? "重新生成纳入范围" : "AI 生成纳入范围"} loading={drafting.scope}
                disabled={!canDraft} onClick={() => void draft("scope")}>
                <Sparkles size={16} aria-hidden="true" />{scope ? "重新生成" : "AI 生成"}
              </Button>
            </div>
            {attempted && !scope.trim() && <p id={`${scopeId}-validation`} role="alert" className="mt-2 text-ui text-error">请填写纳入范围。</p>}
          </div>
        </div>
        </div>
        {(drafting.purpose || drafting.scope) && <p role="status" className="text-caption text-text-2">正在生成{drafting.purpose && drafting.scope ? "用途和纳入范围" : drafting.purpose ? "用途" : "纳入范围"}</p>}
        {draftNotice && <p role="status" className="text-caption text-text-2">{draftNotice}</p>}
        {draftError && <InlineAlert onRetry={() => void draft(draftError.field)}>{webErrorMessage(draftError.reason, { codes: {
          evidence_package_ai_unavailable: "AI 服务暂不可用，请稍后重试。",
          evidence_package_ai_failed: "AI 未能完成生成，请重试。",
        }, fallback: "AI 生成未完成，请重试。" })}</InlineAlert>}
        {Boolean(materials.error) && <EvidenceZoneError error={materials.error} retry={materials.reload} retained={Boolean(materials.data)} />}
        {materials.loading && !materials.data ? <EvidenceZoneSkeleton variant="rows" count={2} /> : materials.data && <>
          <Note result={["本次收集 ", { n: items.length }, " 条资讯、", { n: cards.length }, " 张卡片。仅保存选中的摘要与来源，不代替完整检索或系统评价。"]} />
          {(materials.data.coverage.itemHasMore !== false || materials.data.coverage.cardHasMore !== false) && <Note tone="warn" action={<Button variant="text" size="sm" disabled={Boolean(busy)} onClick={refreshMaterials}>重新读取</Button>}>材料收集有数量边界或完整性尚未确认，未列出的材料不代表不存在。</Note>}
          <div ref={materialSelection} role="group" aria-label="选择证据材料" tabIndex={-1} className="zone-core-surface-card min-w-0 rounded-panel outline-none focus-visible:outline-focus">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <h3 className="text-ui font-semibold text-text">选择材料</h3>
              <span className="text-caption tabular-nums text-text-2">已选 {selected} 份</span>
            </div>
            {(attempted || materialAttempted) && !selected && <p role="alert" className="px-4 pt-3 text-ui text-error">请至少选择一条资讯或一张证据卡片。</p>}
            <div role="group" aria-label="材料类型" className="flex flex-wrap gap-2 px-4 pt-3">
              <Button variant="text" size="sm" aria-pressed={materialType === "items"}
                className={materialType === "items" ? "bg-accent-soft text-accent" : undefined}
                onClick={() => setMaterialType("items")}>
                资讯 <span className="tabular-nums">{selectedItems.length} / {items.length}</span>
              </Button>
              <Button variant="text" size="sm" aria-pressed={materialType === "cards"}
                className={materialType === "cards" ? "bg-accent-soft text-accent" : undefined}
                onClick={() => setMaterialType("cards")}>
                证据卡片 <span className="tabular-nums">{selectedCards.length} / {cards.length}</span>
              </Button>
            </div>
            <div className="px-4 pt-3">
              <Input aria-label="搜索材料" placeholder="搜索标题或来源" value={materialQuery}
                onChange={event => { setMaterialQuery(event.target.value); setVisibleItems(8); setVisibleCards(8); }} />
            </div>
            {materialType === "items" ? <>
              {matchingItems.length ? <List label="选择资讯" className="divide-y divide-border px-4">
                {matchingItems.slice(0, visibleItems).map(item => <li key={item.id} className="min-w-0 py-2 [overflow-wrap:anywhere]">
                  <Checkbox label={<span className="min-w-0 break-words [overflow-wrap:anywhere]">{item.title}</span>} checked={selectedItems.includes(item.id)} disabled={Boolean(busy) || (!selectedItems.includes(item.id) && selectedItems.length >= 100)} onChange={event => setItemIds(ids => toggle(ids, item.id, event.target.checked))} />
                  <div className="flex min-w-0 flex-wrap gap-2 pl-6 text-caption text-text-3 [overflow-wrap:anywhere]"><span className="min-w-0">{item.source.name}</span><Link className="rounded text-link hover:underline" to={`/app/frontier/items/${encodeURIComponent(item.id)}`}>查看资讯</Link></div>
                </li>)}
              </List> : <EmptyState title={query ? "没有找到匹配的资讯" : "当前没有可选资讯"} />}
              {matchingItems.length > visibleItems && <div className="px-4 pb-3 pt-2"><Button variant="text" size="sm" onClick={() => setVisibleItems(value => value + 10)}>显示更多资讯 · 还有 {matchingItems.length - visibleItems} 条</Button></div>}
            </> : <>
              {matchingCards.length ? <List label="选择证据卡片" className="divide-y divide-border px-4">
                {matchingCards.slice(0, visibleCards).map(card => { const key = zonePackageCardKey(card); return <li key={key} className="min-w-0 py-2 [overflow-wrap:anywhere]">
                  <Checkbox label={<span className="min-w-0 break-words [overflow-wrap:anywhere]">{card.title}</span>} checked={selectedCards.includes(key)} disabled={Boolean(busy) || (!selectedCards.includes(key) && selectedCards.length >= 50)} onChange={event => setCardIds(ids => toggle(ids, key, event.target.checked))} />
                  <div className="min-w-0 pl-6 text-caption text-text-3 [overflow-wrap:anywhere]">{card.producer.name} · {card.version || "版本未标注"}</div>
                </li>; })}
              </List> : <EmptyState title={query ? "没有找到匹配的证据卡片" : "当前没有可选卡片"} />}
              {matchingCards.length > visibleCards && <div className="px-4 pb-3 pt-2"><Button variant="text" size="sm" onClick={() => setVisibleCards(value => value + 10)}>显示更多卡片 · 还有 {matchingCards.length - visibleCards} 张</Button></div>}
            </>}
          </div>
          <Note className="zone-core-filter-panel items-center justify-between rounded-card px-4 py-3"
            result={["已选 ", { n: selected }, " 份材料；创建后作为独立版本保存，后续重新整理不会覆盖旧版本。"]}
            action={<Button loading={busy} disabled={busy || drafting.purpose || drafting.scope || materials.loading || Boolean(materials.error)} onClick={() => void save()}>创建证据包</Button>} />
          {materials.loading && <p className="text-caption text-text-2" role="status">正在刷新材料，完成后可创建证据包。</p>}
          {Boolean(materials.error) && !materials.loading && <p className="text-caption text-text-2">材料读取失败，请重新读取后创建证据包。</p>}
        </>}
        {Boolean(error) && <EvidenceZoneError error={error} retry={() => void save()} retained />}
      </div>
    </Section>
    <Section title="说明书与指南共识归档 · 学术推广素材库" count={items.length} className="zone-core-surface-card rounded-panel p-4 sm:p-5">
      <div className="grid gap-4 [@container(min-width:44rem)]:grid-cols-2">
        <div className="rounded-card border border-faint bg-surface-2 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white"><BookOpen size={16} className="text-accent" aria-hidden="true" />说明书与指南共识归档</span>
            <span className="font-mono text-caption text-text-3">{items.filter(item => /指南|共识|说明书|批准|适应证/.test(`${item.title} ${item.genreLabel ?? ""}`)).length} 份</span>
          </div>
          {items.filter(item => /指南|共识|说明书|批准|适应证/.test(`${item.title} ${item.genreLabel ?? ""}`)).length > 0 ? (
            <ul className="space-y-2 text-caption">
              {items.filter(item => /指南|共识|说明书|批准|适应证/.test(`${item.title} ${item.genreLabel ?? ""}`)).slice(0, 5).map(item => (
                <li key={`arch-${item.id}`} className="flex items-start justify-between gap-2 rounded-card bg-surface px-2.5 py-2">
                  <Link to={`/app/frontier/items/${encodeURIComponent(item.id)}`} className="line-clamp-2 min-w-0 flex-1 text-text hover:text-accent hover:underline">{item.title}</Link>
                  <span className="shrink-0 text-text-3">{item.source.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-caption text-text-2">本专区暂未归档指南共识或说明书原文，收录后将在此自动汇总供在线查看。</p>
          )}
        </div>
        <div className="rounded-card border border-faint bg-surface-2 p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-ui font-semibold text-white"><Sparkles size={16} className="text-accent" aria-hidden="true" />学术推广素材库（一键取用）</span>
            <span className="font-mono text-caption text-text-3">{Math.min(5, items.length)} 条</span>
          </div>
          {items.length > 0 ? (
            <ul className="space-y-2 text-caption">
              {items.slice(0, 5).map(item => (
                <li key={`promo-${item.id}`} className="flex items-start justify-between gap-2 rounded-card bg-surface px-2.5 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-1 font-semibold text-white">{item.title}</p>
                    <p className="mt-0.5 text-text-3">出处：{item.source.name}</p>
                  </div>
                  <Button size="sm" variant="text" onClick={() => { void navigator.clipboard?.writeText(`${item.title}（来源：${item.source.name}）`).then(() => toast.success("已复制带出处的推广素材")); }}>
                    <Copy size={16} aria-hidden="true" />复制
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-caption text-text-2">勾选或刷新专区材料后，可在此一键复制带出处的对外沟通素材。</p>
          )}
        </div>
      </div>
    </Section>
    <Section title="已保存的证据包" count={versions.length} className="zone-core-surface-card rounded-panel p-4 sm:p-5" toolbar={<Button variant="text" size="sm" loading={history.loading} onClick={history.reload}>刷新版本</Button>}>
      {Boolean(history.error) && <EvidenceZoneError error={history.error} retry={history.reload} retained={Boolean(history.data || created)} />}
      {history.loading && !history.data && !created ? <EvidenceZoneSkeleton variant="rows" count={1} /> : versions.length ? <List label="证据包版本" divided>{versions.map(version => <ListRow key={version.id} title={version.purpose} selected={version.id === selectedId} onOpen={() => setSelectedId(version.id)} meta={`${formatDateTime(version.generatedAt)} · ${version.itemCount} 条资讯 · ${version.cardCount} 张卡片`} />)}</List> : !history.error && <EmptyState title="还没有保存的证据包" />}
      {history.data?.nextCursor && <Note result={["当前展示最近 ", { n: versions.length }, " 个版本。"]} />}
    </Section>
    {selectedId && <Section title="证据包内容" className="zone-core-surface-card rounded-panel p-4 sm:p-5" toolbar={current && <div className="flex flex-wrap gap-2"><Button variant="secondary" size="sm" onClick={() => downloadInlineArtifact(current.exports.markdown, `${current.package.id}.md`)}><Download size={16} aria-hidden="true" />下载 Markdown</Button><Button variant="secondary" size="sm" onClick={() => downloadInlineArtifact(current.exports.json, `${current.package.id}.json`)}>下载 JSON</Button></div>}>
      {Boolean(read.error) && <EvidenceZoneError error={read.error} retry={read.reload} retained={Boolean(current)} />}
      {read.loading && !current ? <EvidenceZoneSkeleton variant="rows" count={2} /> : current && <div className="space-y-3">
        <dl className="grid gap-2 text-ui">
          <div><dt className="inline text-text-3">用途：</dt><dd className="inline">{current.package.purpose}</dd></div>
          <div><dt className="inline text-text-3">范围：</dt><dd className="inline">{current.package.scope}</dd></div>
          <div><dt className="inline text-text-3">数据截至：</dt><dd className="inline">{formatDateTime(current.package.dataCutoff)}</dd></div>
          {current.package.method && <div><dt className="inline text-text-3">整理方法：</dt><dd className="inline">所选材料的摘要与来源（v{current.package.method.version}）</dd></div>}
        </dl>
        <Note result={["保存了 ", { n: current.package.items.length }, " 条资讯和 ", { n: current.package.cards.length }, ` 张卡片${current.package.coverage.truncated ? "，收集范围不完整" : "，以当次收集范围为限"}。`]} />
        <List label="证据包材料" divided>
          {current.package.items.map(item => {
            const identifiers = [item.doi && `DOI ${item.doi}`, item.pmid && `PMID ${item.pmid}`, ...(item.registryIds ?? [])].filter(Boolean);
            return <ListRow key={`item:${item.id}`} title={item.title} meta={<>
              {item.summary}{identifiers.length > 0 && <span className="block [overflow-wrap:anywhere]">{identifiers.join(" · ")}</span>}
            </>} />;
          })}
          {current.package.cards.map(card => <ListRow key={card.key} title={card.title} meta={card.summary} />)}
        </List>
      </div>}
    </Section>}
  </div>;
}
