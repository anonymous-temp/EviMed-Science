import { useEffect, useRef, useState } from "react";
import { ArrowUpLeft, BookOpen, ClipboardList, FlaskConical, Pill } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { EmptyState } from "@/components/cards/EmptyState";
import { List, ListRow } from "@/components/ui/ListRow";
import { Note } from "@/components/ui/Note";
import { PendingFeedback } from "@/components/ui/PendingFeedback";
import { SearchComposer } from "@/components/ui/SearchComposer";
import { Tag } from "@/components/ui/Tag";
import { EVIMED_SEARCH_CATEGORIES, type EvimedSearchCategory } from "@/lib/evimedSearchClient";
import { formatClock, formatDate, formatNumber } from "@/lib/format";
import { useProjectStore } from "@/lib/projects";
import { useEvimedSearchTopics } from "@/lib/useEvimedSearchTopics";

const SEARCH_PROMPTS: Record<EvimedSearchCategory, string> = {
  literature: "输入疾病、干预措施或研究主题",
  guidelines: "输入疾病、专科或指南主题",
  drugs: "输入药品通用名或商品名",
  trials: "输入疾病、干预措施或试验名称",
};

const CATEGORY_ICONS: Record<EvimedSearchCategory, typeof BookOpen> = {
  literature: BookOpen,
  guidelines: ClipboardList,
  drugs: Pill,
  trials: FlaskConical,
};

/**
 * Component: EvimedSearchHome; owner: H; rules: DS21, DS22.
 * Anatomy: Category search composer followed by project-scoped topic choices and dated source previews.
 * Variants: Literature, guidelines, drugs and trials scope the next query.
 * States: Manual search remains available during topic loading, empty and retryable failure; refresh failures preserve topics; stale and example feeds are labelled.
 * Hit area: SearchComposer and full Button cards own their targets; source buttons are siblings, never nested controls.
 * Keyboard: Topic activation fills and focuses the textarea; Enter submits, Shift+Enter inserts a line, IME is preserved; source Drawer traps focus and Escape returns it.
 * Long content: Queries and descriptions wrap; at most three topics are requested.
 * Theme: Semantic paper/accent/text roles; placeholders use reduced-motion-safe pulse.
 * Responsive: Topic choices stack on narrow screens and use three columns from sm.
 * Verification: EvimedSearchHome.test.tsx and EvimedSearchPage.test.tsx cover reads, races, recovery and fill-only activation; browser/AT checks remain separate.
 */
