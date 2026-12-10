import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, useLocation } from "react-router";
import { ArrowUpRight, MessageSquareText, MoreHorizontal, RefreshCw, Star } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  fetchFrontierAbstractZh,
  frontierErrorMessage,
  type FrontierBody,
  type FrontierBrief,
  type FrontierItem,
  type FrontierItemDetail,
  type FrontierMedia,
  type FrontierPlatform,
  type FrontierQuoted,
} from "@/lib/frontierClient";
import { Button } from "@/components/ui/Button";
import { FactList } from "@/components/ui/FactList";
import { filterChipClasses } from "@/components/ui/FilterChips";
import { IconButton } from "@/components/ui/IconButton";
import { List, ListRow } from "@/components/ui/ListRow";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Note } from "@/components/ui/Note";
import { Outline, type OutlineEntry } from "@/components/ui/Outline";
import { ScoreBars, ScorePill } from "@/components/ui/Score";
import { Tag } from "@/components/ui/Tag";
import { Toolbar } from "@/components/ui/Toolbar";
import { Tooltip } from "@/components/ui/Tooltip";
import { cardFacts } from "./frontierFacts";
import { FrontierLightbox } from "./FrontierLightbox";
import { FrontierSourceAvatar } from "./FrontierSourceAvatar";
import { rememberFrontierPosition, useFrontierOrigin } from "./frontierReadingState";
import { zonePath } from "./zoneLinks";
import {
  CARD_FLAG_KEYS,
  EXTERNAL,
  INLINE_ACTION,
  PLATFORM_LABELS,
  PRACTICE_LABEL,
  SCORE_LABEL,
  dateClock,
  evidenceTag,
  industryKindTag,
  isSocialItem,
  originalLinkLabel,
  sameAddress,
  scoreBand,
  scoreBreakdown,
  shortDate,
  shortUrl,
  sinceText,
  splitUrls,
  statedDayKey,
} from "./frontierText";

/*
 * The article reader's blocks (owner, 2026-10-22: the reader reads like AIHOT's detail page — a lead, 推荐理由 with AI 评分, the full
 * text with its AI translation and a 中文 / 原文 switch, the pictures, the quoted post, 专科 and 标签, 事件后续; later that evening the
 * lead set a size above the text as AIHOT sets it, an 「AI 解读」 where the material supported one (deleted 2026-10-27, below), and a full text with its sections;
 * 2026-10-23 the right column of actions and notes, a text that reads its addresses, lists and quotes, and a reading size).
 * The shapes follow AIHOT's `routes/item.tsx` and `features/item/*` (MIT). The type is EviMed's, set again on 2026-10-26 (owner:
 * 「字体大小 间距啥的都再处理处理」 — the three AI blocks were 20, 16 and 18 px side by side on a wide screen). The compact reader
 * (owner, 2026-11-13) uses a balanced sans title at 20 / 600 and lead/points/text at 14 / 1.625 in one 640 px measure; section
 * headings and AI-brief field labels use 14 / 600, while source/date metadata and rail labels use 12 / 400. The text itself is a view of
 * its own (owner, 2026-10-26: 「查看正文，在右上角地方啥的就行了，不要再弄到 AI 解读的下边去了」): the second option of the toolbar's
 * switch swaps the AI blocks for the whole text, at the same 14 px on every width, with semibold section headings and a 600 run-in heading of a
 * structured abstract's paragraph (「Background:」), as a journal sets it. On 2026-10-27 (owner, after the box of five controls in the
 * column's corner and a 「就此提问」 list under it) the actions became one toolbar row under the title, the right column starts at 推荐理由,
 * and the questions are the chips of 「继续追问」 at the article's end; and 「AI 解读」 was deleted with its pipeline step and its field of
 * the item API (owner: it said again what the lead and the 要点 say, in a third block).
 *
 * On 2026-10-31 (owner: 「查看正文和打开原文是重复了……打开原文应该是列在AI导读里……像腾讯的公众号，题目、内容，底下一个阅读原文」) the page
 * became what a WeChat article is: the title, the content, and at its foot one plain 「阅读原文 ↗」 (`ReaderOriginal`; a post's is 「在小红书查看原帖」)
 * in both views. The toolbar was the switch and the actions both, and 「打开原文」 beside 「查看正文」 read as two ways to the same text; now the
 * band's one row is the switch alone (「速读 | 正文」: the lead is 「速读」 where it was 「AI 导读」, and the text view is named by what it is, with
 * no verb), and ☆ ⋯ 深入研究 are the title row's. An item with no switch has no band row. 「AI 要点」 keeps its name: it is the page's one
 * statement that what is above it was machine-written.
 *
 * Every block is drawn from what the server sent and only that: a field it could not fill is null and its block is not on the page.
 */

/** The address's site, for the 来源 line (「nejm.org」). */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------- moved here */

/**
 * The way out of the page: one plain link at the foot of the article's content — after the lead and the 要点, or after the text, its pictures
 * and the quoted post — in both views and nowhere else (owner, 2026-10-31: 「阅读原文」 under a WeChat article's content). A post's is
 * the platform's own (「在小红书查看原帖」). It opens the address the title's record names, in a new tab, and is read by the page's tracking
 * as the original opened. It replaces the toolbar's 「打开原文」 button, the bar's, and the 「阅读来源」 line an item with no Chinese title had over
 * its text; how a text was made is never said here (G5, 2026-10-25).
 * Anatomy: Original-source link in a quiet rounded footer surface.
 * Variants: Platform-aware original-post or original-article label.
 * States: Supplied source URL; no extra request or mutation.
 * Hit area: Native external link with shared inline target.
 * Keyboard: Native link activation.
 * Long content: Label remains readable and can wrap.
 * Theme: Neutral footer surface and blue link.
 * Responsive: Surface fills the reading column.
 * Verification: FrontierArticlePage source-link tests.
 */
export function ReaderOriginal({ item, standalone = false, className }: {
  item: Pick<FrontierItem, "platform" | "url"> & { source?: { name: string } };
  standalone?: boolean;
  className?: string;
}) {
  if (standalone) {
    const host = shortUrl(item.url);
    return (
      <Note className={cn("max-w-measure-body rounded-panel border border-faint bg-surface-1 p-5", className)} action={
        <span className="flex flex-wrap items-center gap-3">
          <a href={item.url} {...EXTERNAL} className={cn(INLINE_ACTION, "group/orig gap-1.5 rounded-control border border-border bg-surface px-3 py-1.5 font-semibold text-link hover:border-accent")}>
            <span>{originalLinkLabel(item)}</span>
            <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 transition-transform duration-fast group-hover/orig:translate-x-0.5 group-hover/orig:-translate-y-0.5" />
          </a>
          {host && <span className="text-caption text-text-3">{host}</span>}
        </span>
      }>
        该条动态为外部来源快讯{item.source?.name ? `（${item.source.name}）` : ""}，当前未收录全文正文。你可以直接前往原始页面阅读，或点击“让 AI 深入研究”展开溯源分析。
      </Note>
    );
  }
  const host = hostOf(item.url);
  return (
    <p data-reader-original="" className={cn("flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface-1 px-4 py-3 transition-colors duration-fast hover:border-border-control", className)}>
      <a href={item.url} {...EXTERNAL} className={cn(INLINE_ACTION, "group/orig -ml-1.5 gap-1.5 px-1.5 font-semibold text-link")}>
        <span>{originalLinkLabel(item)}</span>
        <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 transition-transform duration-fast group-hover/orig:translate-x-0.5 group-hover/orig:-translate-y-0.5" />
      </a>
      {host && <span className="text-caption text-text-3">{host}</span>}
    </p>
  );
}

