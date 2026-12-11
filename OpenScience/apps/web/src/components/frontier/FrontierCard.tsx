import { rememberFrontierPosition, useFrontierOrigin } from "./frontierReadingState";
import { useId, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ChevronRight, Star } from "lucide-react";
import { cn } from "@/lib/cn";
import { addFrontierFollow, frontierErrorMessage, type FrontierFollowRequestKind, type FrontierItem, type FrontierTagRef } from "@/lib/frontierClient";
import { trackFrontierItemAction } from "@/lib/frontierTracking";
import { toast } from "@/lib/toast";
import { performWrite, unknownOutcomeMessage } from "@/lib/writeOutcome";
import { IconButton } from "@/components/ui/IconButton";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { ScorePill } from "@/components/ui/Score";
import { Tag } from "@/components/ui/Tag";
import { openItemConversation } from "./frontierAsk";
import { FrontierHideStrip } from "./FrontierHideStrip";
import { FrontierSourceAvatar } from "./FrontierSourceAvatar";
import { useFrontierImage } from "./useFrontierImage";
import { newZonePath } from "./zoneLinks";
import { useZoneCreate } from "./zone/useZoneCreate";
import type { FrontierHideStripControls } from "./useFrontierHide";
import {
  CARD_FLAG_KEYS,
  CARD_MAX_TAGS,
  INLINE_ACTION,
  PLATFORM_LABELS,
  PRACTICE_LABEL,
  SCORE_LABEL,
  SCORE_NOTE,
  cardEyebrow,
  isSocialItem,
  itemClock,
  itemMarkdown,
  metaTime,
  researchQuestion,
  scoreBand,
  scoreBreakdown,
  statedDayKey,
} from "./frontierText";

const eventPath = (id: string) => `/app/frontier/events/${encodeURIComponent(id)}`;
const articlePath = (id: string) => `/app/frontier/items/${encodeURIComponent(id)}`;
/** Where a tag narrows the feed, for a card whose page does not narrow it in place (the linked item). */
const tagPath = (slug: string) => `/app/frontier?view=all&tag=${encodeURIComponent(slug)}`;

export interface FrontierCardProps {
  item: FrontierItem;
  /** A recommendation keeps its place in the topic and uses the digest layout when its cover is unavailable. */
  layout?: "list" | "discovery" | "digest" | "recommendation";
  /**
   * Inside a day group the clock is a column of its own beside the card; in a list that is not cut into days (与我相关, a search, a
   * linked item) there is no column, and the date is said in the meta row after the source.
   */
  grouped?: boolean;
  /** Where not every item is 精选 (全部, a search), say which are — the dot, and words for a screen reader. */
  markSelected?: boolean;
  onStar: (item: FrontierItem) => void;
  /** 「不感兴趣」: the page hides the item at once (`useFrontierHide`) and says so through `hideStrip`. */
  onHide: (item: FrontierItem) => void;
  /** While this is set the card is not drawn: in its place one line asks why it was hidden (`FrontierHideStrip`). */
  hideStrip?: FrontierHideStripControls | null;
  /** 「存入知识库」; absent where this server cannot save yet. */
  onSave?: (item: FrontierItem) => void;
  saving?: boolean;
  /** The reader opened the item, or followed a link to another report of it. */
  onOpened?: (item: FrontierItem) => void;
  /** A #tag was pressed: the feed narrows to it. Absent: the tag is a link to 全部 with it. */
  onTag?: (tag: FrontierTagRef) => void;
  /** A line under the summary that belongs to where the card is shown (a congress hub's design caveat, c3-track). */
  note?: ReactNode;
  /** Entries that belong to where the card is shown (a zone's 「不属于这个专区」), joined to the first group of the card's ⋯, before its first rule. */
  extraActions?: readonly MenuEntry[];
  /** What the reading page's way back is called, where the page the card stands on has a name of its own (a zone); default 「前沿动态」. */
  backLabel?: string;
  /** A refreshed feed version lets a previously unavailable original image be tried once again. */
  mediaVersion?: string | null;
  /** Elevate the top unfiltered curated story into the signature editorial lead card. */
  featured?: boolean;
}

/**
 * What can be done with one item, as the card's ⋯ and the reader's ⋯ both list it: 深入研究 (the card's first entry — the reader has a
 * button of its own), 以此新建专区, 存入知识库 where the deployment can save, 复制为 Markdown, 不感兴趣, then following or muting its
 * source, its event, its drugs and its specialties; and the other institutions' reports (「另有 N 家报道」) with the way to the whole
 * event. One list, so the card and the reader never offer an item two different sets of things.
 */
