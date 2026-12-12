import { useCallback, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { CitationMarker } from "@/components/ui/CitationMarker";
import { FormDialog } from "@/components/ui/FormDialog";
import { Disclosure } from "@/components/ui/Disclosure";
import { Section } from "@/components/ui/Section";
import { List, ListRow } from "@/components/ui/ListRow";
import { Tooltip } from "@/components/ui/Tooltip";
import { safeEvidenceUrl, zoneText, type ZoneRecord, type normalizeZoneBackground } from "@/lib/evimedEvidenceZoneClient";

/**
 * Anatomy: visible background lead, compact bibliographic reference rows and one source reading dialog.
 * Variants: sequential reading or caller-composed body and reference slots.
 * States: absent background is omitted; reference-only payloads remain readable.
 * Hit area: native disclosure, shared 24px citation targets and reference ListRow title controls.
 * Keyboard: Enter/Space disclosure, dialog focus trap and focus return to citation.
 * Long content: full prose in measured column; reference previews use two title lines and complete content opens in the source dialog.
 * Theme: semibold section headings and shared rounded citation numbers use existing semantic roles without changing prose line height.
 * Responsive: one measured reading column at every width.
 * Verification: cited-reference interaction test and route integration; no source HTML executes.
 */
export function EvidenceZoneBackground({ background, render }: {
  background: ReturnType<typeof normalizeZoneBackground>;
  render?: (slots: { body: ReactNode; references: ReactNode }) => ReactNode;
}) {
  const [selected, setSelected] = useState<ZoneRecord | null>(null);
  const link = useCallback((href: string | undefined, children: ReactNode) => {
    const number = href?.match(/^#evidence-zone-reference-(\d+)$/)?.[1];
    if (!number) return undefined;
    const reference = background.references.find(row => String(row.num) === number);
    return reference ? <CitationMarker number={number} onClick={() => setSelected(reference)} /> : <>{children}</>;
  }, [background.references]);
  const cite = (text: string) => text.replace(/\[(\d+)\]/g, (value, number: string) => background.references.some(row => String(row.num) === number) ? `${value}(#evidence-zone-reference-${number})` : value);
  const body = (background.lead || background.sections.length > 0) ? <Section title={background.title} headingClassName="text-body leading-6">
      <div className="max-w-measure space-y-4 text-ui" data-prose="">
        {background.lead && <MarkdownViewer className="text-ui" renderLink={link}>{cite(background.lead)}</MarkdownViewer>}
        {background.sections.length > 0 && <Disclosure summary="查看完整领域背景"><div className="space-y-5 pt-2">{background.sections.map((section, index) => <section key={index}><h3 className="mb-2 text-body font-semibold leading-6 text-text-2">{section.title}</h3><MarkdownViewer className="text-ui" renderLink={link}>{cite(section.text)}</MarkdownViewer></section>)}</div></Disclosure>}
      </div>
    </Section> : null;
  const references = background.references.length > 0 ? <Section title="参考资料" count={background.references.length} headingClassName="text-body leading-6 text-text-2">
    <List className="max-w-measure-body space-y-1">{background.references.map((row, index) => {
      const number = zoneText(row.num) || index + 1;
      const title = zoneText(row.title, row.literatureTitle, row.name, row.genericNames, row.genericName, row.publicTitle, row.scientificTitle) || "参考资料";
      const meta = [zoneText(row.journal), zoneText(row.year, row.fbdate)].filter(Boolean).join(" · ");
      return <ListRow key={index} className="gap-2 px-0 py-2" openArea="title" chevron={false} muted
        leading={<span aria-hidden="true" className="w-5 self-start text-caption tabular-nums text-text-3">{number}.</span>}
        title={<><span className="sr-only">{number}. </span><Tooltip content={title} kind="label" whenTruncated><span className="line-clamp-2 break-words">{title}</span></Tooltip></>}
        meta={meta ? <Tooltip content={meta} kind="label" whenTruncated><span className="line-clamp-1 break-words">{meta}</span></Tooltip> : undefined}
        onOpen={() => setSelected(row)} />;
    })}</List>
  </Section> : null;
  return <>
    {render ? render({ body, references }) : <>{body}{references}</>}
    {selected && createPortal(<BackgroundReference reference={selected} onClose={() => setSelected(null)} />, document.body)}
  </>;
}
function referenceText(value: unknown): string {
  return zoneText(value).replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;|&#160;/gi, " ");
}
function referenceList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => zoneText(item)).filter(Boolean);
  const text = zoneText(value);
  if (text.startsWith("[")) {
    try { const parsed: unknown = JSON.parse(text); if (Array.isArray(parsed)) return referenceList(parsed); } catch { /* The source may use a delimited list instead of JSON. */ }
  }
  return text.split(/[、,，；;]+/).map(item => item.trim()).filter(Boolean);
}
function BackgroundReference({ reference, onClose }: { reference: ZoneRecord; onClose(): void }) {
  const list = (value: unknown) => referenceList(value).join("、");
  const facts = [["期刊", reference.journal], ["年份", reference.year ?? reference.fbdate], ["作者", list(reference.author)], ["制定机构", reference.zdz ?? reference.zdzType], ["来源", list(reference.belong)], ["JCR", reference.jcr], ["DOI", reference.doi]].map(([label, value]) => ({ label: String(label), value: zoneText(value) })).filter(row => row.value);
  const sections = [["摘要", reference.summary ?? reference.abstract], ["研究问题", reference.question], ["证据结论", reference.answer], ["内容简介", reference.nrjs], ["引用内容", reference.block]].map(([title, value]) => ({ title: String(title), text: referenceText(value) })).filter(row => row.text);
  const url = safeEvidenceUrl(reference.url ?? reference.link);
  const keywords = referenceList(reference.keywords);
  return <FormDialog title="参考资料" onClose={onClose} className="!max-w-read"><div className="mx-auto max-w-measure-body space-y-5" data-prose="">
    <h2 className="break-words text-section font-semibold">{zoneText(reference.title, reference.literatureTitle, reference.name, reference.genericNames, reference.genericName, reference.publicTitle, reference.scientificTitle) || "参考资料"}</h2>
    <dl className="space-y-2 text-ui">{facts.map(row => <div key={row.label} className="grid grid-cols-4 gap-3"><dt className="text-text-3">{row.label}</dt><dd className="col-span-3 break-words">{row.value}</dd></div>)}</dl>
    {sections.map(section => <section key={section.title}><h3 className="mb-2 text-body font-semibold">{section.title}</h3><MarkdownViewer>{section.text}</MarkdownViewer></section>)}
    {keywords.length > 0 && <section><h3 className="mb-2 text-body font-semibold">关键词</h3><p className="text-ui leading-relaxed">{keywords.join("、")}</p></section>}
    {url && <a href={url} target="_blank" rel="noopener noreferrer" className="text-ui text-link underline">打开来源</a>}
  </div></FormDialog>;
}