/** The free full text, when it is not the page the title already opens. */
export function freeFullText(item: Pick<FrontierItem, "openAccess" | "url">): string | null {
  return item.openAccess?.pdfUrl && item.openAccess.pdfUrl !== item.url ? item.openAccess.pdfUrl : null;
}

/**
 * When it was published, as the source gave it: the moment (Beijing time) where it gave one, the day it stated where it gave only the
 * day (the date it is stored at, in UTC), nothing where the date is our own guess (`inferred`).
 */
export function publishedLabel(item: Pick<FrontierItem, "publishedAt" | "datePrecision">): string | null {
  if (!item.publishedAt) return null;
  if (item.datePrecision === "instant") return dateClock(item.publishedAt) || null;
  if (item.datePrecision === "day") {
    const key = statedDayKey(item.publishedAt);
    return key ? shortDate(key) : null;
  }
  return null;
}

/** A literature item that may have an abstract; the no-abstract flag says when it does not. */
export function abstractOffered(item: FrontierItem): boolean {
  if (item.flags.some((flag) => flag.key === "no-abstract")) return false;
  return Boolean(item.doi || item.pmid) || item.sourceType === "journal" || item.sourceType === "preprint";
}

/* ---------------------------------------------------------------- language */

export type ReaderLanguage = "zh" | "original";
const LANGUAGE_KEY = "evimed:frontier-reader-language";

/** 中文 or 原文, as the reader last chose it in this session (AIHOT keeps it in the address; here one choice holds for every article). */
export function useReaderLanguage(): [ReaderLanguage, (language: ReaderLanguage) => void] {
  const [language, setLanguage] = useState<ReaderLanguage>(() => {
    try { return sessionStorage.getItem(LANGUAGE_KEY) === "original" ? "original" : "zh"; } catch { return "zh"; }
  });
  const choose = useCallback((next: ReaderLanguage) => {
    setLanguage(next);
    try { sessionStorage.setItem(LANGUAGE_KEY, next); } catch { /* a session that cannot store keeps the choice for this page */ }
  }, []);
  return [language, choose];
}

/* ------------------------------------------------------------------ blocks */

/** Section headings share the prose size; the rail's auxiliary labels stay compact and clearly anchored. */
const SECTION_LABEL = "text-ui font-semibold text-title-ink";
const RAIL_LABEL = "text-caption text-text-2";