export function useItemActions(item: FrontierItem, { reader = false, onHide, onSave, saving = false, onOpened }: {
  /** The reader's ⋯, beside its own 「深入研究」 button. */
  reader?: boolean;
  onHide: (item: FrontierItem) => void;
  onSave?: (item: FrontierItem) => void;
  saving?: boolean;
  onOpened?: (item: FrontierItem) => void;
}): { more: MenuEntry[]; reports: MenuEntry[]; research: () => void; ask: (question: string | null) => void } {
  const navigate = useNavigate();
  const origin = useFrontierOrigin();
  const canMakeZone = useZoneCreate();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(itemMarkdown(item));
      trackFrontierItemAction("share", item.id, { detail: "markdown" });
      toast.success("已复制");
    } catch {
      toast.error("没有复制成功");
    }
  };
  // Said done at once (`WRITE_GRADES["frontier.follow"]`); a refusal says it was not, an answer that never came that it is not yet known.
  const follow = async (kind: FrontierFollowRequestKind, key: string, label: string, muted = false) => {
    const outcome = await performWrite("frontier.follow", {
      write: () => addFrontierFollow({ kind, key, label, muted }),
      apply: () => toast.success(muted ? "已屏蔽" : "已关注"),
    });
    if (outcome.kind === "refused") toast.error(`${muted ? "没能屏蔽" : "没能关注"}：${frontierErrorMessage(outcome.error)}`);
    else if (outcome.kind === "unknown") toast.error(unknownOutcomeMessage(muted ? "屏蔽" : "关注"));
  };
  // One way into the assistant: 深入研究 is the question that fits the item, 继续追问 one of its own questions or the reader's (`openItemConversation`).
  const research = () => { trackFrontierItemAction("research", item.id); openItemConversation(navigate, item, researchQuestion(item)); };
  const ask = (question: string | null) => { trackFrontierItemAction("ask", item.id, { detail: question ? "suggested" : "own" }); openItemConversation(navigate, item, question); };
  const openEvent = () => { rememberFrontierPosition(); navigate(eventPath(item.event!.id), { state: origin }); };
  const more: MenuEntry[] = [
    ...(reader ? [] : [{ label: "深入研究", onSelect: research }]),
    ...(canMakeZone ? [{ label: "以此新建专区", onSelect: () => { rememberFrontierPosition(); navigate(newZonePath({ fromItemId: item.id })); } }] : []),
    ...(onSave ? [{ label: "存入知识库", disabled: saving, onSelect: () => onSave(item) }] : []),
    { label: "复制为 Markdown", onSelect: () => void copy() },
    { label: "不感兴趣", onSelect: () => onHide(item) },
    "separator",
    ...(item.source.followable === false ? [] : [
      { label: `关注 ${item.source.name}`, onSelect: () => void follow("source", item.source.id, item.source.name) },
      { label: `屏蔽 ${item.source.name}`, onSelect: () => void follow("source", item.source.id, item.source.name, true) },
    ]),
    ...(item.event ? [{ label: "同一事件的全部报道", onSelect: openEvent }, { label: "关注此事件", onSelect: () => void follow("event", item.event!.id, item.title.slice(0, 120)) }] : []),
    ...item.entities.drugs.slice(0, 3).map((drug) => ({ label: `关注药物：${drug}`, onSelect: () => void follow("drug", drug, drug) })),
    ...item.specialties.slice(0, 2).map((specialty) => ({ label: `关注专科：${specialty.label}`, onSelect: () => void follow("specialty", specialty.key, specialty.label) })),
  ];
  const reports: MenuEntry[] = [
    ...item.alsoReportedBy.map((mention) => ({
      label: mention.sourceName,
      onSelect: () => {
        window.open(mention.url, "_blank", "noopener,noreferrer");
        onOpened?.(item);
      },
    })),
    ...(item.event ? ["separator" as const, { label: "同一事件的全部报道", onSelect: openEvent }] : []),
  ];
  return { more, reports, research, ask };
}

/** What sits above the card's stretched link, so a press on it is its own and not the card's. */
const ABOVE = "relative z-sticky";

