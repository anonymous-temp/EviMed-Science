import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ArrowUp, ArrowUpRight, BookOpen, FileText, Pill, Search } from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Button, buttonClasses } from "@/components/ui/Button";
import { CitationMarker } from "@/components/ui/CitationMarker";
import { FactList, type Fact } from "@/components/ui/FactList";
import { Outline, useOutline } from "@/components/ui/Outline";
import { Section } from "@/components/ui/Section";
import { StateScreen } from "@/components/ui/StateScreen";
import { useWide } from "@/lib/useMediaQuery";
import { useContainerNarrow } from "@/lib/useContainerNarrow";
import { cn } from "@/lib/cn";
import { evimedSourceUrl, type EvimedSearchCategory, type EvimedSearchDetail } from "@/lib/evimedSearchClient";
import { EvimedSearchActions } from "./EvimedSearchActions";
import { EvimedReaderBack } from "./EvimedReaderBack";
import { readerCitationParts, searchDetailFacts, structuredAbstract } from "./evimedReaderContent";
import "./EvimedSearchReader.css";

const READER = {
  literature: { label: "文献详情", information: "文献信息", empty: "这篇文献暂无可阅读的摘要。", icon: FileText },
  guidelines: { label: "指南详情", information: "指南信息", empty: "这份指南暂无可阅读的正文或内容简介。", icon: BookOpen },
  drugs: { label: "药品说明书", information: "药品信息", empty: "这份说明书暂无可阅读的章节。", icon: Pill },
  trials: { label: "临床试验详情", information: "试验信息", empty: "这项试验暂无可阅读的详情。", icon: FileText },
} as const;

function ReaderText({ text, citations }: { text: string; citations: boolean }) {
  return <div className="max-w-measure-body space-y-3 text-ui leading-relaxed text-text">
    {text.split(/\n\s*\n/).filter(paragraph => paragraph.trim()).map((paragraph, index) =>
      <p key={index} className="whitespace-pre-wrap">{citations ? readerCitationParts(paragraph).map((part, partIndex) => part.citation
        ? <CitationMarker key={partIndex} number={part.text.slice(1, -1)} />
        : part.text) : paragraph}</p>)}
  </div>;
}

function ReaderFrame({ category, title, backTo, wide, mode = "page", pending = false, containerRef, topRef, railRef, articleRef, information, outline, actions, primaryAction, children, topAction }: {
  category: EvimedSearchCategory; title: string; backTo: string; wide: boolean; pending?: boolean;
  mode?: "page" | "pane"; containerRef?: Ref<HTMLDivElement>; topRef?: Ref<HTMLDivElement>; railRef?: Ref<HTMLDivElement>; articleRef?: Ref<HTMLElement>;
  information?: ReactNode; outline?: ReactNode; actions: ReactNode; primaryAction?: ReactNode; children: ReactNode; topAction?: ReactNode;
}) {
  const content = READER[category];
  const Icon = content.icon;
  const readingActions = <div data-reader-actions="" className="mt-4">
    <div data-reader-action-surface="" className="flex flex-wrap items-center gap-2">{actions}</div>
    {!wide && information && <div className="mt-3">{information}</div>}
  </div>;
  const assistance = <div ref={railRef} className="space-y-4">
    {information}
    {outline && <Section title="本页目录" compact className="reader-glass rounded-panel p-4">{outline}</Section>}
  </div>;
  const article = <article ref={articleRef} aria-label={content.label} aria-hidden={pending || undefined} data-prose=""
    className={cn("min-w-0 space-y-4 break-words [&_h2]:scroll-mt-4 [&_h3]:scroll-mt-4", pending && "motion-safe:animate-pulse")}>
    {children}
  </article>;
  return <>
    {pending && <span className="sr-only" role="status" aria-label="正在读取详情">正在读取详情</span>}
    <div ref={containerRef} data-reader-frame="" data-reader-mode={mode} data-reader-state={pending ? "pending" : "content"}
      aria-busy={pending || undefined} className={cn("h-full min-h-0", mode === "pane" && "relative")}>
    {mode === "pane" ? <>
      <div data-reader-scroll="" className="h-full min-h-0 overflow-y-auto bg-surface">
        <div className={cn("px-6 py-5", wide && "grid grid-cols-[minmax(0,1fr)_15.5rem] gap-x-8")}>
          <div className="min-w-0">
            <div ref={topRef}>
              <header data-reader-heading="">
                <div className="mb-4 flex min-h-sm flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-caption text-text-2"><Icon size={16} aria-hidden="true" />{content.label}</div>
                  {primaryAction && <div data-reader-primary="" className="shrink-0">{primaryAction}</div>}
                </div>
                <h2 tabIndex={-1} className={cn("max-w-read break-words text-section font-semibold text-text focus:outline-none",
                  pending && "relative whitespace-nowrap text-transparent before:absolute before:left-0 before:top-1 before:h-5 before:w-4/5 before:rounded before:bg-surface-2 before:content-[''] motion-safe:animate-pulse")}>{title}</h2>
              </header>
              {readingActions}
            </div>
            <div className="mt-6">
              {!wide && outline}
              {article}
            </div>
          </div>
          {wide && (information || outline) && <aside aria-label="阅读辅助"
            className="sticky top-6 max-h-[calc(100dvh-3rem)] min-w-0 self-start overflow-y-auto">{assistance}</aside>}
        </div>
      </div>
      {topAction}
    </> : <PageShell width="page" title={title} titleVariant="document" actionPlan={{}}
      className={pending ? "[&_[data-page-header]_h1]:relative [&_[data-page-header]_h1]:w-full [&_[data-page-header]_h1]:whitespace-nowrap [&_[data-page-header]_h1]:text-transparent [&_[data-page-header]_h1]:before:absolute [&_[data-page-header]_h1]:before:left-0 [&_[data-page-header]_h1]:before:top-1 [&_[data-page-header]_h1]:before:h-6 [&_[data-page-header]_h1]:before:w-4/5 [&_[data-page-header]_h1]:before:rounded [&_[data-page-header]_h1]:before:bg-surface-2 [&_[data-page-header]_h1]:before:content-[''] motion-safe:[&_[data-page-header]_h1]:animate-pulse" : undefined}
      contentClassName="break-words pb-28 lg:pb-0" spacing="compact" backPlacement="edge"
      back={<div ref={topRef} className="scroll-mt-6"><EvimedReaderBack fallback={backTo} /></div>}
      eyebrow={<div className="flex min-h-sm flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-caption text-text-2"><Icon size={16} aria-hidden="true" />{content.label}</div>
        {primaryAction && <div data-reader-primary="" className="shrink-0">{primaryAction}</div>}
      </div>}
      underTitle={readingActions}
      aside={wide && (information || outline) ? <div className="max-h-[calc(100dvh-3rem)] overflow-y-auto">
        {assistance}
      </div> : undefined}
      asideLabel="阅读辅助">
      {!wide && outline}
      {article}
      {topAction}
    </PageShell>}
    </div>
  </>;
}

