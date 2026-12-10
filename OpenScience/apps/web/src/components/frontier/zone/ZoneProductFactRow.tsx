import { ArrowUpRight, FileText } from "lucide-react";
import { Link } from "react-router";
import { Disclosure } from "@/components/ui/Disclosure";
import type { ZoneProductFact } from "@/lib/evidenceZoneWorkspaceClient";
import { articlePath } from "./zoneText";
import type { ProductDimension } from "./zoneProductDimensions";

const DATE_LABEL = { event: "事件日期", published: "发布日期", effective: "生效日期" };
const SCOPE_LABEL = { product: "药物相关推荐", indication: "适应证相关指南" };
const PAYMENT_LABEL = { effective: "现行目录", announced: "已发布，待生效" };
const TITLE_LINK = "rounded text-text underline-offset-4 hover:text-link hover:underline focus-visible:outline-focus";
const SOURCE_LINK = "inline-flex min-h-sm items-center gap-1 rounded text-caption font-normal text-link underline-offset-4 hover:underline focus-visible:outline-focus coarse:min-h-11";

/** An index entry and a timeline entry share the same sources and date semantics. */
export function ZoneProductFactRow({ fact, from, dimension }: {
  fact: ZoneProductFact;
  from: { to: string; label: string };
  dimension?: ProductDimension;
}) {
  const sourceParts = [fact.source, fact.agency, fact.region].flatMap(value => value?.split(/\s+·\s+/) ?? []);
  if (fact.date) {
    const date = /^\d{4}-\d{2}-\d{2}T/.test(fact.date) ? fact.date.slice(0, 10) : fact.date;
    sourceParts.push(`${fact.dateKind ? DATE_LABEL[fact.dateKind] : "记录日期"} ${date}`);
  }
  const sourceLine = [...new Set(sourceParts)].join(" · ");
  const descriptors = [...new Set([
    fact.eventLabel,
    fact.recommendationScope && SCOPE_LABEL[fact.recommendationScope],
    fact.reimbursementStatus && PAYMENT_LABEL[fact.reimbursementStatus],
  ].filter(Boolean))].join(" · ");
  const quote = fact.quote?.trim();
  const detail = fact.detail?.trim();
  const summary = detail !== quote ? detail : null;
  const disclosureLabel = summary && quote ? "摘要与原文摘录" : quote ? "原文摘录" : "资料摘要";
  const original = fact.articleId ? fact.url : null;
  const CategoryIcon = dimension?.icon;

  return <li className="flex min-w-0 items-start gap-3 py-5 [overflow-wrap:anywhere]">
    <span aria-hidden="true" className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent">
      <FileText size={16} />
    </span>
    <div className="min-w-0 flex-1">
      <h5 className="max-w-measure-body text-ui font-semibold leading-relaxed text-text">
        {fact.articleId ? <Link to={articlePath(fact.articleId)} state={{ evidenceFrom: from }} className={TITLE_LINK}>{fact.title}</Link>
          : fact.url ? <a href={fact.url} target="_blank" rel="noopener noreferrer" className={TITLE_LINK}>
            {fact.title}<ArrowUpRight size={16} aria-hidden="true" className="ml-0.5 inline align-baseline text-link" />
          </a> : fact.title}
      </h5>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption leading-relaxed">
        {dimension && CategoryIcon && <span className={`inline-flex items-center gap-1 font-semibold ${dimension.ink}`}><CategoryIcon size={16} aria-hidden="true" />{dimension.shortLabel}</span>}
        {descriptors && <span className="rounded-control bg-surface-2 px-2 py-0.5 text-text-2">{descriptors}</span>}
        {sourceLine && <span className="tabular-nums text-text-2">{sourceLine}</span>}
      </div>
      {(summary || quote || original || fact.scopeUrl) && <div className="mt-2 flex flex-wrap items-start gap-x-4 gap-y-1">
        {(summary || quote) && <Disclosure summary={<>{disclosureLabel}<span className="sr-only">，{fact.title}</span></>}
          className="min-w-0 max-w-full open:basis-full" summaryClassName="w-fit text-caption text-link focus-visible:outline-focus coarse:min-h-11">
          <div className="max-w-measure-body space-y-3 pb-1 text-ui leading-relaxed text-text">
            {summary && <p data-prose="" className="whitespace-pre-line">{summary}</p>}
            {quote && <blockquote data-prose="" className="rounded-r-control border-l-2 border-border-control bg-home-rail px-4 py-3 text-text-2">
              <span className="mb-1 block text-caption text-text-2">原文摘录</span>
              <p className="whitespace-pre-line">{quote}</p>
            </blockquote>}
          </div>
        </Disclosure>}
        {original && <a href={original} target="_blank" rel="noopener noreferrer" aria-label={`打开原文：${fact.title}`} className={SOURCE_LINK}>
          原文<ArrowUpRight size={16} aria-hidden="true" />
        </a>}
        {fact.scopeUrl && <a href={fact.scopeUrl} target="_blank" rel="noopener noreferrer" aria-label={`适应证依据：${fact.title}`} className={SOURCE_LINK}>
          适应证依据<ArrowUpRight size={16} aria-hidden="true" />
        </a>}
      </div>}
    </div>
  </li>;
}