/** The page's own entries joined to the first group of the menu (before its first rule); at its end where it has no rule. */
function withExtraActions(entries: MenuEntry[], extra: readonly MenuEntry[] | undefined): MenuEntry[] {
  if (!extra || extra.length === 0) return entries;
  const rule = entries.indexOf("separator");
  return rule < 0 ? [...entries, ...extra] : [...entries.slice(0, rule), ...extra, ...entries.slice(rule)];
}

/**
 * One item of the feed (owner, 2026-10-23, after AIHOT's list): the whole card is the way to its addressed reader — the title's link
 * stretches over it, the ground lightens under the pointer and the title turns the accent — and what else it holds sits above that
 * link and does its own thing:
 *
 *  - the meta row: who said it (the account for a post), in an undated list the date (「肿瘤学年鉴 · 10月20日」, today the clock), one
 *    eyebrow tag — the evidence type of a paper, else the lane — and the flags that change how to take it; a safety alert says
 *    「安全警示」 first; at the right 「AI 评分」, whose parts open on hover, focus or a tap;
 *  - the title in the brand's deep ink (`title-ink`), a read one in the secondary grey; the summary in three lines (two on a phone);
 *  - at the meta row's right, after the score, ☆ and ⋯ (深入研究 first);
 *  - a footer only when there is something for it: up to three of its tags, each narrowing the feed to it, and 「另有 N 家报道 ›」.
 *
 * In a day group the clock is a column of its own beside the card, with the 精选 dot. A source that gave only a day keeps its
 * calendar date available to assistive technology without repeating the group's date beside every item.
 *
 * 不感兴趣 hides the card at once and, while the page says so (`hideStrip`), one line stands in its place (`FrontierHideStrip`).
 *
 * Component: FrontierCard; owner: H; rules: DS21, DS22 reading and item actions.
 * Anatomy: Optional clock/node or photographic discovery cover, source row, title/summary, score, favorite and overflow actions.
 * Variants: Grouped timeline, list, compact daily text digest or discovery card; optional hide strip, tags and additional actions.
 * States: Read/selected/saved reflect supplied item state; absent or unavailable API photos leave a text card with more summary.
 * Hit area: Stretched title link with separately layered native action controls.
 * Keyboard: Native links/buttons; score and menu primitives retain their keyboard behavior.
 * Long content: Source and tags truncate, summary clamps, title wraps within the reading measure.
 * Theme: Gold saved-item identity, violet AI score, rounded photo covers and neutral title ink.
 * Responsive: Clock moves into source metadata on narrow screens; discovery metadata wraps and actions stay reachable.
 * Verification: FrontierCard.test.tsx; browser layout and assistive technology remain separate acceptance.
 */
