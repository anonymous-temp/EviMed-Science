import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { Link2, Search } from "lucide-react";
import { fetchWebMe, webErrorMessage } from "@/lib/apiClient";
import { evidenceZoneRequest, normalizeEvidenceZones, type EvidenceZone } from "@/lib/evimedEvidenceZoneClient";
import { removeEvidenceZoneLink, setEvidenceZoneLink, type EvidenceZoneLink } from "@/lib/evidenceZoneLinkClient";
import { Button, buttonClasses } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { FormDialog } from "@/components/ui/FormDialog";
import { Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Radio } from "@/components/ui/Radio";
import { EmptyState } from "@/components/cards/EmptyState";
import { EvidenceZoneError, EvidenceZoneSkeleton } from "./EvidenceZoneStates";
import { invalidateEvidenceZoneData, useEvidenceZoneData } from "./useEvidenceZoneData";
import { SOURCE_ZONE_CACHE, SOURCE_ZONE_LINKS_KEY } from "./evidenceZoneCacheKeys";
import { sessionGeneration } from "@/lib/sessionLifecycle";

/**
 * Anatomy: account capability boundary local to an external evidence region.
 * Variants: preview, full list and association picker share one gate with caller-shaped pending content.
 * States: unknown, denied and failed access stay separate from an empty evidence response.
 * Hit area: shared login link or retry Button.
 * Keyboard: native link and button activation.
 * Long content: recovery text wraps without hiding the native topic.
 * Theme: existing semantic note and skeleton roles.
 * Responsive: host width, with no nested page shell.
 * Verification: EvidenceZoneAssociation.test.tsx checks denied and failed access.
 */
export function EvidenceZoneAccess({ children, pending }: { children: ReactNode; pending?: ReactNode }) {
  const location = useLocation();
  const access = useEvidenceZoneData("access", async () => (await fetchWebMe())?.features?.evimedSearch === true, { sharedScope: SOURCE_ZONE_CACHE });
  if (access.error) return <EvidenceZoneError error={access.error} retry={access.reload} retained />;
  if (access.data === undefined) return pending ?? <EvidenceZoneSkeleton variant="rows" />;
  if (!access.data) return <Note action={<Link to={`/login?reauth=evimed&next=${encodeURIComponent(location.pathname + location.search)}`} className={buttonClasses({ variant: "text", size: "sm" })}>前往登录</Link>}>使用 EviMed 账号重新登录后，即可查看关联专区的证据卡片。</Note>;
  return children;
}

/**
 * Anatomy: native topic identity, searchable external topics, explicit association preview and confirmation.
 * Variants: create, replace and detach an account's association.
 * States: choice-row loading, no matches, retryable error and locked save; successful writes alone change the parent.
 * Hit area: shared Radio labels, Buttons and FormDialog controls.
 * Keyboard: native radio selection, form submit, focus trapping and draft-aware Escape.
 * Long content: full topic titles wrap; only the dialog body scrolls.
 * Theme: shared surfaces, borders and semantic feedback.
 * Responsive: single-column picker and wrapping footer.
 * Verification: EvidenceZoneAssociation.test.tsx covers selection, writes, failure and account fences.
 */
