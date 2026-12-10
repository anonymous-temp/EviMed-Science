/**
 * The words and small decisions the 「前沿动态」 surfaces share: how a time is
 * said, which flags and tags a card carries, what a hot row's line says, how
 * a trend is drawn, what a 「深入研究」 draft holds, how a list falls into days.
 *
 * Pure functions only, so each is tested once here and the components stay
 * about layout. Nothing here explains how the feed works (plan 2026-09-23
 * §4); the 「热度怎么算」 fold was the one explanation left and went on
 * 2026-10-07 — a heat is shown as a number, and the domain keeps its method
 * (`FRONTIER_HEAT_METHOD_ZH`) for the operator's documents.
 */
import {
  FRONTIER_SCORE_PARTS,
  scoreTier,
  type FrontierDaily,
  type FrontierEvent,
  type FrontierHotEvent,
  type FrontierHotWindow,
  type FrontierItem,
  type FrontierPlatform,
  type FrontierPrimaryKind,
  type FrontierScoreBand,
  type FrontierTrendPoint,
} from "@/lib/frontierClient";
import { relativeTime } from "@/lib/runPresentation";

/* ------------------------------------------------------------------ actions */

/**
 * The feed's one small action — 「另有 3 家报道 ›」, a #tag, 「完整热榜 ›」,
 * 「全部 ›」, 「阅读原文 ↗」: 28 px high (`h-sm`), the small control height a row's
 * icon buttons have (spec §8.3, §17.2) — it stood at 24 beside the card's
 * 28 px ☆ and ⋯, a height of its own — 8 px round, no ground until hovered.
 * The control is set in the interface size; words that read at the metadata
 * size sit in a `text-caption` span inside it, so every small action on the
 * page is one control look and not one per font size (the release walk counts
 * them; the page may spend nine).
 */
export const INLINE_ACTION =
  "inline-flex h-sm shrink-0 items-center gap-0.5 rounded text-ui outline-none transition-colors duration-fast hover:bg-surface-2";

/** A new tab, and nothing of this page's context handed to the site. */
export const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;

/* -------------------------------------------------------------------- cards */

/**
 * The flags a card says in words beside its evidence type: each changes how
 * a reader should take the item. A retraction is said in the safety colour —
 * it is a reason not to rely on the item at all. The rest (无摘要, 日期为推断,
 * 涉华, 已正式发表, 数据已更新, 多事汇总, 注册未发表) are the pipeline's own
 * bookkeeping and stay in the data (inventory 2026-09-23 §1.4).
 */
export const CARD_FLAG_KEYS: ReadonlySet<string> = new Set(["retracted", "corrected", "expression-of-concern", "preprint", "press-release"]);

/** The one evidence-type tag a card carries; none where the type says nothing more than the card already does. */
export function evidenceTag(item: Pick<FrontierItem, "evidenceType" | "evidenceTypeLabel" | "safetyAlert" | "flags">): string | null {
  const type = item.evidenceType;
  if (!type || type === "other" || !item.evidenceTypeLabel) return null;
  // A safety alert says 「安全警示」 already; a newsroom's flag says 「企业新闻稿」 and more.
  if (type === "safety-notice" && item.safetyAlert) return null;
  if (type === "press-release" && item.flags.some((flag) => flag.key === "press-release")) return null;
  return item.evidenceTypeLabel;
}

/** At most this many #tags under a card: the item's own, in its order (the reader lists all of them). */
export const CARD_MAX_TAGS = 3;

/**
 * The eyebrow tag of a card: what the item is — its genre (「行业动态」「政策法规」「会议报道」, ct-write 2026-10-24) — and for a paper its
 * design (「RCT」), which says more than 「研究论文」. None for a safety alert, which says 「安全警示」 first already.
 */
export function cardEyebrow(item: Pick<FrontierItem, "evidenceType" | "evidenceTypeLabel" | "safetyAlert" | "flags" | "laneLabel" | "genre" | "genreLabel">
  & Partial<Pick<FrontierItem, "industryKind" | "industryKindLabel">>): string | null {
  if (item.safetyAlert) return null;
  if (item.genre === "paper") return evidenceTag(item) ?? item.genreLabel;
  // 行业动态 says what kind of business news it is beside the genre (「行业动态 · 融资与上市」, c5-biz 2026-10-26).
  const kind = industryKindTag(item);
  if (item.genre === "industry" && item.genreLabel && kind) return `${item.genreLabel} · ${kind}`;
  return item.genreLabel || evidenceTag(item) || item.laneLabel || null;
}

