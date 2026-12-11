import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { BookmarkPlus, Plus, SearchX, Settings2 } from "lucide-react";
import { FRONTIER_SPECIALTY_LABELS_ZH } from "@evimed/domain";
import {
  addFrontierFollow,
  frontierErrorMessage,
  FRONTIER_FOLLOWS_CHANGED,
  FRONTIER_FOLLOWS_SEEN,
  listFrontierFollows,
  type FrontierFollow,
} from "@/lib/frontierClient";
import { fetchFrontierPrefs, type FrontierPrefs } from "@/lib/frontierPrefs";
import { listFollowedEvidence, type EvidenceCard } from "@/lib/evidenceZoneClient";
import { fetchZoneDirectory, type ZoneSummary } from "@/lib/evidenceTopicClient";
import { toast } from "@/lib/toast";
import { EmptyState } from "@/components/cards/EmptyState";
import { LoadError } from "@/components/cards/LoadError";
import { Button, buttonClasses } from "@/components/ui/Button";
import { navItemClasses } from "@/components/ui/NavItem";
import { ScrollRegion } from "@/components/ui/ScrollRegion";
import type { FollowChoice } from "./FrontierControls";
import { FollowedEvidenceZones } from "./FollowedEvidenceZones";
import { FrontierOnboarding } from "./FrontierOnboarding";
import { FrontierSkeleton } from "./FrontierSkeleton";

/** What the reader follows, read once for the whole 关注 view: the topics of the feed, the evidence zones, and whether they answered. */
export interface FollowingState {
  /** Nothing read yet. */
  loading: boolean;
  /** Why the follows could not be read; never shown as "you follow nothing". */
  error: string | null;
  /** The follows that bring items into the feed (not muted), of every kind. */
  topics: FrontierFollow[];
  /** The reader's own zones and the ones they follow (「我的专区与关注的专区」). */
  zones: ZoneSummary[];
  /** Whether this reader may make a zone (the directory says so), for 「新建专区」. */
  canCreateZone: boolean;
  /** The latest cards of those zones. */
  cards: EvidenceCard[];
  /**
   * Whether the reader finished or skipped the onboarding card; a server without the answer's route counts as answered (no card
   * is offered where its answer could not be kept).
   */
  answered: boolean;
  /** The parts that could not be read (UX-following-read-state): said with the retry, never drawn as nothing followed. */
  zonesFailed: boolean;
  cardsFailed: boolean;
  retry: () => void;
}

/**
 * The follows, the reader's own and followed zones and the onboarding answer, asked together — the view needs all three to say what there is to
 * show — and asked again when a follow changes (the card menu, the 管理关注 drawer, 「筛选」's 关注). The recent cards are a courtesy:
 * where they cannot be read the zones still stand. While the view is away its last answer is kept, and shown while the new one is read.
 */
export function useFollowing(enabled: boolean): FollowingState {
  const [read, setRead] = useState<Pick<FollowingState, "topics" | "zones" | "canCreateZone" | "cards" | "answered" | "zonesFailed" | "cardsFailed"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const load = () => {
      // The follows decide the view; the zones and their recent cards are read beside them, each on its own, so a zone directory
      // that cannot be read does not hide the person's follows, and neither failure is drawn as "nothing followed".
      Promise.all([
        listFrontierFollows(),
        fetchZoneDirectory("mine").then((zones) => zones, () => null),
        listFollowedEvidence().then((page) => page.items, () => null),
        fetchFrontierPrefs().then((prefs) => Boolean(prefs.onboardedAt || prefs.skippedAt), () => true),
      ]).then(
        ([follows, zones, cards, answered]) => {
          if (!active) return;
          setRead({ topics: follows.filter((follow) => !follow.muted), zones: zones?.zones ?? [], canCreateZone: zones?.canCreate ?? false, cards: cards ?? [], answered,
            zonesFailed: zones === null, cardsFailed: cards === null });
          setError(null);
        },
        (caught: unknown) => { if (active) setError(frontierErrorMessage(caught)); },
      );
    };
    load();
    // A follow made elsewhere (a card's menu, the drawer) changes what this view holds.
    window.addEventListener(FRONTIER_FOLLOWS_CHANGED, load);
    // A follow's feed was opened: the counts beside the follows are read again.
    window.addEventListener(FRONTIER_FOLLOWS_SEEN, load);
    return () => { active = false; window.removeEventListener(FRONTIER_FOLLOWS_CHANGED, load); window.removeEventListener(FRONTIER_FOLLOWS_SEEN, load); };
  }, [enabled, attempt]);
  const retry = useCallback(() => { setError(null); setAttempt((value) => value + 1); }, []);
  return {
    loading: read === null && error === null, error, topics: read?.topics ?? [], zones: read?.zones ?? [], canCreateZone: read?.canCreateZone ?? false, cards: read?.cards ?? [],
    answered: read?.answered ?? true, zonesFailed: read?.zonesFailed ?? false, cardsFailed: read?.cardsFailed ?? false, retry,
  };
}