export function EvimedSearchHome({ category, draft, onDraftChange, onSubmit, onClear, onCompositionChange, onCategoryChange, focusQuery = false }: {
  category: EvimedSearchCategory;
  draft: string;
  onDraftChange(value: string): void;
  onSubmit(): void;
  onClear(): void;
  onCompositionChange(value: boolean): void;
  onCategoryChange?(next: EvimedSearchCategory): void;
  focusQuery?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const projectId = useProjectStore(state => state.currentId);
  const { state: topics, retry, requestKey } = useEvimedSearchTopics(projectId || null, category);
  const [sourceSelection, setSourceSelection] = useState<{ key: string; id: string } | null>(null);
  useEffect(() => { if (focusQuery) input.current?.focus(); }, [focusQuery]);
  const prompt = SEARCH_PROMPTS[category];
  const TopicIcon = CATEGORY_ICONS[category];
  const data = topics.status === "success" ? topics.data : null;
  const recommendation = data?.recommendation;
  const categoryDataThrough = data?.topics.reduce<string | null>((latest, topic) => {
    const value = topic.basis?.latestAt;
    return value && (!latest || Date.parse(value) > Date.parse(latest)) ? value : latest;
  }, null) ?? null;
  const selectedTopic = sourceSelection?.key === requestKey ? data?.topics.find(topic => topic.id === sourceSelection.id && topic.basis) : null;
  const refreshFailed = topics.status === "success" && !!topics.refreshError;
  const refreshing = topics.status === "success" && topics.refreshing;
  return (
    <section aria-label="医学检索首页" data-search-home="" className="mx-auto w-full max-w-5xl">
      <div className="mx-auto max-w-3xl pt-4 md:pt-8">
        <h2 className="text-center text-display font-semibold text-text">从医学问题出发，找到有据可循的答案。</h2>
        <p className="mt-2 text-center text-ui text-text-3">检索文献、指南、药品与临床试验</p>
        {onCategoryChange && <div className="mt-5 flex justify-center">
          <div role="group" aria-label="切换检索类别" data-search-category-tray="" className="inline-flex flex-wrap items-center">
            {EVIMED_SEARCH_CATEGORIES.map(item => {
              const Icon = CATEGORY_ICONS[item.value];
              const active = item.value === category;
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={active}
                  data-search-category-tab={active ? "active" : undefined}
                  onClick={() => onCategoryChange(item.value)}
                  className={`inline-flex items-center gap-1.5 text-ui ${active ? "font-semibold" : "font-normal"}`}
                >
                  <Icon size={16} aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>}
        <form role="search" aria-label="医学检索" className="mt-5 w-full" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
          <SearchComposer ref={input} label="检索关键词" placeholder={prompt} value={draft} maxLength={200}
            onChange={event => onDraftChange(event.target.value)} onClear={onClear} onSubmit={onSubmit}
            onCompositionStart={() => onCompositionChange(true)} onCompositionEnd={() => onCompositionChange(false)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); onSubmit(); }
            }} />
          <p className="mt-3 text-ui text-text-3 xl:sr-only">输入关键词，开始检索。</p>
        </form>
      </div>
      <div className="mt-9">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-section font-semibold text-text">{recommendation ? "近期医学主题" : "从一个主题开始"}</h2>
          {projectId && topics.status === "success" && topics.data.source.isExample && <Tag>示例主题</Tag>}
        </div>
        {data && (recommendation || refreshFailed) && <div role="status" className="mb-3.5">
          <Note tone={recommendation?.stale || refreshFailed ? "warn" : "default"} action={<Button variant="text" size="sm" loading={refreshing} onClick={retry}>
            {refreshFailed || recommendation?.stale ? "重试更新主题" : "刷新主题"}
          </Button>}>
            {category === "trials" ? "近 30 天已采集的试验更新（非注册库总量）" : "近 30 天的医学进展"}
            {refreshFailed ? " · 更新暂时失败，保留上次主题。" : recommendation?.stale ? " · 暂未获取更新，显示上次主题。" : ""}
            {categoryDataThrough && <> · 进展截至 <time dateTime={categoryDataThrough}>{formatDate(categoryDataThrough)}{category !== "trials" && <> {formatClock(categoryDataThrough)}</>}</time></>}
          </Note>
        </div>}
        {!projectId ? <div data-search-empty=""><EmptyState icon={TopicIcon} title="选择项目后查看主题" reason="也可以直接输入关键词，开始检索。" className="py-6" /></div>
          : topics.status === "loading" ? <div aria-busy="true" aria-label="正在读取检索主题">
            <PendingFeedback key={requestKey} stage="正在读取检索主题"><div className="grid gap-3.5 motion-safe:animate-pulse sm:grid-cols-3" aria-hidden="true">
              {[0, 1, 2].map(index => <div key={index} data-search-topic-card="" className="space-y-2.5 p-4">
                <div className="h-5 w-1/3 rounded bg-surface-2" /><div className="h-4 w-3/4 rounded bg-surface-2" />
              </div>)}
            </div></PendingFeedback>
          </div>
          : topics.status === "error" ? <div data-search-empty=""><EmptyState icon={TopicIcon} title="暂时无法读取主题" description={topics.message}
            action={<Button variant="secondary" size="sm" onClick={retry}>重试读取主题</Button>} className="py-6" /></div>
          : topics.data.topics.length === 0 ? <div data-search-empty=""><EmptyState icon={TopicIcon} title="暂无可选主题" reason="直接输入关键词，即可开始检索。" className="py-6" /></div>
          : <div className="grid gap-3.5 sm:grid-cols-3">
          {topics.data.topics.map(topic => <div key={topic.id} className="flex min-w-0 flex-col">
          <Button variant="secondary" aria-label={topic.query} data-search-topic-card=""
            className="h-auto w-full min-w-0 flex-1 flex-col items-stretch justify-start gap-2.5 whitespace-normal p-4 text-left"
            onClick={() => { onDraftChange(topic.query); input.current?.focus(); }}>
            <span className="flex items-center justify-between">
              <span data-search-topic-icon="" className="inline-flex h-7 w-7 items-center justify-center rounded-full"><TopicIcon size={16} aria-hidden="true" /></span>
              <ArrowUpLeft size={16} className="text-text-3" aria-hidden="true" />
            </span>
            <span className="block">
              <span className="block text-body font-semibold leading-snug text-text">{topic.query}</span>
              <span className="mt-1 block line-clamp-2 text-ui text-text-2">{topic.description}</span>
            </span>
          </Button>
          {recommendation && topic.basis && <Button variant="text" size="sm" className="mt-1 h-auto max-w-full self-start whitespace-normal px-2.5 py-1 text-left"
            aria-label={`${topic.query}，查看近期进展来源`} onClick={() => setSourceSelection({ key: requestKey, id: topic.id })}>
            查看 {formatNumber(topic.basis.sources.length)} 条原文
          </Button>}
          </div>)}
        </div>}
      </div>
      {selectedTopic?.basis && <Drawer title={`${selectedTopic.query}的近期进展`} onClose={() => setSourceSelection(null)}>
        <p className="max-w-measure text-ui text-text">近 30 天采集到 {formatNumber(selectedTopic.basis.eventCount)} 条相关进展，来自 {formatNumber(selectedTopic.basis.sourceCount)} 个来源。以下展示其中 {formatNumber(selectedTopic.basis.sources.length)} 条原文。</p>
        <List label={`${selectedTopic.query}的进展来源`} divided className="mt-4">
          {selectedTopic.basis.sources.map(source => <ListRow key={source.id} title={source.title} href={source.url}
            meta={<span className="text-ui">{source.source} · {{ published: "发表于 ", observed: "收录于 ", updated: "更新于 " }[source.dateBasis]}<time dateTime={source.dateBasis === "published" ? source.publishedAt ?? source.timelineAt : source.timelineAt}>{formatDate(source.dateBasis === "published" ? source.publishedAt ?? source.timelineAt : source.timelineAt)}</time></span>} />)}
        </List>
      </Drawer>}
    </section>
  );
}
