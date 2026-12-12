import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { FileText } from "lucide-react";
import { FrontierBack } from "@/components/frontier/FrontierBack";
import { FrontierDetailCover } from "@/components/frontier/FrontierDetailCover";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { Section } from "@/components/ui/Section";
import { StateScreen } from "@/components/ui/StateScreen";
import { Tag } from "@/components/ui/Tag";
import { WebApiError, webErrorMessage } from "@/lib/apiClient";
import { formatDateTime } from "@/lib/format";
import { fetchSupplierEvidenceCard, supplierSourceUrl, type SupplierEvidenceDetail, type SupplierEvidenceParagraph } from "@/lib/supplierEvidenceClient";

/**
 * Component: SupplierEvidenceCardPage; owner: H; rules: DS21, DS22.
 * Anatomy: Zone backlink, thematic cover, publisher line, document title, conclusion, source sections and references.
 * Variants: One public supplier card, scoped by its existing platform zone.
 * States: Delayed loading, unavailable address, read failure with retry, and content.
 * Hit area: Shared back/retry controls and native source links; no write actions.
 * Keyboard: Native links and button; no automatic focus movement.
 * Long content: Reading-width prose preserves paragraph breaks and wraps long text.
 * Theme: Shared neutral surfaces, text roles and rounded interaction feedback.
 * Responsive: PageShell reading column and wrapping metadata.
 * Verification: SupplierEvidenceCardPage.test.tsx; real browser reflow and AT remain manual checks.
 */
export function SupplierEvidenceCardPage() {
  const { zoneId = "", cardId = "" } = useParams();
  return <SupplierEvidenceCardContent key={`${zoneId}:${cardId}`} zoneId={zoneId} cardId={cardId} />;
}

function SupplierEvidenceCardContent({ zoneId, cardId }: { zoneId: string; cardId: string }) {
  const [detail, setDetail] = useState<SupplierEvidenceDetail | null>(null);
  const [error, setError] = useState<{ message: string; retry: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    fetchSupplierEvidenceCard(zoneId, cardId, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail(value);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      const missing = cause instanceof WebApiError && cause.status === 404;
      const restricted = cause instanceof WebApiError && (cause.status === 401 || cause.status === 403);
      setError({
        message: missing ? "这张证据卡片当前不可查看" : webErrorMessage(cause, { fallback: "证据卡片加载失败，请重试。" }),
        retry: !missing && !restricted,
      });
    });
    return () => controller.abort();
  }, [zoneId, cardId, attempt]);

  const backPath = `/app/frontier/zones/${encodeURIComponent(detail?.zone.slug || detail?.zone.id || zoneId)}`;
  const card = detail?.card;
  // A supplier DATETIME has no timezone: retain its clock instead of assuming the browser's timezone.
  const updatedAt = card?.updatedAt
    ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(card.updatedAt) ? card.updatedAt.replace("T", " ") : formatDateTime(card.updatedAt)
    : "";
  const sources = detail?.sources.filter(source => supplierSourceUrl(source.url)) ?? [];
  const coreParagraphs = detail?.sections.filter(section => section.key === "coreConclusion").flatMap(section => section.paragraphs) ?? [];
  const sections = detail?.sections.filter(section => section.key !== "coreConclusion") ?? [];
  return <PageShell width="read" title={card?.title ?? "证据卡片"} titleVariant="document" className="[&_h1]:text-balance [&_h1]:text-heading"
    back={<FrontierBack to={backPath} label={detail?.zone.title ?? "返回专区"} />}
    eyebrow={card ? <div className="space-y-5"><FrontierDetailCover identity={cardId} lane="guideline" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-caption text-text-3">
      <span>证据卡片</span>
      {card.producer.name && <span>{card.producer.name}</span>}
      {updatedAt && <time dateTime={card.updatedAt!}>更新于 {updatedAt}</time>}
      {card.status !== "current" && <Tag tone={card.status === "withdrawn" ? "safety" : "warn"}>{card.status === "withdrawn" ? "已撤回" : card.status === "superseded" ? "已有新版" : "更新中"}</Tag>}
    </div></div> : undefined}>
    {error ? <StateScreen icon={FileText} title={error.message} role="alert" className="py-12"
      action={error.retry ? <Button variant="secondary" onClick={() => { setError(null); setAttempt(value => value + 1); }}>重试</Button> : undefined} />
      : !detail ? <PendingFeedback key={attempt} stage="正在读取证据卡片">
        <div role="status" aria-label="正在读取证据卡片" className="space-y-6">
          <div aria-hidden="true" className="space-y-3 motion-safe:animate-pulse">
            <div className="h-4 w-1/4 rounded bg-surface-2" />
            <div className="h-4 w-full rounded bg-surface-2" />
            <div className="h-4 w-full rounded bg-surface-2" />
            <div className="h-4 w-3/4 rounded bg-surface-2" />
          </div>
        </div>
      </PendingFeedback> : <article aria-label="证据卡片正文" data-prose="" className="rounded-panel bg-surface p-5 sm:p-7">
        {(coreParagraphs.length > 0 || detail.card.conclusion) && <Section title="核心结论" compact className="mt-0 rounded-card bg-category-resources-soft p-4 sm:p-5" headingClassName="text-body text-text">
          {coreParagraphs.length > 0 ? <SourceParagraphs paragraphs={coreParagraphs} /> : <p className="whitespace-pre-wrap break-words text-body text-text">{detail.card.conclusion}</p>}
        </Section>}
        {detail.contentAvailable === false && <InlineAlert tone="info" className="mt-6" eventId="supplier-card-body-unavailable" entityId={cardId}>证据正文暂不可用，当前仅展示可读取的结论和来源。</InlineAlert>}
        {sections.map((section, index) => <Section key={`${section.key}:${index}`} title={section.title} compact headingClassName="text-body text-text">
          <SourceParagraphs paragraphs={section.paragraphs} />
        </Section>)}
        {sources.length > 0 && <Section title="来源" count={sources.length} compact headingClassName="text-body text-text">
          <ol className="space-y-2">{sources.map((source, index) => <li key={`${source.url}:${index}`}>
            <a href={supplierSourceUrl(source.url)!} target="_blank" rel="noopener noreferrer" className="inline-block rounded px-2 py-1 text-ui text-link underline underline-offset-2 transition-colors hover:bg-surface-2">
              <span className="break-words">{index + 1}. {source.label}</span>
            </a>
          </li>)}</ol>
        </Section>}
        {detail.matchReason && <Section title="匹配依据" compact headingClassName="text-body text-text">
          <p className="whitespace-pre-wrap break-words text-body text-text">{detail.matchReason}</p>
          {detail.matchedTerms.length > 0 && <ul aria-label="关联主题" className="mt-3 flex flex-wrap gap-2">
            {detail.matchedTerms.map((term, index) => <li key={`${term}:${index}`}><Tag>{term}</Tag></li>)}
          </ul>}
        </Section>}
      </article>}
  </PageShell>;
}

function SourceParagraphs({ paragraphs }: { paragraphs: SupplierEvidenceParagraph[] }) {
  return <div className="space-y-4">{paragraphs.map((paragraph, index) => {
    const href = supplierSourceUrl(paragraph.url);
    return <div key={index} className="space-y-2">
      <p className="whitespace-pre-wrap break-words text-body text-text">{paragraph.text}</p>
      {href && <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-sm items-center rounded px-1.5 text-ui text-link underline underline-offset-2 transition-colors hover:bg-surface-2">查看相关来源</a>}
    </div>;
  })}</div>;
}