/** The entry an address names (`follow=`): 与我相关 when it names none — the first entry —, `all`, a follow's id, or `zone:<id>`. */
export function readFollowChoice(value: string | null): FollowChoice {
  const text = value?.trim() ?? "";
  if (!text || text === "foryou") return { kind: "foryou" };
  if (text === "all") return { kind: "all" };
  if (text.startsWith("zone:") && text.length > 5) return { kind: "zone", id: text.slice(5) };
  return { kind: "follow", id: text };
}

/** The address's word for an entry. */
export function followChoiceParam(choice: FollowChoice): string {
  if (choice.kind === "follow") return choice.id;
  if (choice.kind === "zone") return `zone:${choice.id}`;
  return choice.kind;
}

/** The kinds a follow can be, in the reader's words and in the order the list groups them. */
const KIND_GROUPS: ReadonlyArray<[FrontierFollow["kind"], string]> = [
  ["query", "关注词"], ["specialty", "专科"], ["tag", "标签"], ["drug", "药物"], ["topic", "主题"], ["source", "来源"], ["event", "事件"],
];

/** The server stops counting here (`FRONTIER_FOLLOW_COUNT_CAP`): a number this high reads 「99+」. */
const NEW_COUNT_CAP = 99;

/** A follow as the list and its token say it: a tag with its 「#」. */
export function followLabel(follow: FrontierFollow): string {
  return follow.kind === "tag" ? `#${follow.label}` : follow.label;
}

/** What the entry an address names is called (for its token): a follow's or a zone's name, or nothing for the two lists. */
export function followChoiceLabel(choice: FollowChoice, state: FollowingState): string | null {
  if (choice.kind === "follow") {
    const follow = state.topics.find((entry) => entry.id === choice.id);
    return follow ? followLabel(follow) : null;
  }
  if (choice.kind === "zone") return state.zones.find((zone) => zone.id === choice.id)?.title ?? null;
  return null;
}

/**
 * The onboarding answer as the reader's first follows (owner, 2026-10-25): each chosen specialty and each chosen tag, where it is not
 * followed already. A follow that could not be made is said once; the others stand.
 */
export async function followAnswers(answer: FrontierPrefs | undefined, held: readonly FrontierFollow[]): Promise<void> {
  if (!answer) return;
  const has = (kind: FrontierFollow["kind"], key: string) => held.some((follow) => follow.kind === kind && follow.key.toLowerCase() === key.toLowerCase() && !follow.muted);
  const wanted = [
    ...answer.specialties.filter((key) => !has("specialty", key)).map((key) => ({ kind: "specialty" as const, key, label: FRONTIER_SPECIALTY_LABELS_ZH[key] ?? key })),
    ...answer.interestTags.filter((tag) => !has("tag", tag.slug)).map((tag) => ({ kind: "tag" as const, key: tag.slug, label: tag.name })),
  ];
  if (wanted.length === 0) return;
  const settled = await Promise.allSettled(wanted.map((follow) => addFrontierFollow(follow)));
  const failed = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) toast.error(frontierErrorMessage(failed.reason));
}

/**
 * 关注's list (owner, 2026-10-25): 与我相关 (ranked), 全部关注 (newest first), then each followed thing under its kind — and the followed
 * evidence zones — with the number of new items where the server counts them, and at its foot 「添加关注 · 管理」, the 管理关注 drawer.
 * Every entry is an address (`follow=`), so Back and a shared link land on it; `onPick` hears the choice (on a phone it closes the
 * 「筛选」 sheet the list is the first section of). The controls stay above the feed at every width.
 * Anatomy: Primary follow views and management actions, followed by grouped horizontal follow links.
 * Variants: Supplied specialty, tag, topic, source, event and zone groups appear only when populated.
 * States: The selected address and supplied unread counts retain their existing meaning.
 * Hit area: Rounded shared navigation links and shared management buttons.
 * Keyboard: Native links keep order; the overflowing category region supports keyboard scrolling.
 * Long content: Long labels truncate within a bounded pill and the strip retains every destination.
 * Theme: Semantic selected surfaces with neutral group labels.
 * Responsive: One row above 1000 px of available width; two rows on narrow screens with labelled icon actions.
 * Verification: FollowingView tests cover addresses, groups, counts, management and selection.
 */
