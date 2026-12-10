import { useMemo, useRef, type ReactNode } from "react";
import { CONTAINERS } from "@evimed/design-tokens";
import { Section } from "@/components/ui/Section";
import { List, ListRow } from "@/components/ui/ListRow";
import { EvidenceZoneBackground } from "./EvidenceZoneBackground";
import { normalizeZoneBackground, type EvidenceZone } from "@/lib/evimedEvidenceZoneClient";
import { useContainerNarrow } from "@/lib/useContainerNarrow";
import { cn } from "@/lib/cn";

/**
 * Anatomy: introduction and background reading slots, with a separately composed reference list.
 * Variants: shared by native overview and complete external evidence list.
 * States: loading reserves the introduction, background and reference slots; supplied description or explicit absence follows.
 * Hit area: shared background disclosure and reference buttons.
 * Keyboard: native disclosure and dialog controls; no clickable prose.
 * Long content: complete description preserves paragraphs and line breaks within the 14px reading measure.
 * Theme: existing section, text and surface roles.
 * Responsive: references stand beside wide content and after the main flow in narrow hosts, including nested topic panels.
 * Verification: EvidenceZonePage and Background tests cover visible introduction and references.
 */
export function EvidenceZoneIntroduction({ zone, loading = false, render }: {
  zone?: EvidenceZone;
  loading?: boolean;
  render?: (slots: { introduction: ReactNode; references: ReactNode }) => ReactNode;
}) {
  const background = useMemo(() => normalizeZoneBackground(zone?.raw.background, zone?.id ?? ""), [zone?.raw.background, zone?.id]);
  const paragraphs = useMemo(() => zone?.description.trim().split(/\n\s*\n/).filter(Boolean) ?? [], [zone?.description]);
  return <EvidenceZoneBackground background={background} render={({ body, references }) => {
    const pending = loading && !zone;
    const introduction = pending ? <div role="status" aria-label="正在加载专区介绍">
      <div aria-hidden="true" className="motion-safe:animate-pulse">
        <Section title="专区介绍" headingClassName="text-body leading-6"><LoadingParagraph /></Section>
        <div className="mt-6"><Section title="领域背景" headingClassName="text-body leading-6">
          <div className="max-w-measure space-y-4"><LoadingParagraph /><div className="h-sm w-36 rounded bg-surface-2" /></div>
        </Section></div>
      </div>
    </div> : zone ? <>
      <Section title="专区介绍" headingClassName="text-body leading-6">
        <div data-prose="" className="max-w-measure space-y-3 break-words text-pretty text-ui text-text">
          {paragraphs.length ? paragraphs.map((paragraph, index) => <p key={index} className="whitespace-pre-line">{paragraph}</p>) : <p className="text-text-3">该专区暂未填写介绍。</p>}
        </div>
      </Section>
      {body && <div className="mt-6">{body}</div>}
    </> : null;
    const companion = pending ? <div aria-hidden="true" className="motion-safe:animate-pulse"><Section title="参考资料" headingClassName="text-body leading-6 text-text-2">
      <List className="max-w-measure-body space-y-1">{[0, 1, 2].map(index => <ListRow key={index} className="gap-2 px-0 py-2" chevron={false} muted
        leading={<span className="flex h-5 w-5 self-start items-center"><span className="h-3 w-3 rounded bg-surface-2" /></span>}
        title={<LoadingParagraph />}
        meta={<span className="inline-block h-3 w-3/5 rounded bg-surface-2" />} />)}</List>
    </Section></div> : references;
    return render ? render({ introduction, references: companion })
      : <EvidenceZoneReadingLayout references={companion}>{introduction}</EvidenceZoneReadingLayout>;
  }} />;
}

function LoadingParagraph() {
  return <div className="max-w-measure text-ui"><span className="inline-block h-3.5 w-full rounded bg-surface-2" /><br /><span className="inline-block h-3.5 w-4/5 rounded bg-surface-2" /></div>;
}

/**
 * Anatomy: main reading flow and an independent reference companion.
 * Variants: a stable wide main column with optional references, or references following all main content.
 * States: children retain their independent loading, errors and disclosure state.
 * Hit area: supplied evidence and citation controls.
 * Keyboard: ordinary main-column order followed by reference controls.
 * Long content: long references cannot reserve blank space before main-column evidence.
 * Theme: existing spacing and border roles.
 * Responsive: only host width controls the columns; absent references leave main width and alignment unchanged.
 * Verification: source-route tests and collapsed/expanded browser geometry checks.
 */
export function EvidenceZoneReadingLayout({ references, children }: { references?: ReactNode; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const narrow = useContainerNarrow(host, CONTAINERS.read);
  return <div ref={host} className={cn("grid min-w-0 items-start gap-6", !narrow && "grid-cols-3 gap-8")}>
    <div className={cn("min-w-0", !narrow && "col-span-2")}>{children}</div>
    {references && <aside aria-label="专区参考资料" className={cn("min-w-0", "rounded-panel bg-surface p-4 sm:p-5")}>{references}</aside>}
  </div>;
}