/**
 * The kind of 行业动态 an item shows beside its genre (c5-biz 2026-10-26: 交易与授权, 融资与上市, 人事与组织, 公司经营, 研发管线), or none:
 * an item the model has not named has no kind, and 「其他」 says nothing the genre has not said, so it is filtered by and never drawn.
 */
export function industryKindTag(item: Partial<Pick<FrontierItem, "industryKind" | "industryKindLabel">>): string | null {
  return item.industryKind && item.industryKind !== "other" ? item.industryKindLabel || null : null;
}

/** 「AI 评分」: one name everywhere — the card's pill, the reader's 推荐理由, a screen reader. */
export const SCORE_LABEL = "AI 评分";

/** 「可能改变实践」 (c3-select): the rare label of an item that could change what many clinicians do now; one name on the card and in the reader. */
export const PRACTICE_LABEL = "可能改变实践";

/** What 「AI 评分」 measures, under its breakdown. */
export const SCORE_NOTE = "衡量对临床和科研读者的重要程度，不代表证据等级";

/** The tier a score reads in: the server's (85 / 70), or from the score itself where a server sent none. */
export function scoreBand(item: Pick<FrontierItem, "score" | "scoreBand">): FrontierScoreBand | null {
  if (item.score === null) return null;
  return item.scoreBand ?? scoreTier(item.score);
}

/** The four parts of a score as its bars draw them — 实践影响 x/30, 权威性 x/30, 新颖性 x/20, 国内相关性 x/20 — or none. */
export function scoreBreakdown(item: Pick<FrontierItem, "scoreParts">): Array<{ key: string; label: string; value: number; max: number }> {
  const parts = item.scoreParts;
  return parts ? FRONTIER_SCORE_PARTS.map(({ key, label, max }) => ({ key, label, value: parts[key], max })) : [];
}

/** One item as Markdown (「⋯ › 复制为 Markdown」): its title linked to the original, what it says, who said it. */
export function itemMarkdown(item: Pick<FrontierItem, "title" | "url" | "summary" | "source" | "evidenceTypeLabel" | "publishedAt">): string {
  const title = item.title.replace(/([[\]])/g, "\\$1");
  const who = [item.source.name, item.evidenceTypeLabel, item.publishedAt?.slice(0, 10)].filter(Boolean).join(" · ");
  return [`**[${title}](${item.url})**`, ...(item.summary ? ["", item.summary] : []), "", who].join("\n");
}

/* ---------------------------------------------------------------- platforms */

/** Where a post was published, as a reader names it; an ordinary web page names no platform. */
export const PLATFORM_LABELS: Readonly<Record<FrontierPlatform, string | null>> = Object.freeze({
  x: "X", wechat: "微信公众号", xiaohongshu: "小红书", douyin: "抖音", zhihu: "知乎", weibo: "微博", bilibili: "哔哩哔哩", channels: "视频号", web: null,
});

/** A post on a social platform: its account is who said it, and the publication it came through is that platform. */
export function isSocialItem(item: Pick<FrontierItem, "platform">): boolean {
  return item.platform !== null && item.platform !== "web";
}

/** The way to the original: a post is 「在 X 查看原帖」, an article (a page, a paper, a WeChat article) 「阅读原文」 (「打开原文」 until 2026-10-31). */
export function originalLinkLabel(item: Pick<FrontierItem, "platform">): string {
  if (!item.platform || item.platform === "web" || item.platform === "wechat") return "阅读原文";
  const platform = PLATFORM_LABELS[item.platform];
  return /^[A-Za-z]/.test(platform ?? "") ? `在 ${platform} 查看原帖` : `在${platform}查看原帖`;
}

/* -------------------------------------------------------------------- times */

/**
 * The zone every time of the feed is read in: Beijing time, whatever the browser's zone is (owner, 2026-10-26: an article its
 * source posted at 19:00 stood under 「今天」 at 05:59 in a browser that was not on Beijing time). The server cuts its days
 * in the same zone (`FRONTIER_FEED_TIME_ZONE`).
 */