export function FrontierCard({ item, layout = "list", grouped = false, markSelected = false, onStar, onHide, hideStrip = null, onSave, saving = false, onOpened, onTag, note, extraActions, backLabel, mediaVersion, featured = false }: FrontierCardProps) {
  const titleId = useId();
  const origin = useFrontierOrigin();
  const location = useLocation();
  const articleState = { ...origin, evidenceFrom: { to: `${location.pathname}${location.search}`, label: backLabel ?? (location.pathname.includes("/events/") ? "事件报道" : "前沿动态") } };
  const eyebrow = cardEyebrow(item);
  const flags = item.flags.filter((flag) => CARD_FLAG_KEYS.has(flag.key));
  const band = scoreBand(item);
  const tags = item.tags.slice(0, CARD_MAX_TAGS);
  const starred = item.state.starred;
  const also = item.alsoReportedCount;
  const { more: base, reports } = useItemActions(item, { onHide, onSave, saving, onOpened });
  const more = withExtraActions(base, extraActions);
  // A post is said by its account (「Arena.ai @arena · X」); anything else by its institution.
  const platform = item.platform ? PLATFORM_LABELS[item.platform] : null;
  const who = isSocialItem(item) && item.author
    ? [[item.author.name, item.author.handle ? `@${item.author.handle}` : null].filter(Boolean).join(" "), platform].filter(Boolean).join(" · ")
    : item.source.name;
  const when = grouped ? "" : metaTime(item);
  const preciseClock = itemClock(item);
  const sourceDay = item.datePrecision === "day" ? statedDayKey(item.publishedAt) ?? statedDayKey(item.timelineAt) : null;
  const { picture, onError: onImageError } = useFrontierImage(layout === "digest" ? null : item.thumb, undefined, mediaVersion);
  const digest = layout === "digest" || (layout === "recommendation" && !picture);

  // Hidden a moment ago: one line where the card was, to say why or take it back (owner, 2026-10-25).
  if (hideStrip) return <FrontierHideStrip item={item} grouped={layout === "list" && grouped} {...hideStrip} />;

  if (layout === "discovery" || (layout === "recommendation" && picture)) {
    const coverRatio = picture?.width && picture.height ? picture.width / picture.height : 4 / 3;
    const title = <h3 id={titleId} data-row-title data-prose="" className="break-words text-body font-semibold leading-6">
      <Link to={articlePath(item.id)} state={articleState} data-card-link=""
        onClick={() => { rememberFrontierPosition(); onOpened?.(item); }}
        className={cn("rounded outline-none transition-colors duration-fast group-hover:text-accent focus-visible:text-accent after:absolute after:inset-0 after:rounded-panel after:content-[''] focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus", item.state.read ? "text-text-2" : "text-title-ink")}>
        {item.title}
      </Link>
    </h3>;
    const labels = <div className="flex flex-wrap items-start gap-1.5">
      {item.safetyAlert && <Tag tone="safety">安全警示</Tag>}
      {item.source.platformProduced && <Tag>EviMed 出品</Tag>}
      {eyebrow && <Tag className="h-auto max-w-full whitespace-normal py-0.5">{eyebrow}</Tag>}
      {flags.map(flag => <Tag key={flag.key} tone={flag.key === "retracted" ? "safety" : "neutral"}>{flag.label}</Tag>)}
      {markSelected && item.selected && <span className="sr-only">精选</span>}
    </div>;
    return <li data-frontier-item={item.id} className="frontier-discovery-card min-w-0">
      <article key="article" aria-labelledby={titleId} className={cn(
        "group relative isolate min-w-0 rounded-panel bg-surface duration-fast hover:bg-surface-1 focus-within:bg-surface-1",
        picture ? "frontier-photo-card motion-safe:transition-[background-color,box-shadow]" : "border border-border transition-colors",
      )}>
        {picture && <div className="frontier-discovery-cover relative overflow-hidden rounded-t-panel bg-surface-2">
          <img key={picture.url} src={picture.url} alt="" loading="lazy" decoding="async"
            onError={onImageError}
            style={{ aspectRatio: coverRatio }}
            className="block w-full object-cover" />
        </div>}
        <div className="frontier-discovery-content space-y-3 px-3 pb-3 pt-3">
          {labels}
          {title}
          {item.practice && <Tag tone="accent" title={item.practice.reason} className={cn(ABOVE, "h-auto max-w-full whitespace-normal py-0.5")}>{PRACTICE_LABEL}</Tag>}
          {item.summary && <p data-prose="" className={cn("whitespace-pre-line break-words text-ui leading-relaxed text-text-2", picture ? "line-clamp-2" : "line-clamp-5")}>{item.summary}</p>}
          {note}
          {(tags.length > 0 || also > 0) && <div className="-ml-1 flex flex-wrap gap-x-1 gap-y-0.5 text-caption text-text-3">
            {tags.map(tag => onTag ? <button key={tag.slug} type="button" onClick={() => onTag(tag)}
              className={cn(INLINE_ACTION, ABOVE, "max-w-full truncate px-1 hover:text-accent")}>#{tag.name}</button>
              : <Link key={tag.slug} to={tagPath(tag.slug)} className={cn(INLINE_ACTION, ABOVE, "max-w-full truncate px-1 hover:text-accent")}>#{tag.name}</Link>)}
            {also > 0 && <Menu label={`另有 ${also} 家报道`} align="start" items={reports}>
              <button type="button" className={cn(INLINE_ACTION, ABOVE, "max-w-full truncate px-1 hover:text-text")}>另有 {also} 家报道 ›</button>
            </Menu>}
          </div>}
          <div className="frontier-discovery-footer space-y-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-caption text-text-3">
              <time dateTime={item.timelineAt} className="tabular-nums">{metaTime(item)}</time>
              {sourceDay && <time dateTime={sourceDay} className="sr-only">{sourceDay}，来源只给出了日期</time>}
              {band && item.score !== null && <ScorePill className={ABOVE} label={SCORE_LABEL} value={item.score} tier={band} parts={scoreBreakdown(item)} note={SCORE_NOTE} />}
            </div>
            <div className="flex min-w-0 items-center gap-1.5">
              <FrontierSourceAvatar source={item.source} name={who} />
              <span className="min-w-0 flex-1 break-words text-caption text-text-2">{who}</span>
              <div className={cn("flex shrink-0 items-center", ABOVE)}>
                <IconButton icon={Star} size="sm" label="收藏" aria-pressed={starred}
                  className={starred ? "text-accent [&_svg]:fill-current" : undefined}
                  onClick={() => onStar(item)} />
                <Menu label="更多操作" items={more} />
              </div>
            </div>
          </div>
        </div>
      </article>
    </li>;
  }

  const isLead = featured && layout === "list" && !digest;
  const safetyTag = item.safetyAlert && <Tag tone="safety">安全警示</Tag>;
  const labels = (item.source.platformProduced || eyebrow || flags.length > 0) ? <>
    {item.source.platformProduced && <Tag>EviMed 出品</Tag>}
    {eyebrow && <Tag>{eyebrow}</Tag>}
    {flags.map((flag) => (flag.key === "retracted"
      ? <Tag key={flag.key} tone="safety">{flag.label}</Tag>
      : <span key={flag.key} className="shrink-0">· {flag.label}</span>))}
  </> : null;
  const byline = (
    <div data-lead-meta={isLead ? "" : undefined} className={cn("flex min-h-sm flex-wrap items-center gap-x-2 gap-y-1 text-caption text-text-3 sm:flex-nowrap", digest && "mt-2 gap-1.5")}>
      {isLead && (
        <span data-lead-kicker="" className="inline-flex h-tag shrink-0 items-center rounded-full px-2.5 text-meta">
          {item.practice ? "今日头条 · 实践变革" : item.score !== null ? "今日头条 · 高分精选" : "今日头条"}
        </span>
      )}
      {!digest && safetyTag}
      <FrontierSourceAvatar source={item.source} name={who} />
      <span className={cn("min-w-0 max-w-full truncate sm:max-w-none", digest && "flex items-baseline gap-1.5")}>
        <span className="break-words">{who}</span>
        {when && <><span aria-hidden="true"> · </span><time dateTime={item.timelineAt} className="shrink-0 tabular-nums">{when}</time></>}
        {grouped && preciseClock && <span className="sm:hidden"> · <time dateTime={item.timelineAt} className="tabular-nums">{preciseClock}</time></span>}
        {(grouped || digest) && sourceDay && <time dateTime={sourceDay} className="sr-only">{sourceDay}，来源只给出了日期</time>}
      </span>
      {markSelected && item.selected && <span className="sr-only">精选</span>}
      {!digest && labels}
      {/* At the right, as AIHOT has them: the score, ☆ and ⋯ — so a card with no tags has no line of its own for two icons. */}
      <div className={cn("ml-auto flex shrink-0 items-center gap-1", ABOVE)}>
        {band && item.score !== null && (
          <ScorePill className="mr-1" label={SCORE_LABEL} value={item.score} tier={band} parts={scoreBreakdown(item)} note={SCORE_NOTE} />
        )}
        <IconButton
          icon={Star}
          size="sm"
          label="收藏"
          aria-pressed={starred}
          className={starred ? "text-accent [&_svg]:fill-current" : undefined}
          onClick={() => onStar(item)}
        />
        <Menu label="更多操作" items={more} />
      </div>
    </div>
  );

  return (
    <li data-frontier-item={item.id} data-frontier-lead-row={isLead ? "" : undefined} className={cn("frontier-list-row flex", digest && "h-full")}>
      {/* On a phone the clock joins the source line (as AIHOT's phone list has it): the column's 56 px go to the source's name. */}
      {grouped && (
        <div className="hidden w-14 shrink-0 flex-col items-start sm:flex">
          {/* Center the node horizontally on x = 16 px and vertically at the -8 px midpoint of the 16 px gap between cards. */}
          <div className="flex w-8 flex-col items-center">
            <span className="-mt-4 flex h-4 w-full items-center justify-center">
              <span data-timeline-node="" aria-hidden="true" className={cn("relative shrink-0 rounded-full ring-4 ring-bg", isLead ? "h-2 w-2 bg-accent" : cn("h-1.5 w-1.5", item.selected ? "bg-accent" : "bg-border-control"))} />
            </span>
            {preciseClock && (
              <time
                dateTime={item.timelineAt}
                data-timeline-clock=""
                className="relative mt-3 whitespace-nowrap rounded bg-bg px-0.5 py-0.5 text-caption leading-none tabular-nums text-text-3"
              >
                {preciseClock}
              </time>
            )}
          </div>
        </div>
      )}
      <article
        key="article"
        aria-labelledby={titleId}
        data-frontier-lead={isLead ? "" : undefined}
        className={cn(
          // `isolate`: what lifts itself over the stretched link stays inside the card, under a sticky day heading. The rule between two
          // cards is drawn under the words (`before:`), and hidden while the row is highlighted.
          "group relative isolate min-w-0 flex-1 transition-colors duration-fast hover:bg-surface-1 focus-within:bg-surface-1",
          digest ? "flex flex-col justify-between rounded-panel border border-faint bg-surface px-4 py-4 hover:border-border focus-within:border-border sm:px-5"
            : isLead ? "rounded-panel px-5 py-5 sm:px-6 sm:py-6"
              : "rounded-panel px-4 py-4 sm:px-5",
          !grouped && !digest && !isLead && "mb-3",
        )}
      >
        {!digest && byline}

        <div className="flex gap-4">
          <div className="min-w-0 flex-1">
            <h3 id={titleId} data-row-title data-prose="" className={cn("break-words text-body font-semibold leading-6", !digest && (isLead ? "mt-3" : "mt-2"))}>
              {/* Content, not provenance: what the item may change, said where the eye starts and not in the meta row, which a phone has no
                * room for (the source's name went to 「国…」). The reason is on hover; a touch screen reads it in the reader. It sits above the
                * card's stretched link, or the pointer never reaches it. */}
              {item.practice && <Tag tone="accent" title={item.practice.reason} className={cn(ABOVE, "mr-2 align-middle")}>{PRACTICE_LABEL}</Tag>}
              <Link
                to={articlePath(item.id)}
                state={articleState}
                data-card-link=""
                onClick={() => { rememberFrontierPosition(); onOpened?.(item); }}
                className={cn(
                  "rounded outline-none transition-colors duration-fast group-hover:text-accent focus-visible:text-accent",
                  // The link stretches over the card; its focus is the card's ring, not a ring round the words.
                  "after:absolute after:inset-0 after:rounded-panel after:content-[''] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-focus",
                  item.state.read ? "text-text-2" : "text-title-ink",
                )}
              >
                {item.title}
              </Link>
            </h3>
            {item.summary && <p data-prose="" data-lead-summary={isLead ? "" : undefined} className={cn("line-clamp-2 whitespace-pre-line break-words text-ui leading-relaxed text-text-2",
              digest ? "mt-1" : "mt-2 sm:line-clamp-3")}>{item.summary}</p>}
            {note}
          </div>
          {/* The item's first picture, beside the title and not a second link to the same article: the release walk counts a
            * hidden duplicate link as a control without a name, and each picture height as one more kind of control. A
            * picture this deployment can no longer serve leaves no empty box. */}
          {picture && (
            <div className="mt-2 shrink-0 overflow-hidden rounded-card bg-surface-2">
              <img key={picture.url} src={picture.url} alt="" loading="lazy" decoding="async" onError={onImageError}
                className="frontier-list-thumbnail block object-cover" />
            </div>
          )}
        </div>

        {(tags.length > 0 || also > 0 || isLead || (digest && (labels || safetyTag))) && (
        <div data-lead-footer={isLead ? "" : undefined} className={cn("mt-3 flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-1 text-ui text-text-3", !digest && !isLead && "-ml-1")}>
          {digest && safetyTag}
          {digest && labels}
          {tags.map((tag) => (onTag ? (
            <button key={tag.slug} type="button" onClick={() => onTag(tag)} className={cn(INLINE_ACTION, ABOVE, "px-1 hover:text-accent")}>
              <span className="text-caption">#{tag.name}</span>
            </button>
          ) : (
            <Link key={tag.slug} to={tagPath(tag.slug)} className={cn(INLINE_ACTION, ABOVE, "px-1 hover:text-accent")}>
              <span className="text-caption">#{tag.name}</span>
            </Link>
          )))}
          {also > 0 && (
            <Menu label={`另有 ${also} 家报道`} align="start" items={reports}>
              <button type="button" className={cn(INLINE_ACTION, ABOVE, "px-1 hover:text-text")}>
                <span className="text-caption">另有 {also} 家报道 ›</span>
              </button>
            </Menu>
          )}
          {isLead && (
            <span data-lead-cta="" aria-hidden="true" className="ml-auto hidden items-center gap-0.5 text-caption sm:inline-flex">
              <span>进入速读与 AI 溯源</span>
              <ChevronRight size={16} className="shrink-0" />
            </span>
          )}
        </div>
        )}
        {digest && byline}
      </article>
    </li>
  );
}