function Block({ label, labelClassName, labelHidden = false, aside, ruled = false, dataAttr, className, children }: {
  label: ReactNode;
  labelClassName?: string;
  /**
   * The label is said by a screen reader only and takes no row: the view's own tab names the block, and a row of its height over the
   * first block was the dead space under the switch (owner, 2026-10-31). Not with an `aside`, which needs the row.
   */
  labelHidden?: boolean;
  aside?: ReactNode;
  /** A hairline above it, where the block starts a new part of the page. */
  ruled?: boolean;
  dataAttr?: "lead";
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-reader-lead={dataAttr === "lead" ? "" : undefined} className={cn(ruled && "border-t border-border pt-5", className)}>
      {labelHidden && !aside ? <h2 id={id} className="sr-only">{label}</h2> : (
        <div className="mb-3 flex min-h-sm flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 id={id} className={labelClassName ?? SECTION_LABEL}>{label}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * The line over the text: who said it — the account for a post, the institution for anything else, with an article's own author —
 * its handle, the platform, when, and how long ago; then what the item is (a safety alert, EviMed's own, its evidence type, a
 * retraction or a preprint), as the card says it.
 * Anatomy: Displayed publisher/avatar, author/date metadata and source-status labels.
 * Variants: Publisher or social account identity, with optional practice and evidence labels.
 * States: Metadata reflects the supplied article and source precision.
 * Hit area: Noninteractive identity and static labels.
 * Keyboard: No new focus stop.
 * Long content: Metadata wraps without hiding source/status information.
 * Theme: Neutral source identity with semantic safety and practice labels.
 * Responsive: Metadata wraps beside the fixed identity tile.
 * Verification: FrontierArticlePage byline tests and source-avatar tests.
 */
export function ReaderByline({ item, className }: { item: FrontierItem; className?: string }) {
  const social = isSocialItem(item);
  const name = social && item.author ? item.author.name : item.source.name;
  const byline = !social && item.author && item.author.name !== item.source.name ? item.author.name : null;
  const handle = social ? item.author?.handle ?? null : null;
  const platform = item.platform ? PLATFORM_LABELS[item.platform] : null;
  // The source's own date where it gave one; where it gave none, or the date is our own guess (`inferred`), when we took the item in.
  const stated = publishedLabel(item);
  const at = stated && item.publishedAt ? item.publishedAt : item.timelineAt;
  const when = stated ?? `收录于 ${dateClock(item.timelineAt)}`;
  const since = sinceText(at);
  const evidence = bylineEvidence(item);
  // What the item is (ct-write 2026-10-24): its genre, except a safety alert's, which 「安全警示」 says already.
  const genre = item.safetyAlert && item.genre === "safety" ? null : item.genreLabel;
  // 行业动态 says its kind beside the genre (c5-biz 2026-10-26).
  const kind = industryKindTag(item);
  const flags = item.flags.filter((flag) => CARD_FLAG_KEYS.has(flag.key));
  const parts = [
    <span key="name" className="text-text">{name}</span>,
    ...(byline ? [<span key="byline">{byline}</span>] : []),
    ...(handle ? [<span key="handle">@{handle}</span>] : []),
    ...(platform ? [<span key="platform">{platform}</span>] : []),
    ...(when ? [<time key="when" dateTime={at} className="tabular-nums">{when}</time>] : []),
    ...(since ? [<span key="since">{since}</span>] : []),
    ...flags.filter((flag) => flag.key !== "retracted").map((flag) => <span key={flag.key}>{flag.label}</span>),
  ];
  return (
    <div className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-text-3", className)}>
      <FrontierSourceAvatar source={item.source} name={name} size="md" className="mr-1" />
      {item.safetyAlert && <Tag tone="safety">安全警示</Tag>}
      {flags.filter((flag) => flag.key === "retracted").map((flag) => <Tag key={flag.key} tone="safety">{flag.label}</Tag>)}
      {parts.map((part, index) => (
        <span key={part.key} className="inline-flex items-center gap-x-1.5">
          {index > 0 && <span aria-hidden="true">·</span>}
          {part}
        </span>
      ))}
      {item.source.platformProduced && <Tag>EviMed 出品</Tag>}
      {genre && <Tag>{genre}</Tag>}
      {kind && <Tag>{kind}</Tag>}
      {evidence && <Tag>{evidence}</Tag>}
      {item.practice && <Tag tone="accent">{PRACTICE_LABEL}</Tag>}
    </div>
  );
}

/** Evidence types the genre's label already says: a guideline's, a regulator's decision, a safety notice, a company's release. */
const GENRE_SAYS_EVIDENCE: ReadonlySet<string> = new Set(["guideline", "regulatory-decision", "safety-notice", "press-release"]);

/**
 * The byline's evidence tag beside the genre: a study's design (「RCT」「队列与病例对照」), never one the genre already names, and none
 * for a roundup, whose stories each have their own.
 */
export function bylineEvidence(item: FrontierItem): string | null {
  if (item.genre === "roundup") return null;
  return item.evidenceType && GENRE_SAYS_EVIDENCE.has(item.evidenceType) ? null : evidenceTag(item);
}

/** The name of a block the model wrote (「速读」, 「AI 要点」): in the accent, where every other block names itself in grey. */
const AI_LABEL = "text-ui font-semibold text-accent";
const BRIEF_LABEL = AI_LABEL;

/**
 * 「速读」 (「AI 导读」 until 2026-10-31, owner): one paragraph, answer first, at the same 14 px / 1.625 as the points — the first
 * thing read, and plainly not the article. It is the default view of the page; the 要点 under it says it was machine-written.
 * Anatomy: Labelled lead paragraph in a rounded AI annotation surface.
 * Variants: Visible label or accessible label when the selected tab already names the lead.
 * States: Supplied lead only; no invented fallback paragraph.
 * Hit area: Reading text, no controls.
 * Keyboard: No additional focus stop.
 * Long content: Preserved paragraphs wrap at the reading measure.
 * Theme: Violet annotation ground with neutral body text.
 * Responsive: Shared inset adapts to narrow reading columns.
 * Verification: FrontierArticlePage written/text-view tests.
 */
export function ReaderLead({ text, className, named = false }: { text: string; className?: string; named?: boolean }) {
  // `named`: the toolbar's 「速读」 tab already names this view right above it (owner, 2026-10-27: the same words twice read as two things),
  // so the heading is for a screen reader only and has no row.
  return (
    <Block label="速读" labelClassName={AI_LABEL} labelHidden={named} dataAttr="lead" className={cn("rounded-panel bg-ai-soft p-5 sm:p-6", className)}>
      <p data-prose="" className="max-w-measure-body whitespace-pre-line break-words text-pretty text-ui leading-relaxed text-text">{text}</p>
    </Block>
  );
}

const articlePath = (id: string) => `/app/frontier/items/${encodeURIComponent(id)}`;

/**
 * 「AI 要点」 (ct-write 2026-10-24; a soft panel since 2026-10-27, owner: the old one was a table of ruled rows with the label in a
 * column of its own and the words beside it): under the 速读, the item's facts as the fields its genre is read by — a paper's 研究问题,
 * 设计与对象, 主要结果, 安全性, 局限; a policy's 发文机关与文号, 核心内容, 适用对象, 时间节点; a deal's 事件, 交易与金额, 资产与阶段.
 * One rounded panel on the page's one grey step (`surface-1`, no border), the fields stacked — the semibold label over its words
 * at 14 px with relaxed leading, accented semibold labels and a faint rule between two fields — with a few items as compact bullets whose marks are the accent, and the numbers
 * tabular. The source's own words (作者结论, 推荐意见, 警示原文 …) close the panel as a quotation with a thin rule at its left, the
 * original as written and its Chinese under it; a reading of another report opens with 「解读的研究」, which is that report's article.
 */
export function ReaderBrief({ brief, item, className }: { brief: FrontierBrief; item: FrontierItemDetail; className?: string }) {
  const origin = useFrontierOrigin();
  const location = useLocation();
  const state = { ...origin, evidenceFrom: { to: `${location.pathname}${location.search}`, label: item.title } };
  const quoteLang = brief.quote && brief.quote.zh && item.lang !== "und" ? item.lang : undefined;
  // The report a reading reads, as its own article, with the reading's own words about it under the link: one field, not two.
  const subject = brief.about ? brief.points.find((point) => point.key === "subject") ?? null : null;
  const points = subject ? brief.points.filter((point) => point !== subject) : brief.points;
  const fields = Boolean(brief.about) || points.length > 0;
  return (
    <Block label="AI 要点" labelClassName={AI_LABEL} className={className}>
      <div data-prose="" data-reader-brief="" className="max-w-measure-body rounded-card bg-surface-1 px-5 sm:px-6">
        {/* One rule for the page (owner, 2026-10-27; the walk counts border kinds): the panel's dividers are the hairline the right
            column's blocks and the ruled sections use, and the quote has no rule of its own — its label sets it apart. */}
        <dl className="divide-y divide-border">
          {brief.about && (
            <div className="py-4">
              <dt className={BRIEF_LABEL}>解读的研究</dt>
              <dd className="mt-1 min-w-0 break-words text-ui leading-relaxed tabular-nums text-text">
                <Link to={articlePath(brief.about.publicId)} state={state} className="rounded text-link hover:underline">《{brief.about.title}》</Link>
                {subject?.text && <p className="mt-1 text-text-2">{subject.text}</p>}
              </dd>
            </div>
          )}
          {points.map((point) => (
            <div key={point.key} className="py-4">
              <dt className={BRIEF_LABEL}>{point.label}</dt>
              <dd className="mt-1 min-w-0 break-words text-ui leading-relaxed tabular-nums text-text">
                {point.text ?? (point.items.length === 1 ? point.items[0] : (
                  <ul className="list-disc space-y-1 pl-5 marker:text-accent">{point.items.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
                ))}
              </dd>
            </div>
          ))}
        </dl>
        {brief.quote && (
          <figure className={cn("py-4", fields && "border-t border-border")}>
            <figcaption className={BRIEF_LABEL}>{brief.quote.label}</figcaption>
            <blockquote lang={quoteLang} className="mt-1 break-words text-ui leading-relaxed text-text-2">{brief.quote.text}</blockquote>
            {brief.quote.zh && <p className="mt-1 break-words text-ui leading-relaxed text-text-2">{brief.quote.zh}</p>}
          </figure>
        )}
      </div>
    </Block>
  );
}

/**
 * A post — X, 微博, 小红书 … — whose text is short and is the item itself: shown whole beside what was written about it, with no switch.
 * A 公众号 article is an article.
 */
export function isPost(item: Pick<FrontierItem, "platform">): boolean {
  return isSocialItem(item) && item.platform !== "wechat";
}

/**
 * What an item's text is called (ct-write W6): an abstract 「摘要」, a journal's or a preprint server's own full text 「全文」, anything
 * else — a news report of a paper included — 「正文」: the name of the toolbar's second view and of its block.
 */
export function readerTextKind(item: Pick<FrontierItem, "sourceType">, body: Pick<FrontierBody, "source">): "正文" | "摘要" | "全文" {
  if (body.source === "abstract") return "摘要";
  return body.source === "body" && (item.sourceType === "journal" || item.sourceType === "preprint") ? "全文" : "正文";
}

/**
 * One block of a text as the reader sets it: a section heading of a full text; a paragraph — an abstract's with its own heading run in
 * at its start (`runIn`, 「Background:」 / 「背景：」); a list (its lines all start 「1.」「1、」「•」「-」); a quotation (it starts 「> 」);
 * or a source line — an address on a paragraph of its own and the short lines that name it, drawn as one small line.
 */
export type ReaderParagraph =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; runIn: string | null; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "source"; words: string[]; url: string };

/** A full text's section heading: a paragraph of its own written `## Heading` (rt-contract); nothing else starts so. */
const SECTION = /^##[ \t]+(\S.*)$/;
/**
 * A structured abstract's paragraph, `Heading: text` (rt-contract): at most forty characters before the first colon, an ASCII colon
 * followed by a space (so a link or a clock is not one) or a full-width one, and text after it. A heading is a name, so what holds a
 * sentence's end (「HR 0.82 (95% CI:」) is not one.
 */
const RUN_IN = /^([^:：\n]{1,40}?)(:[ \t]+|：[ \t]*)(?=\S)/u;
const SENTENCE_END = /[.。!?！？;；]/;
/** A list's line: a number and 「.」 or 「、」 (not a decimal), or a bullet — and its words after. */
const LIST_LINE = /^\s*(?:(\d{1,3})(?:[.．](?!\d)|[、)）])\s*|[•·▪●◦]\s*|[-*]\s+)(\S.*)$/u;
/** A paragraph that is nothing but an address. */
const ONLY_URL = /^https?:\/\/\S+$/;
/** A line short enough to be a source's name or its lead-in (「（美国FDA网站）」「原文链接：」): a position-and-length rule, not a word list. */
const SOURCE_WORDS_MAX = 30;
const ANY_SENTENCE_END = /[。！？.!?]/;

/** Lines that are all of one list — all numbered or all bulleted — as that list; null otherwise. */
function listOf(lines: readonly string[]): ReaderParagraph | null {
  const listed = lines.map((line) => LIST_LINE.exec(line));
  if (lines.length === 0 || !listed.every(Boolean)) return null;
  const ordered = listed.every((match) => match![1] !== undefined);
  if (!ordered && !listed.every((match) => match![1] === undefined)) return null;
  return { kind: "list", ordered, start: ordered ? Number(listed[0]![1]) : 1, items: listed.map((match) => match![2].trim()) };
}

/** One paragraph, as its own shape: a quotation, a list (or the line that leads into one, then the list), or words. */
function paragraphOf(part: string, abstract: boolean): ReaderParagraph[] {
  const lines = part.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.every((line) => /^>\s?/.test(line))) {
    return [{ kind: "quote", text: lines.map((line) => line.replace(/^>\s?/, "")).join("\n") }];
  }
  const list = listOf(lines);
  if (list) return [list];
  // 「本次发布实现了：」 and two or more items under it: the line, then the list.
  const after = lines.length >= 3 ? listOf(lines.slice(1)) : null;
  if (after && !LIST_LINE.test(lines[0])) return [{ kind: "paragraph", runIn: null, text: lines[0] }, after];
  const runIn = abstract ? RUN_IN.exec(part) : null;
  if (runIn && !SENTENCE_END.test(runIn[1])) {
    const heading = runIn[1].trim();
    return [{ kind: "paragraph", runIn: `${heading}${runIn[2].trim()}`, text: `${runIn[2].startsWith(":") ? " " : ""}${part.slice(runIn[0].length)}` }];
  }
  return [{ kind: "paragraph", runIn: null, text: part }];
}

/** A short paragraph that may name the address after it: plain words, at most 30 characters, no sentence's end, no address. */
function namesSource(block: ReaderParagraph | undefined): block is { kind: "paragraph"; runIn: null; text: string } {
  return block?.kind === "paragraph" && block.runIn === null && block.text.length <= SOURCE_WORDS_MAX
    && !ANY_SENTENCE_END.test(block.text) && !/https?:\/\//.test(block.text);
}

/**
 * The text's blocks, split at blank lines; with `abstract`, each paragraph's run-in heading found. An address on a paragraph of its
 * own takes up to two short paragraphs right before it into one source line; where it is the item's own address (`ownUrl`) the line
 * is dropped, because the end of the article has it.
 */
export function readerParagraphs(text: string, { abstract = false, ownUrl }: { abstract?: boolean; ownUrl?: string } = {}): ReaderParagraph[] {
  const blocks = text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean).flatMap((part): ReaderParagraph[] => {
    const [first, ...lines] = part.split("\n");
    const section = SECTION.exec(first.trim());
    if (section) {
      // A heading the text runs straight on from keeps its text as the paragraph under it.
      const after = lines.join("\n").trim();
      return [{ kind: "heading", text: section[1].trim() }, ...(after ? readerParagraphs(after, { abstract, ownUrl }) : [])];
    }
    return paragraphOf(part, abstract);
  });
  const out: ReaderParagraph[] = [];
  for (const block of blocks) {
    const address = block.kind === "paragraph" && block.runIn === null && ONLY_URL.test(block.text.trim()) ? splitUrls(block.text.trim()) : null;
    const url = address && address.length === 1 && typeof address[0] !== "string" ? address[0].url : null;
    if (!url) { out.push(block); continue; }
    const words: string[] = [];
    while (words.length < 2 && namesSource(out[out.length - 1])) words.unshift((out.pop() as { text: string }).text.trim());
    if (ownUrl && sameAddress(url, ownUrl)) continue;
    out.push({ kind: "source", words, url });
  }
  return out;
}

/** An address in the text: its site and the start of its path, the whole address its tooltip, opening in a new tab. */
function TextLink({ url }: { url: string }) {
  return (
    <Tooltip content={url}>
      <a href={url} {...EXTERNAL} className="rounded text-accent underline decoration-1 underline-offset-2 [overflow-wrap:anywhere]">
        {shortUrl(url)}<span aria-hidden="true"> ↗</span>
      </a>
    </Tooltip>
  );
}

/** Words with their addresses as links. */
function Linked({ text }: { text: string }) {
  return <>{splitUrls(text).map((piece, index) => (typeof piece === "string" ? piece : <TextLink key={index} url={piece.url} />))}</>;
}

/** The ids a text's section headings take, in order: the contents (`readerOutline`) and the text agree on them. */
const sectionId = (prefix: string, index: number) => `${prefix}-sec-${index + 1}`;

/** What a text shows in a language: the Chinese, the original, or whichever there is. */
export function shownText(text: FrontierBody, language: ReaderLanguage): { showing: ReaderLanguage; text: string; switchable: boolean } {
  const switchable = Boolean(text.zh && text.original && text.zhKind === "translation");
  const showing: ReaderLanguage = !text.zh ? "original" : !text.original ? "zh" : switchable ? language : "zh";
  return { showing, switchable, text: (showing === "zh" ? text.zh : text.original) ?? "" };
}

/** A text's contents: its section headings, with the ids the text gives them (`ReaderText` with the same `idPrefix`). */
export function readerOutline(text: FrontierBody, language: ReaderLanguage, idPrefix: string): OutlineEntry[] {
  return readerParagraphs(shownText(text, language).text).filter((block): block is { kind: "heading"; text: string } => block.kind === "heading")
    .map((block, index) => ({ id: sectionId(idPrefix, index), text: block.text, level: 2 }));
}

/**
 * The text itself — the article or the post (`正文`), or a paper's abstract (`摘要`) — in Chinese or in the original, whole: it is the
 * view the reader asked for (the toolbar's 「正文」), or a post, which is short and is the item. Where there is a translation and an original the
 * block's row has 中文 · 原文 and names what is on screen (「正文 · AI 翻译」, 「正文 · 原文」); a translation the server says is partial
 * says so once, with the way to the whole original. A full text's `## ` paragraphs are its section headings, in either language; an
 * abstract's paragraph that starts with its own heading has it set in 600; lists and quotations are set as such, and a bare address is a
 * short link.
 */
export function ReaderText({ kind, text, lang, language, onLanguage, ownUrl, idPrefix, named = false, className }: {
  kind: "正文" | "摘要" | "全文";
  text: FrontierBody;
  /** The original's language (`lang` on its paragraphs); `und` is not said. */
  lang: string;
  language: ReaderLanguage;
  onLanguage: (language: ReaderLanguage) => void;
  /** The item's own address: a paragraph that is only it is not drawn. */
  ownUrl?: string;
  /** The ids its section headings take (`readerOutline`). */
  idPrefix?: string;
  /** The toolbar's tab already says 「正文」 right above: a heading that says no more than it takes no row (it stays for a screen reader). */
  named?: boolean;
  className?: string;
}) {
  const { showing, switchable, text: shown } = shownText(text, language);
  const translated = showing === "zh" && text.zhKind === "translation";
  const originalIsChinese = /^zh/i.test(lang);
  const label = translated ? `${kind} · AI 翻译` : showing === "original" && !originalIsChinese && text.zhKind !== "original-zh" ? `${kind} · 原文` : kind;
  const blocks = readerParagraphs(shown, { abstract: kind === "摘要", ownUrl });
  const languages = switchable ? (
    <Toolbar label="语言" filters={[{
      kind: "chips", label: `${kind}语言`, pinned: true, value: showing,
      options: [{ value: "zh", label: "中文" }, { value: "original", label: "原文" }],
      onChange: (next) => onLanguage(next === "original" ? "original" : "zh"),
    }]} />
  ) : null;
  const textLang = showing === "original" && lang !== "und" ? lang : undefined;
  let headings = 0;
  return (
    <Block label={label} labelHidden={named && label === kind} className={className} aside={languages ?? undefined}>
      {translated && !text.complete && text.original && (
        <Note className="mb-4" action={<Button variant="text" size="sm" onClick={() => onLanguage("original")}>看原文</Button>}>译文尚不完整</Note>
      )}
      <div data-prose="" lang={textLang} className="max-w-measure-body space-y-5 text-pretty text-ui leading-relaxed text-text">
        {blocks.map((part, index) => {
          if (part.kind === "heading") {
            const id = idPrefix ? sectionId(idPrefix, headings) : undefined;
            headings += 1;
            return <h3 key={index} id={id} className="break-words pt-5 text-body font-semibold text-title-ink first:pt-0">{part.text}</h3>;
          }
          if (part.kind === "list") {
            const items = part.items.map((item, at) => <li key={at} className="break-words pl-1"><Linked text={item} /></li>);
            return part.ordered
              ? <ol key={index} start={part.start} className="list-decimal space-y-1.5 pl-6">{items}</ol>
              : <ul key={index} className="list-disc space-y-1.5 pl-6">{items}</ul>;
          }
          if (part.kind === "quote") {
            return <blockquote key={index} className="whitespace-pre-line break-words rounded-r-card border-l-2 border-accent bg-surface-1 py-2.5 pl-4 pr-4 text-text-2"><Linked text={part.text} /></blockquote>;
          }
          if (part.kind === "source") {
            return (
              <p key={index} className="break-words text-caption text-text-3">
                {part.words.map((words) => `${words} `).join("")}<TextLink url={part.url} />
              </p>
            );
          }
          return <p key={index} className="whitespace-pre-line break-words">{part.runIn && <span className="font-semibold">{part.runIn}</span>}<Linked text={part.text} /></p>;
        })}
      </div>
    </Block>
  );
}

type AbstractState = { kind: "loading" } | { kind: "ready"; zh: string | null; original: string | null } | { kind: "error"; message: string };

/**
 * A paper's abstract where the item has no full text: the shared Chinese abstract — written once, on the first request, and then read by
 * everyone (plan §10.3.6) — beside the original. Where the Chinese cannot be written (the budget, a failed number check, a server
 * that does not offer it) the original stands alone under its own name; where there is no abstract at all there is no block.
 */
export function ReaderAbstract({ item, language, onLanguage, onEmpty, named = false, className }: {
  item: FrontierItemDetail;
  language: ReaderLanguage;
  onLanguage: (language: ReaderLanguage) => void;
  /** The server has no abstract after all, in either language: the page takes its switch away (its view would be empty). */
  onEmpty?: () => void;
  /** The toolbar's 「摘要」 tab names the block (see `ReaderText`). */
  named?: boolean;
  className?: string;
}) {
  const ask = !item.abstractZh && abstractOffered(item);
  const [state, setState] = useState<AbstractState>(() => (ask ? { kind: "loading" } : { kind: "ready", zh: item.abstractZh, original: item.abstract }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!ask) return undefined;
    let active = true;
    setState({ kind: "loading" });
    fetchFrontierAbstractZh(item.id).then(
      (answer) => { if (active) setState({ kind: "ready", zh: answer?.abstractZh ?? null, original: answer?.abstract ?? item.abstract }); },
      (error: unknown) => { if (active) setState({ kind: "error", message: frontierErrorMessage(error) }); },
    );
    return () => { active = false; };
  }, [ask, item.id, item.abstract, attempt]);
  const empty = state.kind === "ready" && !state.zh && !state.original;
  useEffect(() => { if (empty) onEmpty?.(); }, [empty, onEmpty]);

  if (state.kind === "loading") {
    return (
      <Block label="摘要" labelHidden={named} className={className}>
        <div className="animate-pulse space-y-2" aria-hidden="true">
          <div className="h-3.5 w-full rounded bg-surface-2" />
          <div className="h-3.5 w-11/12 rounded bg-surface-2" />
          <div className="h-3.5 w-2/3 rounded bg-surface-2" />
        </div>
      </Block>
    );
  }
  if (state.kind === "error") {
    return (
      <Block label="摘要" labelHidden={named} className={className}>
        <div role="alert" className="flex flex-wrap items-center gap-3 text-ui text-text-2">
          <span>{state.message}</span>
          <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}><RefreshCw size={16} aria-hidden="true" />重试</Button>
        </div>
      </Block>
    );
  }
  if (!state.zh && !state.original) return null;
  const chinese = /^zh/i.test(item.lang);
  const text: FrontierBody = chinese && !state.zh
    ? { zh: state.original, original: null, zhKind: "original-zh", complete: true, source: "abstract" }
    : { zh: state.zh, original: state.original, zhKind: state.zh ? (chinese ? "original-zh" : "translation") : null, complete: true, source: "abstract" };
  return <ReaderText kind="摘要" text={text} lang={item.lang} language={language} onLanguage={onLanguage} named={named} className={className} />;
}