function ReaderInformation({ category, wide, rows, pending = false, compact = false }: {
  category: EvimedSearchCategory; wide: boolean; rows: readonly Fact[]; pending?: boolean; compact?: boolean;
}) {
  if (compact) return <section data-reader-information="" aria-label={READER[category].information} aria-hidden={pending || undefined}
    className={cn("reader-glass rounded-panel p-4", pending && "motion-safe:animate-pulse")}>
    <h3 className="sr-only">{READER[category].information}</h3>
    <FactList rows={rows} max={6} ruled={false} layout="stacked"
      className={cn("[&_dl]:flex [&_dl]:flex-wrap [&_dl]:gap-x-6 [&_dl>div]:min-w-24 [&_dl>div]:max-w-full",
        pending && "[&_dt]:min-h-5 [&_dt]:before:my-1 [&_dt]:before:block [&_dt]:before:h-3 [&_dt]:before:w-16 [&_dt]:before:rounded [&_dt]:before:bg-surface-2 [&_dt]:before:content-['']")} />
  </section>;
  return <div data-reader-information="" aria-hidden={pending || undefined} className={cn("reader-glass rounded-panel p-4", pending && "motion-safe:animate-pulse")}>
    <Section title={READER[category].information} compact>
      <FactList rows={rows} max={6} ruled={false} layout={wide ? "stacked" : "rows"}
        className={pending ? "[&_dt]:min-h-5 [&_dt]:before:my-1 [&_dt]:before:block [&_dt]:before:h-3 [&_dt]:before:w-16 [&_dt]:before:rounded [&_dt]:before:bg-surface-2 [&_dt]:before:content-['']" : undefined} />
    </Section>
  </div>;
}

function ReaderPlaceholder({ className }: { className?: string }) {
  return <span className={cn("inline-block rounded bg-surface-2", className)} />;
}