export function EvidenceZoneLinkDialog({ zoneId, zoneTitle, link, onClose, onChanged }: {
  zoneId: string; zoneTitle: string; link: EvidenceZoneLink | null;
  onClose(): void; onChanged(link: EvidenceZoneLink | null): void;
}) {
  const [selected, setSelected] = useState<EvidenceZone | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const lifetime = useRef<AbortController | null>(null), lock = useRef(false);
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => controller.abort(); }, []);
  const changed = selected !== null && selected.id !== link?.topicId;
  const save = async (remove = false) => {
    if (lock.current || (!remove && !changed)) return;
    const signal = lifetime.current?.signal;
    const generation = sessionGeneration();
    lock.current = true; setBusy(true); setError("");
    try {
      const result = remove ? await removeEvidenceZoneLink(zoneId, signal) : await setEvidenceZoneLink(zoneId, selected!.id, signal);
      if (generation === sessionGeneration()) invalidateEvidenceZoneData(SOURCE_ZONE_CACHE, SOURCE_ZONE_LINKS_KEY);
      if (!signal?.aborted) onChanged(result.link);
    } catch (failure) {
      if (!signal?.aborted) setError(webErrorMessage(failure, { fallback: "关联没有保存，请重试。" }));
    } finally { lock.current = false; if (!signal?.aborted) { setBusy(false); setConfirmRemove(false); } }
  };
  return <FormDialog title={link ? "管理证据关联" : "关联证据专区"} onClose={onClose} busy={busy} dirty={changed}
    errors={error ? [{ message: error }] : []}
    footer={<div className="flex flex-wrap items-center justify-between gap-3">
      {link ? <Button variant="text" disabled={busy} onClick={() => setConfirmRemove(true)}>解除关联</Button> : <span />}
      <Button disabled={!changed} loading={busy} onClick={() => void save()}><Link2 size={16} aria-hidden="true" />{link ? "更换关联" : "确认关联"}</Button>
    </div>}>
    <div className="space-y-5">
      <dl className="space-y-3 text-ui">
        <div><dt className="text-caption text-text-3">当前主题</dt><dd className="mt-1 break-words font-semibold">{zoneTitle}</dd></div>
        {link && <div><dt className="text-caption text-text-3">已关联专区</dt><dd className="mt-1 break-words">{link.topicTitle}</dd></div>}
      </dl>
      <Note action={<Link to="/app/frontier?view=zones&scope=recommended" className="text-link underline underline-offset-4">浏览证据专区</Link>}>关联仅对当前账号生效，关注状态分别保留。</Note>
      <EvidenceZoneAccess pending={<EvidenceZoneSkeleton variant="choices" />}><TopicPicker selected={selected} currentTopicId={link?.topicId} disabled={busy} onSelect={setSelected} /></EvidenceZoneAccess>
      <div className="min-h-20 rounded border border-border bg-surface-2 p-3 text-ui" aria-live="polite">
        <p className="text-caption text-text-3">关联预览</p>
        <p className="mt-2 break-words">{selected ? <>{zoneTitle} → {selected.title}</> : "选择一个专区后，确认将它的证据卡片展示在当前主题中。"}</p>
      </div>
    </div>
    {confirmRemove && <ConfirmDialog title="解除证据关联？" subject={link?.topicTitle} consequences="当前主题将不再展示该专区的证据卡片。" recovery="原专区的内容和关注状态保留，可随时重新关联。" confirmLabel="解除关联" busy={busy} onConfirm={() => void save(true)} onCancel={() => setConfirmRemove(false)} />}
  </FormDialog>;
}

function TopicPicker({ selected, currentTopicId, disabled, onSelect }: {
  selected: EvidenceZone | null; currentTopicId?: string; disabled: boolean; onSelect(zone: EvidenceZone): void;
}) {
  const [input, setInput] = useState(""), [query, setQuery] = useState("");
  const group = useId();
  const result = useEvidenceZoneData(`link-topics:${query}`, signal => evidenceZoneRequest(query ? "search" : "recommend", query ? { title: query } : {}, signal).then(normalizeEvidenceZones));
  return <div className="space-y-3">
    <form className="flex items-end gap-2" onSubmit={event => { event.preventDefault(); setQuery(input.trim()); }}>
      <div className="min-w-0 flex-1"><Input label="查找原专区" value={input} disabled={disabled} onChange={event => setInput(event.target.value)} placeholder="输入专区名称" /></div>
      <Button variant="secondary" disabled={disabled} type="submit"><Search size={16} aria-hidden="true" />查找</Button>
    </form>
    {Boolean(result.error) && <EvidenceZoneError error={result.error} retry={result.reload} retained={!!result.data} />}
    {result.data === undefined && result.loading ? <EvidenceZoneSkeleton variant="choices" /> : result.data?.length === 0 ? <EmptyState title="没有找到专区" description="试试其他名称，或浏览证据专区。" /> : <fieldset disabled={disabled} className="divide-y divide-border">
      <legend className="sr-only">选择要关联的专区</legend>
      {result.data?.map(zone => <div key={zone.id} className="py-2"><Radio name={group} value={zone.id} checked={selected?.id === zone.id} onChange={() => onSelect(zone)} label={<span className="min-w-0 break-words">{zone.title}{zone.id === currentTopicId && <span className="ml-2 text-caption text-text-3">当前关联</span>}</span>} />{zone.description && <p data-prose="" className="ml-6 line-clamp-2 text-caption leading-relaxed text-text-3">{zone.description}</p>}</div>)}
    </fieldset>}
  </div>;
}