export function FollowList({ state, choice, hrefFor, onManage, onPick, onCreateZone, titled = false }: {
  state: FollowingState;
  choice: FollowChoice;
  hrefFor: (choice: FollowChoice) => string;
  onManage: () => void;
  onPick?: () => void;
  /** With it the list has 「新建专区」, where 「关注一个药物、试验或问题」 used to be: a typed follow is a zone of one's own now (2026-10-29). */
  onCreateZone?: () => void;
  /** Named on the page (a section of the 「筛选」 sheet among the filters' groups). */
  titled?: boolean;
}) {
  const navigation = useRef<HTMLElement>(null);
  useEffect(() => {
    const categories = navigation.current?.querySelector<HTMLElement>("[data-follow-categories]");
    const box = categories?.parentElement;
    const selected = categories?.querySelector<HTMLElement>("[aria-current='page']");
    if (!box || !selected) return;
    const bounds = box.getBoundingClientRect();
    const target = selected.getBoundingClientRect();
    if (target.left < bounds.left || target.right > bounds.right) {
      box.scrollLeft += target.left - bounds.left - (box.clientWidth - target.width) / 2;
    }
  }, [choice, state.topics, state.zones]);
  const current = (entry: FollowChoice) => followChoiceParam(entry) === followChoiceParam(choice);
  const item = (entry: FollowChoice, label: string, count?: number) => (
    <li key={followChoiceParam(entry)}>
      <Link to={hrefFor(entry)} aria-current={current(entry) ? "page" : undefined} className={navItemClasses({ current: current(entry), variant: "page", className: "w-auto max-w-64 shrink-0 rounded-full px-3" })} onClick={onPick}>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && <span className="shrink-0 text-caption tabular-nums text-text-3" aria-label={`${count >= NEW_COUNT_CAP ? `至少 ${NEW_COUNT_CAP}` : count} 条新动态`}>{count >= NEW_COUNT_CAP ? `${NEW_COUNT_CAP}+` : count}</span>}
      </Link>
    </li>
  );
  return (
    <nav ref={navigation} aria-label="我的关注" data-frontier-follows="" className="min-w-0 space-y-1 rounded-panel px-2.5 py-1.5 [container-type:inline-size]">
      {titled && <p aria-hidden="true" className="px-2 text-compact text-text-3">我的关注</p>}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 [@container(min-width:62.5rem)]:flex">
        <ul className="flex w-fit min-w-0 shrink-0 items-center gap-0.5 rounded-panel border border-faint bg-surface p-0.5">
          {item({ kind: "foryou" }, "与我相关")}
          {item({ kind: "all" }, "全部关注")}
        </ul>
        {(state.topics.length > 0 || state.zones.length > 0) && <div className="col-span-2 row-start-2 min-w-0 [@container(min-width:62.5rem)]:flex-1">
          <ScrollRegion label="关注分类">
            <div data-follow-categories="" className="flex w-max min-w-full items-center gap-2">
              {KIND_GROUPS.map(([kind, word]) => {
                const follows = state.topics.filter((follow) => follow.kind === kind);
                if (follows.length === 0) return null;
                return (
                  <div key={kind} role="group" aria-label={word} className="flex shrink-0 items-center gap-1 border-l border-faint pl-2 first:border-l-0 first:pl-0">
                    <p aria-hidden="true" className="px-1 text-compact text-text-3">{word}</p>
                    <ul className="flex items-center gap-1">{follows.map((follow) => item({ kind: "follow", id: follow.id }, followLabel(follow), follow.newItems))}</ul>
                  </div>
                );
              })}
              {state.zones.length > 0 && (
                <div role="group" aria-label="我的专区与关注的专区" className="flex shrink-0 items-center gap-1 border-l border-faint pl-2 first:border-l-0 first:pl-0">
                  <p aria-hidden="true" className="px-1 text-compact text-text-3">专区</p>
                  <ul className="flex items-center gap-1">{state.zones.map((zone) => item({ kind: "zone", id: zone.id }, zone.title))}</ul>
                </div>
              )}
            </div>
          </ScrollRegion>
        </div>}
        <div className="col-start-2 row-start-1 flex shrink-0 items-center justify-end gap-1">
          {onCreateZone && state.canCreateZone && (
            <Button variant="secondary" size="sm" className="max-sm:h-11 max-sm:w-11 max-sm:p-0 coarse:min-h-11" onClick={onCreateZone}>
              <Plus size={16} aria-hidden="true" /><span className="max-sm:sr-only">新建专区</span>
            </Button>
          )}
          <Button variant="text" size="sm" className="max-sm:h-11 max-sm:w-11 max-sm:p-0 coarse:min-h-11" onClick={onManage}>
            <Settings2 size={16} aria-hidden="true" /><span className="max-sm:sr-only">添加关注 · 管理</span>
          </Button>
        </div>
      </div>
    </nav>
  );
}