export const FEED_TIME_ZONE = "Asia/Shanghai";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** A moment's calendar fields in the feed's zone. */
interface FeedMoment {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

let feedFormat: Intl.DateTimeFormat | null = null;

/** A moment as its wall clock in the feed's zone, or null for one that cannot be read. */
function feedMoment(value: string | number | Date | null | undefined): FeedMoment | null {
  if (value === null || value === undefined || value === "") return null;
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  feedFormat ??= new Intl.DateTimeFormat("en-CA", {
    timeZone: FEED_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const parts: Record<string, number> = {};
  for (const part of feedFormat.formatToParts(at)) if (part.type !== "literal") parts[part.type] = Number(part.value);
  const { year, month, day, hour, minute } = parts;
  if (![year, month, day, hour, minute].every(Number.isFinite)) return null;
  return { year, month, day, hour, minute };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` of a moment in the feed's zone, or null: the key a day group and 「今天」 are decided by. */
export function feedDayKey(value: string | number | Date | null | undefined): string | null {
  const at = feedMoment(value);
  return at ? `${at.year}-${pad(at.month)}-${pad(at.day)}` : null;
}

/**
 * The calendar day a source stated, from the moment it is stored at: the UTC date (a source that gives a day and no hour is stored at
 * 00:00Z of it), as `YYYY-MM-DD`; null for a value that is not a time.
 */
export function statedDayKey(value: string | number | Date | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const at = value instanceof Date ? value : new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString().slice(0, 10);
}

/** A calendar date and its weekday, with the year when browsing dated issues. */
export function shortDate(key: string, { year: includeYear = false } = {}): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return key;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return key;
  return `${includeYear ? `${year}年` : ""}${month}月${day}日 ${WEEKDAYS[date.getUTCDay()]}`;
}

/**
 * Whether a moment stands for a day and no hour: the server places an item whose source stated only its day, and which reached us
 * after that day, at the day's last millisecond in Beijing time (`frontierTimelineAt`: 23:59:59.999), and an event's first or last
 * report inherits it. No source states a time to the millisecond, so the marker is exact. Such a moment has no clock to show.
 */
export function isStatedDayEnd(value: string | number | Date | null | undefined): boolean {
  if (value === null || value === undefined || value === "") return false;
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime()) || at.getUTCMilliseconds() !== 999 || at.getUTCSeconds() !== 59) return false;
  const moment = feedMoment(at);
  return moment?.hour === 23 && moment.minute === 59;
}

/** 「14:05」, the clock in Beijing time; empty for a time that cannot be read or that stands for a day and no hour. */
export function clock(value: string | number | null): string {
  const at = feedMoment(value);
  return at && !isStatedDayEnd(value) ? `${pad(at.hour)}:${pad(at.minute)}` : "";
}

/** 「9月22日 18:01」: a moment named in full, when it is the fact itself (an event's first report). Beijing time. */
export function dateClock(value: string | null): string {
  const at = feedMoment(value);
  if (!at) return "";
  return isStatedDayEnd(value) ? `${at.month}月${at.day}日` : `${at.month}月${at.day}日 ${pad(at.hour)}:${pad(at.minute)}`;
}

/** 「14:05」 today, 「9月22日 14:05」 before: when something was last read. */
export function stamp(value: string | null, now = Date.now()): string {
  if (!value) return "";
  return feedDayKey(value) === feedDayKey(now) ? clock(value) : dateClock(value);
}

/**
 * A day as a list dates it, in Beijing time: 「9月22日」 within this year, 「2025-09-22」 before it (`formatDay`'s forms, read in
 * the feed's zone). Empty for a value that is not a time.
 */
export function feedDay(value: string | number | Date | null | undefined, now = Date.now()): string {
  const at = feedMoment(value);
  if (!at) return "";
  return at.year === feedMoment(now)?.year ? `${at.month}月${at.day}日` : `${at.year}-${pad(at.month)}-${pad(at.day)}`;
}

/**
 * 「今天」「昨天」「3 天前」, by Beijing calendar days, for a moment that stands for a day; past thirty days the date, or nothing where the
 * line names the date already (`beyond: "none"`, as `sinceText`).
 */
function daysAgo(value: string | number | Date, now: number, beyond: "date" | "none" = "date"): string {
  const day = feedDayKey(value);
  const today = feedDayKey(now);
  if (!day || !today) return "";
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days <= 30) return `${days} 天前`;
  return beyond === "date" ? feedDay(value, now) : "";
}

/** 「2 小时前」 / 「9月20日」: how long ago something happened, and past a day the Beijing date; empty for no time. */
export function ago(value: string | null, now = Date.now()): string {
  if (!value) return "";
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return "";
  if (isStatedDayEnd(value)) return daysAgo(value, now);
  return now - ms >= 86_400_000 ? feedDay(ms, now) : relativeTime(ms, now);
}

/**
 * 「刚刚」「5 分钟前」「3 小时前」「2 天前」: how long ago, beside a line that already names the moment (the reader's byline, a follow-up's
 * row). Empty past thirty days, where the date says it better, and for a time that cannot be read or is ahead of the clock.
 */
export function sinceText(value: string | null, now = Date.now()): string {
  if (!value) return "";
  const at = Date.parse(value);
  if (Number.isNaN(at) || at > now + 60_000) return "";
  // A day and no hour: how many Beijing days ago, not hours from a made-up clock.
  if (isStatedDayEnd(value)) return daysAgo(value, now, "none");
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  const days = Math.floor(minutes / (24 * 60));
  return days <= 30 ? `${days} 天前` : "";
}

/**
 * The clock an item stands under in the list (Beijing time), empty for an item whose source gave a day and no hour: its place in the
 * day is where we saw it, which says nothing about when it was said (`date_precision: day`).
 */
export function itemClock(item: Pick<FrontierItem, "timelineAt" | "datePrecision">): string {
  return item.datePrecision === "day" ? "" : clock(item.timelineAt);
}

/**
 * What the clock column says for an item `itemClock` gives no hour (owner, 2026-10-27: a row with only the dot read as a fault): 「当天」,
 * the day the group is headed with, and as the tooltip's words why there is no hour. Null for an item that has one.
 */
export function dayOnlyClock(item: Pick<FrontierItem, "datePrecision">): { text: string; hint: string } | null {
  return item.datePrecision === "day" ? { text: "当天", hint: "来源只给出了日期" } : null;
}

/**
 * A safety alert with nothing written about it (owner, 2026-10-27): the PMDA and PRAC notices come as a title and nothing else, and the
 * day's mix always takes them (`safety-bypass`), so 精选 opened on four rows of 「日本PMDA 修订…的注意事项」. The card reads `summary`
 * alone (the 速读 and the 要点 belong to the reader), so an alert whose summary is empty is title-only. 精选 leaves such an alert to the
 * safety strip at its top (`foldedIntoStrip`); 全部 draws it as it always did.
 */
export function titleOnlyAlert(item: Pick<FrontierItem, "safetyAlert" | "summary">): boolean {
  return item.safetyAlert && !(item.summary ?? "").trim();
}

/**
 * When an item came, in a list that is not cut into days (与我相关, a search by relevance, an event's list), said in the card's meta row
 * after its source: the clock today (「09:06」; 「今天」 for an item that has no hour), the day before (「10月20日」), the year too before
 * this one. A day-grouped list has the clock in its own column instead (`itemClock`). Beijing time.
 */
export function metaTime(item: Pick<FrontierItem, "timelineAt"> & Partial<Pick<FrontierItem, "datePrecision">>, now = Date.now()): string {
  const key = feedDayKey(item.timelineAt);
  if (!key) return "";
  if (key === feedDayKey(now)) return item.datePrecision === "day" ? "今天" : clock(item.timelineAt);
  const [year, month, day] = key.split("-").map(Number);
  return year === feedMoment(now)?.year ? `${month}月${day}日` : `${year}年${month}月${day}日`;
}

/** A day group's heading: 「今天 · 10月23日 周四 · 11 条」, 「10月22日 周三 · 40 条」 — the count once the whole day is on screen. */
export function dayHeading(day: Pick<ItemDay<unknown>, "key" | "label" | "items">, whole: boolean, now = Date.now()): string {
  const today = feedDayKey(now);
  const year = day.key.slice(0, 4);
  const label = day.key !== "unknown" && today && year !== today.slice(0, 4) ? `${year}年${day.label}` : day.label;
  return [day.key === today ? "今天" : null, label, whole ? `${day.items.length} 条` : null].filter(Boolean).join(" · ");
}

/* ---------------------------------------------------------------------- links */

/**
 * A bare address in a text: http(s), up to the first space or a character no address carries in running Chinese text. What trails it
 * — a full stop, a comma, a closing bracket the address did not open — is the sentence's, not the address's (`trimUrl`).
 */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`（）【】「」『』《》，。；：！？、“”‘’]+/g;

/** An address without what the sentence put after it: trailing punctuation, and closing brackets it did not open. */
export function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.slice(-1);
    if (/[.,;:!?'"]/.test(last)) { url = url.slice(0, -1); continue; }
    const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
    if (pairs[last] && url.split(last).length > url.split(pairs[last]).length) { url = url.slice(0, -1); continue; }
    return url;
  }
}

/** The longest an address is shown: its site and the start of its path (the whole address is its tooltip). */
const SHOWN_URL_MAX = 40;

/**
 * An address as a reader takes it in: the site without `www.`, then the path — whole if the two fit in 40 characters, else its first
 * segment and 「…」 (「fda.gov/vaccines-blood-biologics/…」), else cut at 40. The query and the fragment are not shown.
 */
export function shortUrl(url: string): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return url.length > SHOWN_URL_MAX ? `${url.slice(0, SHOWN_URL_MAX - 1)}…` : url; }
  const host = parsed.hostname.replace(/^www\./, "");
  let path = parsed.pathname.replace(/\/+$/, "");
  try { path = decodeURI(path); } catch { /* an address that is not valid percent-encoding is shown as it came */ }
  const whole = `${host}${path}`;
  if (whole.length <= SHOWN_URL_MAX) return whole;
  const first = path.split("/").filter(Boolean)[0];
  const head = first ? `${host}/${first}/…` : "";
  if (head && head.length <= SHOWN_URL_MAX) return head;
  return `${whole.slice(0, SHOWN_URL_MAX - 1)}…`;
}

/** A piece of a text: its own words, or an address in it. */
export type TextPiece = string | { url: string };

/** A text cut into its words and its bare addresses, in order; what trails an address stays with the words after it. */
export function splitUrls(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let rest = 0;
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const url = trimUrl(match[0]);
    if (!/^https?:\/\/[^/]+\.[^/]/.test(url)) continue;
    if (match.index > rest) pieces.push(text.slice(rest, match.index));
    pieces.push({ url });
    rest = match.index + url.length;
  }
  if (rest < text.length) pieces.push(text.slice(rest));
  return pieces;
}