/**
 * The item's pictures: up to four tiles — the fourth says how many more there are — each opening the viewer, which steps through all of
 * them. A picture this deployment can no longer serve leaves the grid rather than standing as a broken box.
 */
export function ReaderMedia({ media, className }: { media: readonly FrontierMedia[]; className?: string }) {
  const [failed, setFailed] = useState<string[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const shown = media.filter((picture) => !failed.includes(picture.id));
  if (shown.length === 0) return null;
  const tiles = shown.slice(0, 4);
  const hidden = shown.length - tiles.length;
  const single = tiles.length === 1;
  return (
    <div className={className}>
      <div className={cn("grid gap-2", single ? "max-w-md grid-cols-1" : tiles.length === 3 ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2")}>
        {tiles.map((picture, index) => (
          <button
            key={picture.id}
            type="button"
            onClick={() => setOpen(index)}
            aria-label={picture.alt ? `查看大图：${picture.alt}` : `查看大图，第 ${index + 1} 张`}
            className={cn("group relative block cursor-zoom-in overflow-hidden rounded-card bg-surface-2", !single && "aspect-[16/10]")}
          >
            <img
              src={picture.url}
              alt={picture.alt ?? ""}
              width={picture.width ?? undefined}
              height={picture.height ?? undefined}
              loading="lazy"
              decoding="async"
              onError={() => setFailed((current) => (current.includes(picture.id) ? current : [...current, picture.id]))}
              className={cn("block w-full object-cover", single ? "max-h-96" : "h-full")}
              style={single && picture.width && picture.height ? { aspectRatio: `${picture.width} / ${picture.height}` } : undefined}
            />
            {index === tiles.length - 1 && hidden > 0 && (
              <span className="absolute bottom-2 right-2 rounded bg-surface px-2 text-ui tabular-nums text-text">+{hidden}</span>
            )}
          </button>
        ))}
      </div>
      <FrontierLightbox media={shown} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />
    </div>
  );
}

/**
 * The post this one quotes (an X quote, the source a WeChat repost names), as X shows it under the post (AIHOT `QuotedPost`, MIT): who
 * wrote it, what they said — in Chinese with the original a press away, or the original while the reader reads the original — and the
 * way to it.
 */
export function ReaderQuote({ quoted, platform, language, className }: {
  quoted: FrontierQuoted;
  platform: FrontierPlatform | null;
  language: ReaderLanguage;
  className?: string;
}) {
  const zh = language === "original" ? null : quoted.translation;
  return (
    <figure className={cn("rounded-card border border-border px-4 py-3.5", className)}>
      <figcaption className="flex flex-wrap items-baseline gap-x-1.5 text-caption text-text-3">
        <span>引用</span>
        <span className="text-text">{quoted.author.name}</span>
        {quoted.author.handle && <span>@{quoted.author.handle}</span>}
      </figcaption>
      <blockquote className="mt-2 whitespace-pre-line break-words text-ui leading-relaxed text-text-2">{zh ?? quoted.text}</blockquote>
      {zh && (
        <details className="mt-2">
          <summary className="cursor-pointer select-none rounded text-caption text-text-3 hover:text-text">原文</summary>
          <p className="mt-1.5 whitespace-pre-line break-words text-ui leading-relaxed text-text-3">{quoted.text}</p>
        </details>
      )}
      {quoted.url && (
        <a href={quoted.url} {...EXTERNAL} className={cn(INLINE_ACTION, "group/orig -ml-1.5 mt-2 gap-1 px-1.5 text-link")}>
          <span>{platform === "x" ? "在 X 查看被引用的帖子" : "查看引用的原文"}</span>
          <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 transition-transform duration-fast group-hover/orig:translate-x-0.5 group-hover/orig:-translate-y-0.5" />
        </a>
      )}
    </figure>
  );
}

/**
 * 「出处」, in the right column whichever view is open (owner, 2026-10-26: the 来源 line under the AI blocks went with the text): who
 * published it and the site, then what the card left out of a paper — its journal, authors, impact factor, the trial — as one list of
 * facts, then the free full text and the other institutions that reported it. The way to the original is not here: it is the one link at
 * the article's foot (`ReaderOriginal`), so the page has no second way out.
 * Anatomy: Publisher identity, source host, article facts and optional full-text/report links.
 * Variants: Social account or journal identity; source facts remain optional.
 * States: Supplied facts only, with no assumed publication details.
 * Hit area: Existing full-text link and report menu.
 * Keyboard: Native links and shared menu behavior.
 * Long content: Source names and metadata wrap in the rail.
 * Theme: Neutral white rail tile and authentic publisher icon when known.
 * Responsive: Tile becomes part of the article footer on narrow screens.
 * Verification: FrontierArticlePage provenance tests.
 */
export function ReaderProvenance({ item, reports }: {
  item: FrontierItemDetail;
  /** The other institutions' reports, as the item's actions list them (`useItemActions`). */
  reports: MenuEntry[];
}) {
  const name = isSocialItem(item) && item.author ? item.author.name : item.source.name;
  const host = hostOf(item.url);
  const pdf = freeFullText(item);
  const facts = cardFacts(item);
  const also = item.alsoReportedCount;
  return (
    <RailBlock label="出处">
      <div className="flex items-center gap-2"><FrontierSourceAvatar source={item.source} name={name} /><p className="min-w-0 break-words text-caption text-text">{name}</p></div>
      {host && host.toLowerCase() !== name.toLowerCase() && <p className="mt-1 break-words text-caption text-text-3">{host}</p>}
      {facts.length > 0 && <FactList className="mt-2 [&_dd]:text-caption" rows={facts.map((fact) => ({ label: fact.label, value: fact.text }))} />}
      {(pdf || also > 0) && (
        <div className="-ml-1.5 mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui">
          {pdf && (
            <a href={pdf} {...EXTERNAL} className={cn(INLINE_ACTION, "group/orig gap-1 px-1.5 text-link")}>
              <span>免费全文</span>
              <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 transition-transform duration-fast group-hover/orig:translate-x-0.5 group-hover/orig:-translate-y-0.5" />
            </a>
          )}
          {also > 0 && (
            <Menu label={`另有 ${also} 家报道`} align="start" items={reports}>
              <button type="button" className={cn(INLINE_ACTION, "px-1.5 text-text-3 hover:text-text")}>另有 {also} 家报道 ›</button>
            </Menu>
          )}
        </div>
      )}
    </RailBlock>
  );
}

/**
 * 「事件后续 · N」: the other developments of the occurrence this item reports — another report of it (「同事件」) or what happened next
 * (「后续」) — newest first, each opening its own article, with the way to the whole event. Not on the page when there are none.
 */
export function ReaderFollowups({ item, className }: { item: FrontierItemDetail; className?: string }) {
  const origin = useFrontierOrigin();
  const location = useLocation();
  const followups = item.followups;
  if (!followups || followups.rows.length === 0) return null;
  const here = { to: `${location.pathname}${location.search}`, label: item.title };
  return (
    <Block
      ruled
      className={className}
      label={<>事件后续 <span className="tabular-nums">· {followups.rows.length}{followups.more ? "+" : ""}</span></>}
      aside={(
        <Link to={`/app/frontier/events/${encodeURIComponent(followups.eventId)}`} state={origin} onClick={rememberFrontierPosition}
          className={cn(INLINE_ACTION, "-mr-1.5 px-1.5 text-link")}>
          查看事件全部 ›
        </Link>
      )}
    >
      <List divided label="事件后续">
        {followups.rows.map((row) => {
          const since = sinceText(row.at);
          return (
            <ListRow
              key={row.itemId}
              to={articlePath(row.itemId)}
              state={{ ...origin, evidenceFrom: here }}
              title={row.title}
              leading={<span className="w-12"><Tag>{row.relation === "follows" ? "后续" : "同事件"}</Tag></span>}
              meta={[row.sourceName, since].filter(Boolean).join(" · ") || undefined}
            />
          );
        })}
      </List>
    </Block>
  );
}

/** 「同一件事，精选收录的是《…》」: this item reports an occurrence whose selected report is another one. */
export function ReaderSameEvent({ item, className }: { item: FrontierItemDetail; className?: string }) {
  const origin = useFrontierOrigin();
  const location = useLocation();
  if (!item.sameEvent) return null;
  return (
    <p className={cn("text-ui text-text-3", className)}>
      同一件事，精选收录的是
      <Link to={articlePath(item.sameEvent.itemId)} state={{ ...origin, evidenceFrom: { to: `${location.pathname}${location.search}`, label: item.title } }}
        className="rounded text-text-2 hover:text-accent hover:underline">《{item.sameEvent.title}》</Link>
    </p>
  );
}

/** 推荐理由 is drawn: the item has a reason or a score, and it is not the other report of an occurrence selected through another one. */
const hasVerdict = (item: FrontierItemDetail) => !item.sameEvent && Boolean(item.reason || item.score !== null || item.practice);

function RailBlock({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-frontier-rail-block="" className="min-w-0 rounded-panel bg-surface p-4 sm:p-5">
      <h2 id={id} className={RAIL_LABEL}>{label}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** The one chip of the right column: every 专科 and 标签 is this, and every one is a link to the feed narrowed to it. */
const RAIL_CHIP = filterChipClasses({ selected: true });

/** Where a chip of the right column leads: 全部, narrowed to a specialty or a tag. */
const feedBy = (name: "specialty" | "tag", value: string) => `/app/frontier?view=all&${name}=${encodeURIComponent(value)}`;

/**
 * The reader's notes, in the right column on a wide screen and under the text on a narrower one: 推荐理由 — 「精选」, the 「AI 评分」 pill,
 * its four parts as bars and the sentence of what a clinician or a researcher can do with it — then 出处, 所属专区 (the zones the item
 * is in, at most three, each opening its page), then 专科 and 标签, each a
 * link to the feed narrowed to it, and 本文目录 while the text is open and has three sections or more. An item whose occurrence was
 * selected through another report has no 推荐理由: the line over its text sends the reader to that one.
 * Anatomy: Rounded recommendation, provenance, related-zone, tag and outline tiles.
 * Variants: Wide aside or narrow inline stack, with only supplied blocks shown.
 * States: Source-backed recommendation and score state, with no new loading layer.
 * Hit area: Shared score, source, zone, filter and outline controls.
 * Keyboard: Existing links and controls retain their native behavior.
 * Long content: Paragraphs and source labels wrap within each tile.
 * Theme: White neutral tiles with gold collection and violet AI identities supplied by primitives.
 * Responsive: One compact stack in either placement.
 * Verification: FrontierArticlePage recommendation and outline tests.
 */
export function ReaderNotes({ item, reports, outline }: { item: FrontierItemDetail; reports: MenuEntry[]; outline?: ReactNode }) {
  const verdict = hasVerdict(item);
  const band = scoreBand(item);
  const parts = scoreBreakdown(item);
  return (
    <div className="flex flex-col gap-4">
      {verdict && (
        <RailBlock label={item.reason ? "推荐理由" : SCORE_LABEL}>
          <div className="flex flex-wrap items-center gap-2">
            {item.selected && (
              <Tag><span aria-hidden="true" className="mr-1 h-1.5 w-1.5 rounded-full bg-accent" />精选</Tag>
            )}
            {band && item.score !== null && <ScorePill label={SCORE_LABEL} value={item.score} tier={band} />}
          </div>
          {parts.length > 0 && <ScoreBars parts={parts} className="mt-3.5" />}
          {item.reason && <p className={cn("mt-3.5 text-ui leading-relaxed text-text-2", parts.length > 0 && "border-t border-border pt-3")}>{item.reason}</p>}
          {item.practice && <p className="mt-3 text-ui leading-relaxed text-text-2"><span className="font-semibold text-text">{PRACTICE_LABEL}</span>：{item.practice.reason}</p>}
        </RailBlock>
      )}
      <ReaderProvenance item={item} reports={reports} />
      {item.zones && item.zones.length > 0 && (
        <RailBlock label="所属专区">
          <ul className="flex flex-wrap gap-1.5">
            {item.zones.map((zone) => <li key={zone.id}><Link to={zonePath(zone)} onClick={rememberFrontierPosition} className={RAIL_CHIP}>{zone.title}</Link></li>)}
          </ul>
        </RailBlock>
      )}
      {item.specialties.length > 0 && (
        <RailBlock label="专科">
          <ul className="flex flex-wrap gap-1.5">
            {item.specialties.map((specialty) => (
              <li key={specialty.key}><Link to={feedBy("specialty", specialty.key)} className={RAIL_CHIP}>{specialty.label}</Link></li>
            ))}
          </ul>
        </RailBlock>
      )}
      {item.tags.length > 0 && (
        <RailBlock label="标签">
          <ul className="flex flex-wrap gap-1.5">
            {item.tags.map((tag) => <li key={tag.slug}><Link to={feedBy("tag", tag.slug)} className={RAIL_CHIP}>#{tag.name}</Link></li>)}
          </ul>
        </RailBlock>
      )}
      {outline && <RailBlock label="本文目录">{outline}</RailBlock>}
    </div>
  );
}

/** The switch between the lead and the text: what the text's option says, whether the text is open, and how to change it. */
export interface ReaderViewSwitch {
  /**
   * 「正文」「摘要」「全文」: what the text is (`readerTextKind`), without a verb (owner, 2026-10-31). It is the second option of the toolbar's
   * switch beside 「速读」, and the bottom bar's button names what it opens — 「速读」 while the text is open.
   */
  label: "正文" | "摘要" | "全文";
  text: boolean;
  onToggle: () => void;
}

/**
 * The reader's ☆ and ⋯, at the right of the title's row with 「深入研究」 after them (owner, 2026-10-31: they were the toolbar's, with a
 * 「打开原文」 button beside the 「查看正文」 switch). The reasons of 「不感兴趣」 open under ⋯. The way to the original is not here: it is at the
 * foot of the article (`ReaderOriginal`).
 *
 * Component: ReaderActions; owner: H; rules: DS21 article actions.
 * Anatomy: Favorite icon and overflow menu in the title row.
 * Variants: Caller-supplied article and menu entries.
 * States: Saved state is supplied; callbacks own writes.
 * Hit area: Shared IconButton geometry.
 * Keyboard: Native buttons, Tooltip and Menu contracts.
 * Long content: Full action names remain in accessible labels.
 * Theme: Gold saved star on a soft gold surface; unselected controls stay neutral.
 * Responsive: Intrinsic compact action group.
 * Verification: FrontierPage.test.tsx covers saved state and rollback; browser/AT remain separate.
 */
export function ReaderActions({ item, more, onStar }: {
  item: FrontierItem;
  more: MenuEntry[];
  onStar: () => void;
}) {
  const starred = item.state.starred;
  return (
    <div role="group" aria-label="文章操作" data-frontier-reader-actions="" className="flex items-center gap-1">
      <IconButton icon={Star} label="收藏" aria-pressed={starred} className={starred ? "text-accent [&_svg]:fill-current" : undefined} onClick={onStar} />
      <Menu label="更多操作" items={more}><IconButton icon={MoreHorizontal} label="更多操作" /></Menu>
    </div>
  );
}

/**
 * 「深入研究」, the reader's one primary action, in the title's row (the header's `actions`) as on every page: the walk's
 * primary-action rule read it at 148 px in the toolbar row under the title (fixture walk, 2026-10-27).
 */
export function ReaderResearch({ onResearch }: { onResearch: () => void }) {
  return (
    <Button variant="primary" actionKind="draft" className="shrink-0 whitespace-nowrap" onClick={onResearch}>
      <MessageSquareText size={16} aria-hidden="true" /><span className="truncate">让 AI 深入研究</span>
    </Button>
  );
}

/** One question of 「继续追问」: a chip that holds one line, cut with 「…」 where the room is short, its whole text on hover. */
function AskChip({ text, onAsk }: { text: string; onAsk: () => void }) {
  return (
    <Tooltip content={text} kind="label" whenTruncated>
      <button type="button" onClick={onAsk} className={cn(filterChipClasses({ selected: true }), "min-w-0 max-w-full shrink")}>
        <span className="truncate">{text}</span>
      </button>
    </Tooltip>
  );
}

/**
 * 「继续追问」 (c3-ask; a block of the article since 2026-10-27, after it was a 「就此提问」 list of rows in the right column): the
 * questions a reader of this item would put to the assistant, each a chip that opens the conversation with the question as a draft and
 * the item as its origin, and 「自己提问…」, which opens it with the item alone. At the end of the article, after what the page says
 * and its 事件后续, at every width. The questions are the server's; with none there is no block (owner, 2026-10-31: the lone chip said
 * what 「深入研究」 says — that one opens the same conversation with a question that fits the item as a draft, which the reader rewrites).
 */
export function ReaderAsk({ questions, onAsk, className }: {
  questions: readonly string[];
  /** A question of the item's, or null for the reader's own. */
  onAsk: (question: string | null) => void;
  className?: string;
}) {
  if (questions.length === 0) return null;
  return (
    <Block ruled label="继续追问" className={className}>
      <ul aria-label="可以问的问题" className="flex flex-wrap gap-2">
        {questions.map((question) => <li key={question} className="flex min-w-0 max-w-full"><AskChip text={question} onAsk={() => onAsk(question)} /></li>)}
        <li className="flex"><AskChip text="自己提问…" onAsk={() => onAsk(null)} /></li>
      </ul>
    </Block>
  );
}

/**
 * The rows of 就此提问 without a heading, for a page that sets its own (the event page's 「概要」 and 「一手材料」 are section headings):
 * each question opens the conversation with it as the draft, and 「自己提问…」 with the item alone.
 */
export function AskRows({ questions, onAsk }: { questions: readonly string[]; onAsk: (question: string | null) => void }) {
  return (
    <List divided label="可以问的问题">
      {questions.map((question) => <ListRow key={question} title={question} onOpen={() => onAsk(question)} />)}
      <ListRow title={<span className="text-text-2">自己提问…</span>} onOpen={() => onAsk(null)} />
    </List>
  );
}

/** True while the page's own ground scrolls down through the text (not near its top or its end): the phone's bar steps aside. */
function useReadingDown(anchor: RefObject<HTMLElement | null>): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    const scroller = anchor.current?.closest<HTMLElement>(".overflow-y-auto");
    if (!scroller) return undefined;
    let last = scroller.scrollTop;
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = scroller.scrollTop;
      const end = scroller.scrollHeight - scroller.clientHeight;
      if (y < 80 || y > end - 120) { setDown(false); last = y; }
      else if (Math.abs(y - last) > 6) { setDown(y > last); last = y; }
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => { cancelAnimationFrame(frame); scroller.removeEventListener("scroll", onScroll); };
  }, [anchor]);
  return down;
}

const BAR_TOOL = "flex flex-col items-center justify-center gap-0.5 rounded text-caption text-text-2 outline-none transition-colors duration-fast hover:text-text";

/**
 * Below 1024 px the article's own bar at the window's bottom (AIHOT `ReaderTools`, MIT): 收藏, 深入研究 and ⋯. Reading views stay in the
 * page's top band. The way to the original is the link at the article's foot, as on a wide screen (owner,
 * 2026-10-31). It steps aside while the reader scrolls down through the text and comes back on the way up and at either end.
 *
 * Component: ReaderBar; owner: H; rules: DS21 responsive article actions.
 * Anatomy: Fixed reading toolbar with favorite, research and overflow actions.
 * Variants: Three equal-width actions, with the article's supplied menu entries.
 * States: Saved state comes from the article; scroll direction controls visibility.
 * Hit area: Shared full-height toolbar cells.
 * Keyboard: Native buttons and Menu traversal.
 * Long content: Short action labels remain paired with icons.
 * Theme: Gold saved star and soft gold ground; other controls retain semantic neutral styling.
 * Responsive: Safe-area bottom padding and reading-width alignment.
 * Verification: FrontierPage.test.tsx covers reading actions; live scrolling/touch remain separate.
 */
export function ReaderBar({ item, more, onStar, onResearch }: {
  item: FrontierItem;
  more: MenuEntry[];
  onStar: () => void;
  onResearch: () => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const hidden = useReadingDown(bar);
  const starred = item.state.starred;
  return (
    <nav
      ref={bar}
      aria-label="阅读工具"
      data-frontier-reader-bar=""
      className={cn(
        "fixed inset-x-0 bottom-0 z-sticky border-t border-border bg-surface pb-[max(0.25rem,env(safe-area-inset-bottom))] transition-transform duration-base ease-standard",
        hidden && "translate-y-full",
      )}
    >
      <section aria-label="文章操作" className="mx-auto grid h-14 max-w-read grid-cols-3 px-2">
        <button type="button" aria-pressed={starred} onClick={onStar} className={cn(BAR_TOOL, starred && "text-accent [&_svg]:fill-current")}>
          <Star size={20} aria-hidden="true" />{starred ? "已收藏" : "收藏"}
        </button>
        <button type="button" onClick={onResearch} className={BAR_TOOL}>
          <MessageSquareText size={20} aria-hidden="true" />深入研究
        </button>
        <Menu label="更多操作" items={more}>
          <button type="button" className={BAR_TOOL}><MoreHorizontal size={20} aria-hidden="true" />更多</button>
        </Menu>
      </section>
    </nav>
  );
}

/**
 * 本文目录: the text's section headings, the one being read marked, each a press away (the page's own ground scrolls to it, under
 * nothing). Only while the text is open, which is always whole.
 */
export function ReaderOutline({ entries, layout }: {
  entries: readonly OutlineEntry[];
  layout: "inline" | "folded";
}) {
  const [active, setActive] = useState<string | null>(null);
  const ids = entries.map((entry) => entry.id).join(" ");
  useEffect(() => {
    if (!ids || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((seen) => {
      const visible = seen.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible[0]) setActive(visible[0].target.id);
    }, { rootMargin: "0px 0px -70% 0px" });
    for (const id of ids.split(" ")) {
      const heading = document.getElementById(id);
      if (heading) observer.observe(heading);
    }
    return () => observer.disconnect();
  }, [ids]);
  const select = useCallback((id: string) => {
    const heading = document.getElementById(id);
    if (!heading) return;
    const scroller = heading.closest<HTMLElement>(".overflow-y-auto");
    if (scroller && typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16 });
    }
    setActive(id);
  }, []);
  return <Outline entries={entries} active={active} onSelect={select} layout={layout} label={layout === "folded" ? "目录" : "本文目录"} />;
}