/**
 * 关注 (owner, 2026-10-25: 「那就是订阅关注吧」): the entry the reader has open in the page's follow navigation:
 *
 *  - 与我相关: the ranked list the server chose for the reader (`forYou`);
 *  - 全部关注: the followed zones' latest cards, then the feed of every follow (`feed`); with nothing followed, the onboarding card —
 *    角色, 专科, 标签, 跳过 — whose answers become the first follows, or, once it was answered, one sentence and the way to start;
 *  - one follow: the feed narrowed to it, 「筛选」 still applying (`feed`);
 *  - one followed zone: its latest cards.
 * Anatomy: the selected feed or zone preview below the parent-supplied follow navigation.
 * Variants: personalized, all-follow, individual-follow and individual-zone views.
 * States: loading skeleton, read error/retry, onboarding, empty follow list and readable content.
 * Hit area: shared controls and native links, including recovery to the followed-zone directory.
 * Keyboard: links and buttons preserve native keyboard operation.
 * Long content: supplied feed and shared zone rows own wrapping.
 * Theme: existing list, empty-state and button components use semantic tokens.
 * Responsive: the parent keeps navigation above the full-width content at every width.
 * Verification: FollowingView.test.tsx covers view selection, empty states and missing-zone recovery.
 */
export function FollowingView({ state, choice, forYou, feed, onAdd, onAnswered }: {
  state: FollowingState;
  choice: FollowChoice;
  /** 与我相关, as the page reads it. */
  forYou: ReactNode;
  /** The feed of the follows (all, or the one narrowed to). */
  feed: ReactNode;
  /** Opens 管理关注, where a follow is added. */
  onAdd: () => void;
  /** The onboarding card was finished or skipped, with its answer: the page makes the first follows and reads again. */
  onAnswered: (answer: FrontierPrefs | undefined) => void;
}) {
  if (state.error) return <LoadError message={state.error} onRetry={state.retry} />;
  if (state.loading) return <FrontierSkeleton layout="discovery" />;
  // Nothing is followed only when the zones were read too: a directory that failed is no proof of none.
  const nothing = state.topics.length === 0 && state.zones.length === 0 && !state.zonesFailed;
  const zonesFailure = state.zonesFailed ? <LoadError message="暂时读不到你的专区。" onRetry={state.retry} /> : null;
  const cardsFailure = state.cardsFailed && state.zones.length > 0 ? <LoadError message="暂时读不到专区的新卡片。" onRetry={state.retry} /> : null;
  switch (choice.kind) {
    case "foryou":
      return forYou;
    case "zone": {
      const zone = state.zones.find((candidate) => candidate.id === choice.id);
      if (!zone && state.zonesFailed) return zonesFailure;
      if (!zone) return <EmptyState icon={SearchX} title="这个专区已不在关注里" action={<Link to="/app/frontier?view=zones&scope=mine" className={buttonClasses({ variant: "secondary" })}>查看关注的专区</Link>} />;
      return <div className="space-y-3">{cardsFailure}<FollowedEvidenceZones zones={[zone]} cards={state.cards.filter((card) => card.zoneId === zone.id)} /></div>;
    }
    case "follow":
      return feed;
    default:
      if (nothing && !state.answered) {
        return <FrontierOnboarding onClose={(saved, answer) => onAnswered(saved ? answer : undefined)} />;
      }
      if (nothing) {
        return (
          <EmptyState
            icon={BookmarkPlus}
            title="关注药物、主题、专科或证据专区，它们的新动态会汇总在这里。"
            action={(
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button onClick={onAdd}>添加关注</Button>
                <Link to="/app/frontier?view=zones" className={buttonClasses({ variant: "text" })}>浏览证据专区</Link>
              </div>
            )}
          />
        );
      }
      return (
        <div className="space-y-6">
          {zonesFailure}
          {cardsFailure}
          {state.zones.length > 0 && <FollowedEvidenceZones zones={state.zones} cards={state.cards} />}
          {state.topics.length > 0 && feed}
        </div>
      );
  }
}