/** An address as compared with an item's own: no trailing slash, no fragment, `http` and `https` alike, the site's `www.` aside. */
export function sameAddress(a: string, b: string): boolean {
  const key = (value: string) => value.trim().replace(/#.*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();
  return key(a) === key(b);
}

/* ---------------------------------------------------------------------- days */

export interface ItemDay<T = FrontierItem> {
  /** `2026-09-22`, or `unknown` for an item with no readable time. */
  key: string;
  /** 「9月22日 周二」, or 「日期不明」. */
  label: string;
  items: T[];
}

/**
 * The list, cut into days by the list's own axis (`timelineAt`), in Beijing time. The feed's items and an event's reports are both
 * cut by it. Items arrive newest first, so a day is a run of neighbours; a day is never split in two even when the server's order and
 * the calendar disagree, and a time that cannot be read is a day of its own.
 */
export function groupByDay<T extends { timelineAt: string }>(items: readonly T[]): Array<ItemDay<T>> {
  const days: Array<ItemDay<T>> = [];
  const byKey = new Map<string, ItemDay<T>>();
  for (const item of items) {
    const key = feedDayKey(item.timelineAt) ?? "unknown";
    let day = byKey.get(key);
    if (!day) {
      day = { key, label: key === "unknown" ? "日期不明" : shortDate(key), items: [] };
      byKey.set(key, day);
      days.push(day);
    }
    day.items.push(item);
  }
  return days;
}

/* ----------------------------------------------------------------------- hot */

const PRIMARY_WORDS: Readonly<Record<FrontierPrimaryKind, string>> = Object.freeze({
  paper: "含原始论文",
  official: "含官方公告",
  guideline: "含指南原文",
  label: "含说明书原文",
});

const PRIMARY_HELD: Readonly<Record<FrontierPrimaryKind, string>> = Object.freeze({
  paper: "有论文原文",
  official: "有官方公告",
  guideline: "有指南原文",
  label: "有说明书原文",
});

/** 「01」: a rank as the hot list sets it, two digits and tabular. */
export function rankLabel(rank: number): string {
  return String(rank).padStart(2, "0");
}

/**
 * The colour of a rank: the first three in 青 / 浅青 / 琥珀 (plan §6.2) —
 * never red, which is the safety alerts'. Three steps that each read at
 * 4.5:1 and more on white, and that are the colours the 「新」 and 「升温」
 * tags already wear on the same list, so the ranks spend no colour of their
 * own. The rest are metadata grey.
 */
export function rankTone(rank: number): string {
  return rank === 1 ? "text-accent-strong" : rank === 2 ? "text-accent" : rank === 3 ? "text-warn" : "text-text-3";
}

/** 「↑2」 or 「新」: a hot event's move against the list six hours before. A fall is not said (plan §6.2). */
export function rankChangeLabel(change: FrontierHotEvent["rankChange"]): string | null {
  if (change === "new") return "新";
  return typeof change === "number" && change > 0 ? `↑${change}` : null;
}

/**
 * “3 小时前更新”, “9月20日更新”, “2025-09-20 更新”: a time that ends in a digit
 * takes the typed half-width space before 更新 (spec §5.5).
 */
export function updatedText(when: string): string {
  return /[A-Za-z0-9]$/.test(when) ? `${when} 更新` : `${when}更新`;
}

function updated(value: string | null, now: number): string | null {
  const when = ago(value, now);
  return when ? updatedText(when) : null;
}

/**
 * A hot row's line: 「2 家机构报道 · 含原始论文 · 3 小时前更新」 on the current
 * list; on a week's or a month's ranking what the window held —
 * 「9 家机构报道 · 含原始论文 · 在榜 31 小时 · 最高第 2 名」. Counts are of
 * institutions, never of feeds; nothing is said that the server did not count.
 */
export function hotRowMeta(event: Pick<FrontierHotEvent, "sourceCount72h" | "primary" | "hasPrimary" | "lastAt" | "period">, now = Date.now()): string {
  const primary = event.primary ? PRIMARY_WORDS[event.primary] : event.hasPrimary ? "含一手材料" : null;
  if (event.period) {
    return [
      event.period.institutions > 0 ? `${event.period.institutions} 家机构报道` : null,
      primary,
      event.period.hoursOnList ? `在榜 ${event.period.hoursOnList} 小时` : null,
      event.period.bestRank ? `最高第 ${event.period.bestRank} 名` : null,
    ].filter(Boolean).join(" · ");
  }
  return [
    event.sourceCount72h > 0 ? `${event.sourceCount72h} 家机构报道` : null,
    primary,
    updated(event.lastAt, now),
  ].filter(Boolean).join(" · ");
}

const WINDOW_SPANS: Readonly<Record<FrontierHotWindow, string>> = Object.freeze({ current: "近 72 小时", week: "近 7 天", month: "近 30 天" });

/** 「（北京时间）」: whose clock a stamp that states a time is read on, said once on the stamp (c5-reader, 2026-10-26). */
export const FEED_ZONE_NOTE = `（${zoneName(FEED_TIME_ZONE)}）`;

/** 「近 72 小时 · 22:40 更新（北京时间）」: the span a ranking covers and when it was taken. */
export function hotBoardStamp(window: FrontierHotWindow, takenAt: string | null): string {
  const taken = clock(takenAt);
  return taken ? `${WINDOW_SPANS[window]} · ${taken} 更新${FEED_ZONE_NOTE}` : WINDOW_SPANS[window];
}

/**
 * A trend as an SVG polyline in a `width` × `height` box: the points with a
 * reading, oldest first, scaled between their own lowest and highest (a flat
 * line sits in the middle), spaced by their actual timestamps, and the last
 * point, which the chart marks. Null with fewer than two readings or no time span.
 *
 * A reading that is missing keeps its place on the time axis and breaks the
 * line: each run of consecutive readings is its own `M … L …` segment, and no
 * stroke crosses a gap (design reference §11.2 — a gap is shown, never joined
 * over). A reading with a gap on both sides has no neighbour to be joined to,
 * so it is returned in `dots` for the chart to mark and is not in `path`.
 */
export function sparkline(points: readonly FrontierTrendPoint[], width: number, height: number, inset = 2): { path: string; last: { x: number; y: number }; dots: { x: number; y: number }[] } | null {
  const read = points.flatMap((point, index) => (point.heat === null ? [] : [{ index, heat: point.heat }]));
  if (read.length < 2) return null;
  const start = Date.parse(points[0].at);
  const span = Date.parse(points[points.length - 1].at) - start;
  if (!Number.isFinite(span) || span <= 0) return null;
  const low = Math.min(...read.map((point) => point.heat));
  const high = Math.max(...read.map((point) => point.heat));
  const x = (index: number) => inset + ((Date.parse(points[index].at) - start) / span) * (width - inset * 2);
  const y = (heat: number) => (high === low ? height / 2 : inset + (1 - (heat - low) / (high - low)) * (height - inset * 2));
  const round = (value: number) => Math.round(value * 10) / 10;
  const runs: { x: number; y: number }[][] = [];
  let before = -2;
  for (const point of read) {
    const coord = { x: round(x(point.index)), y: round(y(point.heat)) };
    if (point.index === before + 1) runs[runs.length - 1].push(coord);
    else runs.push([coord]);
    before = point.index;
  }
  const lastRun = runs[runs.length - 1];
  return {
    path: runs.filter((run) => run.length > 1).map((run) => run.map((point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`).join(" ")).join(" "),
    last: lastRun[lastRun.length - 1],
    dots: runs.filter((run) => run.length === 1).map((run) => run[0]),
  };
}

/* --------------------------------------------------------------------- event */

/** 「有论文原文」, 「有一手材料」 or 「暂无」: whether the parties' own texts are among the reports. */
export function primaryHeld(event: Pick<FrontierEvent, "primary" | "hasPrimary" | "items">): string {
  if (event.primary) return PRIMARY_HELD[event.primary];
  return event.hasPrimary || event.items.some((item) => item.role === "primary") ? "有一手材料" : "暂无";
}

/* --------------------------------------------------------------------- daily */

/** The name a reader knows a time zone by: 「北京时间」 for the platform's own; else the browser's long name for it; else its IANA name. */
export function zoneName(timeZone: string): string {
  if (timeZone === "Asia/Shanghai") return "北京时间";
  try {
    const name = new Intl.DateTimeFormat("zh-CN", { timeZone, timeZoneName: "long" }).formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value;
    return name || timeZone;
  } catch {
    return timeZone;
  }
}

/** 「07:30（北京时间）」: the clock the server publishes by and whose clock it is. */
export function scheduleLabel(schedule: { time: string; timeZone: string }): string {
  return `${schedule.time}（${zoneName(schedule.timeZone)}）`;
}

/** 「52 条 · 约 9 分钟」; the minutes only where the server has counted them. */
export function dailyMeta(issue: Pick<FrontierDaily, "itemCount" | "readingMinutes">): string {
  return [`${issue.itemCount} 条`, ...(issue.readingMinutes > 0 ? [`约 ${issue.readingMinutes} 分钟`] : [])].join(" · ");
}

/* ------------------------------------------------------------------ research */

/** What the first question asks about: a study's design, a guideline's grounds, a decision's grounds, or a claim's. */
type Grounds = "study" | "guideline" | "decision" | "claim";

const STUDY_TYPES: ReadonlySet<string> = new Set(["rct", "systematic-review", "observational", "real-world"]);

/**
 * The first question follows what the item is: 「这项研究可靠吗」 on a policy
 * reading or a recall asks after a design it does not have (acceptance
 * 2026-09-22, F13).
 */
function groundsOf(item: Pick<FrontierItem, "evidenceType" | "sourceType">): Grounds {
  if ((item.evidenceType && STUDY_TYPES.has(item.evidenceType)) || item.sourceType === "preprint") return "study";
  if (item.evidenceType === "guideline") return "guideline";
  if (item.evidenceType === "regulatory-decision" || item.evidenceType === "safety-notice") return "decision";
  return "claim";
}

const FIRST_QUESTION: Readonly<Record<Grounds, string>> = Object.freeze({
  study: "这项研究可靠吗？请读原文，评估研究设计、样本、对照和偏倚风险，说明结论能不能用于临床决策。",
  guideline: "这份指南的推荐依据是什么？请读原文，列出主要推荐、各自的证据等级和所依据的研究，说明与现行做法有什么不同。",
  decision: "这项决定依据什么？请读原文，说明决定的内容、所依据的数据，涉及哪些药品、器械或患者，临床上需要怎么做。",
  claim: "这条消息的依据是什么？请读原文，找出它所依据的研究、数据或文件，说明哪些说法有证据支持、哪些还没有。",
});

/** What names an item in a draft: the item, its source and when, and the id the assistant reads it by. */
export interface AskItem {
  id: string;
  title: string;
  source?: { name: string } | null;
  publishedAt?: string | null;
  url?: string | null;
}

/**
 * The compact line a conversation opened from an item starts with (c3-ask): the title, the source and the day, and `frontier:<id>`,
 * the name the assistant's feed tool reads the item by — its text, 速读 and 要点 — then the original's address, which the answer
 * cites and which stands in if the feed no longer holds the item.
 */
export function itemLine(item: AskItem): string {
  const where = [item.source?.name, item.publishedAt?.slice(0, 10)].filter(Boolean).join(" · ");
  return [`“${item.title}”${where ? `（${where}）` : ""} frontier:${item.id}`, ...(item.url ? [`原文：${item.url}`] : [])].join("\n");
}

/**
 * 「就此提问」: the draft a question opens the conversation with — the question, then the item's line — or, for the reader's own
 * question, the item's line alone for them to write beside. It lands in the composer unsent.
 */
export function askDraft(item: AskItem, question: string | null): string {
  return question ? `${question}\n\n${itemLine(item)}` : itemLine(item);
}

/**
 * The card's and the reader's 「深入研究」: one question that fits the item — a study's reliability, a guideline's grounds, a decision's
 * basis, a claim's evidence — and what it means in practice, then the item's line. It lands in the composer as a draft the researcher
 * sends or rewrites (owner, 2026-09-24: no menu of prepared questions to choose from first). The item itself is read by the
 * assistant through its id (`itemLine`).
 */
export function researchQuestion(item: Pick<FrontierItem, "evidenceType" | "sourceType">): string {
  return `${FIRST_QUESTION[groundsOf(item)]}它对临床实践和我的研究意味着什么，也请一并说明。`;
}

/** The whole draft of 「深入研究」: that question, then the item's line. */
export function researchDraft(item: FrontierItem): string {
  return askDraft(item, researchQuestion(item));
}

/**
 * The topic page's 「就此提问」: the general medical question the event raised, with the topic's title under it. A topic is the feed's
 * own index of an event, not an item the assistant can read, so the draft names the topic and no origin is recorded.
 */
export function topicAskDraft(topic: { title: string; question: string }): string {
  return topic.question && topic.question !== topic.title ? `${topic.question}\n\n前沿动态热点话题：“${topic.title}”` : `${topic.title}\n\n前沿动态热点话题`;
}

/** The event page's 「深入研究」: the event with its first-hand sources, for the composer. */
export function eventResearchDraft(event: FrontierEvent): string {
  const primary = event.items.filter((item) => item.role === "primary");
  const sources = (primary.length > 0 ? primary : event.items).slice(0, 8)
    .map((item) => `- ${item.source.name}：${item.title}（${item.url}）`);
  return [
    "请围绕这个事件做一次深入研究：一手来源各自说了什么，报道之间有哪些出入，对临床实践和我的研究意味着什么。",
    "",
    `事件：${event.title}`,
    ...(event.digest ? [`综述：${event.digest}`] : []),
    ...(sources.length > 0 ? [primary.length > 0 ? "一手来源：" : "报道：", ...sources] : []),
  ].join("\n");
}