/**
 * Component: EvimedSearchReaderSkeleton; owner: H; rules: DS04, DS21, DESIGN.md component adoption.
 * Anatomy: Shared page frame, document heading with optional primary action, utility actions, information and body.
 * Variants: Page or embedded pane; four categories with a wide information rail or compact facts above the body.
 * States: Unknown document fields remain decorative placeholders; one named pending status is announced.
 * Hit area: Page return navigation remains real; placeholder actions and outline entries are inert; the host owns an optional library action slot.
 * Keyboard: Page return navigation remains available; pane loading adds no fake controls or outline targets.
 * Long content: Unknown title/body lengths are estimates; settled content is never clipped to match placeholders.
 * Theme: Existing surface/type/spacing tokens; reduced motion removes the pulse.
 * Responsive: The same ReaderFrame owns gutters, action wrapping, rail and article widths in both states.
 * Verification: Reader and route regressions cover accessible loading and frame reuse; browser geometry and AT remain separate.
 */
export function EvimedSearchReaderSkeleton({ category, backTo, mode = "page", libraryAction }: {
  category: EvimedSearchCategory; backTo: string; mode?: "page" | "pane"; libraryAction?: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const pageWide = useWide();
  const paneNarrow = useContainerNarrow(frame, 1024);
  const wide = mode === "pane" ? !paneNarrow : pageWide;
  const actionWidths = category === "literature" ? ["w-16", "w-16", "w-32", "w-24"] : category === "trials" ? [] : ["w-16", "w-24"];
  const information = <ReaderInformation category={category} wide={wide} compact={(mode === "pane" || Boolean(libraryAction)) && !wide} pending rows={Array.from({ length: 3 }, () => ({
    label: "", value: <ReaderPlaceholder className="h-3 w-3/4" />,
  }))} />;
  return <ReaderFrame category={category} title="正在读取详情" backTo={backTo} wide={wide} mode={mode} containerRef={frame} pending information={information} primaryAction={libraryAction}
    actions={<>
      {actionWidths.length > 0 && <div aria-hidden="true" className="max-w-full space-y-2 motion-safe:animate-pulse">
        <div className="flex flex-wrap items-center gap-1">{actionWidths.map((width, index) => <ReaderPlaceholder key={index} className={cn("h-sm", width)} />)}</div>
      </div>}
      <ReaderPlaceholder className="h-sm w-24 motion-safe:animate-pulse" />
    </>}
    outline={<div aria-hidden="true" className={cn("space-y-1 motion-safe:animate-pulse", !wide && "mb-6")}>
      {["w-3/4", "w-full", "w-2/3"].map((width, index) => <div key={index} className="flex h-sm items-center px-2"><ReaderPlaceholder className={cn("h-3", width)} /></div>)}
    </div>}>
    {[0, 1, 2].map(section => <Section key={section} title="正在读取章节" compact
      className="reader-glass rounded-panel p-4 sm:p-6 [&_h2]:relative [&_h2]:w-24 [&_h2]:text-transparent [&_h2]:before:absolute [&_h2]:before:inset-y-1 [&_h2]:before:left-0 [&_h2]:before:w-full [&_h2]:before:rounded [&_h2]:before:bg-surface-2 [&_h2]:before:content-['']">
      <div className="max-w-measure space-y-3 text-ui leading-relaxed">
        {[0, 1].map(paragraph => <p key={paragraph}>
          {["w-full", "w-full", paragraph ? "w-3/5" : "w-4/5"].map((width, line) => <span key={line}>
            <ReaderPlaceholder className={cn("h-3", width)} />{line < 2 && <br />}
          </span>)}
        </p>)}
      </div>
    </Section>)}
  </ReaderFrame>;
}

/**
 * Component: EvimedSearchReader; owner: H; rules: DS04, DS21, DESIGN.md component adoption.
 * Anatomy: Full title, optional primary library action, quiet utility actions, source facts, outline and original body.
 * Variants: Page or embedded pane; literature, guideline, drug-label and trial readers use the same content frame.
 * States: Source-preserving success or accurate empty body; the route owns loading and failure.
 * Hit area: Shared back/actions and outline controls; a scroll-dependent top control stays outside prose flow.
 * Keyboard: Native page navigation; outline jumps focus the actual heading; top returns focus to the page back link or pane title.
 * Long content: Complete titles and source prose retain natural height and paragraph boundaries; citation typography preserves original text.
 * Theme: Existing document-title and reading roles; shared rounded citation numbers use meta text without increasing line height.
 * Responsive: Page viewport or actual pane width owns the information rail; compact facts and folded outline remain in the reading column.
 * Verification: Reader tests cover original content, responsive outline targets and return focus; live geometry and AT remain separate.
 */
export function EvimedSearchReader({ category, detail, backTo, onSearch, onCollectedChange, onCollectionPendingChange, refreshLabel, mode = "page", libraryAction }: {
  category: EvimedSearchCategory; detail: EvimedSearchDetail; backTo: string;
  onSearch(): void; onCollectedChange(actionRef: string, collected: boolean): void;
  onCollectionPendingChange?(actionRef: string, pending: boolean): void; refreshLabel?: string;
  mode?: "page" | "pane"; libraryAction?: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const pageWide = useWide();
  const paneNarrow = useContainerNarrow(frame, 1024);
  const wide = mode === "pane" ? !paneNarrow : pageWide;
  const article = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const [awayFromTop, setAwayFromTop] = useState(false);
  const prefix = `search-reader-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const { entries, active, select } = useOutline(article, { idPrefix: prefix, refresh: [detail, wide] });
  const content = READER[category];
  const citations = category === "literature" || category === "guidelines";
  const facts = searchDetailFacts(detail);
  const sections = detail.sections.filter(section => section.text.trim());
  const source = evimedSourceUrl(detail.url) ?? (detail.doi ? evimedSourceUrl(`https://doi.org/${encodeURIComponent(detail.doi)}`) : null);
  const outlined = entries.length > 1;
  useLayoutEffect(() => {
    const scroller = top.current?.closest<HTMLElement>(".overflow-y-auto");
    if (!scroller) return;
    const readScroll = () => setAwayFromTop(scroller.scrollTop > 0);
    const measure = () => {
      readScroll();
    };
    measure();
    scroller.addEventListener("scroll", readScroll, { passive: true });
    // The reading column moves when the app sidebar changes width, even without a window resize.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    window.addEventListener("resize", measure);
    return () => {
      scroller.removeEventListener("scroll", readScroll);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [detail, wide, outlined, mode]);
  const information = facts.length > 0 && <ReaderInformation category={category} wide={wide} compact={(mode === "pane" || Boolean(libraryAction)) && !wide} rows={facts} />;
  const toTop = () => {
    if (mode === "pane") {
      top.current?.closest<HTMLElement>(".overflow-y-auto")?.scrollTo({ top: 0 });
      top.current?.querySelector<HTMLHeadingElement>("h2")?.focus({ preventScroll: true });
    } else {
      top.current?.scrollIntoView?.({ block: "start" });
      top.current?.querySelector<HTMLAnchorElement>("a")?.focus({ preventScroll: true });
    }
  };
  const jump = (id: string) => {
    select(id);
    const heading = document.getElementById(id);
    if (heading && article.current?.contains(heading)) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  };
  return <ReaderFrame category={category} title={detail.title || content.label} backTo={backTo} wide={wide} mode={mode} containerRef={frame}
    topRef={top} railRef={rail} articleRef={article} information={information} primaryAction={libraryAction}
    actions={<>
        <EvimedSearchActions category={category} item={{ ...detail, id: detail.id ?? detail.actionRef ?? "" }} compact={false} quiet={mode === "pane" || Boolean(libraryAction)}
          onRefresh={onSearch} refreshLabel={refreshLabel}
          onCollectedChange={value => { if (detail.actionRef) onCollectedChange(detail.actionRef, value); }}
          onCollectionPendingChange={pending => { if (detail.actionRef) onCollectionPendingChange?.(detail.actionRef, pending); }} />
        {source && <a data-reader-source="" href={source} target="_blank" rel="noopener noreferrer" className={buttonClasses({ variant: "text", size: "sm" })}>
          打开原文<ArrowUpRight size={16} aria-hidden="true" />
        </a>}
    </>}
    outline={outlined && <Outline layout={wide ? "inline" : "folded"} entries={entries} active={active ?? entries[0]?.id ?? null} onSelect={jump} label="本页目录" className={wide ? undefined : "mb-6"} />}
    topAction={sections.length > 0 && awayFromTop && <Button onClick={toTop}
      className={cn("z-sticky shadow-e2", mode === "pane" ? "absolute bottom-6 right-6" : "fixed bottom-[max(5rem,env(safe-area-inset-bottom))] right-4 md:right-6")}>
      <ArrowUp size={16} aria-hidden="true" />回到顶部
    </Button>}>
      {sections.map((section, index) => {
        const parts = category === "literature" && /^(摘要|概要|abstract|summary)$/i.test(section.title.trim()) ? structuredAbstract(section.text) : null;
        return <Section key={`${index}-${section.title}`} title={section.title} compact className="reader-glass rounded-panel p-4 sm:p-6" headingClassName="text-text">
          {parts ? parts.map((part, partIndex) => <Section key={partIndex} title={part.title} level="sub" className="mt-4 first:mt-0" headingClassName="text-text-2"><ReaderText text={part.text} citations={citations} /></Section>)
            : <ReaderText text={section.text} citations={citations} />}
        </Section>;
      })}
      {sections.length === 0 && <StateScreen icon={Search} title={content.empty} />}
  </ReaderFrame>;
}
