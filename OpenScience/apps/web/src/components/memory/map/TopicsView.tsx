import { useEffect, useMemo, useRef, useState } from "react";
import { ListRow, List } from "@/components/ui/ListRow";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { ExploreFrame, type ExploreSwitch } from "@/components/memory/overview/ExploreFrame";
import { WordCloud } from "@/components/charts/WordCloud";
import { webErrorMessage } from "@/lib/apiClient";
import { editTopic, type MapTopic, type TopicEdit } from "@/lib/memoryMapClient";
import { toast } from "@/lib/toast";

/** A single real topic is still a useful visual entry; no synthetic topics are added to fill space. */
export const MIN_TOPICS = 1;

/** 「近 30 天 +3」 / 「持平」 / 「近 30 天 −2」: the trend as words and a sign, never colour alone. */
export function trendWords(trend: number): string {
  return trend > 0 ? `↑ 近 30 天 +${trend}` : trend < 0 ? `↓ 近 30 天 −${Math.abs(trend)}` : "→ 持平";
}

/**
 * 「主题」: what the memories are about, as a cloud beside the ranking it is a picture of (spec §2, V2). Every word is a topic, its
 * size the number of memories in it — the number the ranking prints — so the cloud is never a guess; choosing a word or a row
 * narrows the whole map to that topic, and choosing it again lets go. The researcher's word is the stronger one: a topic can be
 * renamed in place, merged into another, or dismissed with 「不是这个」, and a regrouping keeps all three.
 */
export function TopicsView({ topics, selected, grouping, status, onChoose, onChanged, views }: {
  topics: readonly MapTopic[];
  selected: string | null;
  /** A regrouping is on its way. */
  grouping: boolean;
  status: "ready" | "stale" | "empty" | "off";
  onChoose: (id: string | null) => void;
  /** After an edit: the document is read again. */
  onChanged: () => void;
  /** At the heading's end: the switch between the graph and the topics. */
  /** The views of 总览's picture, as the head row's tabs. */
  views?: ExploreSwitch;
}) {
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // 改名 was a menu item a moment ago, so the field it opens takes the focus (the drawer's 编辑 does the same).
  const renameField = useRef<HTMLInputElement>(null);
  const renamingId = renaming?.id;
  useEffect(() => { if (renamingId) renameField.current?.focus(); }, [renamingId]);
  const ranked = useMemo(() => [...topics].sort((left, right) => right.weight - left.weight || left.id.localeCompare(right.id)), [topics]);
  const widest = Math.max(1, ...ranked.map((topic) => topic.weight));

  const edit = async (id: string, change: TopicEdit, done: string) => {
    setBusy(true);
    try {
      await editTopic(id, change);
      toast.success(done);
      if ("dismiss" in change && selected === id) onChoose(null);
      onChanged();
    } catch (error) {
      toast.error(webErrorMessage(error, { fallback: "没有改成，请重试。" }));
    } finally {
      setBusy(false);
      setRenaming(null);
    }
  };

  if (ranked.length === 0) {
    return (
      <ExploreFrame label="记忆的主题" views={views}>
        <p data-chart-empty="" className="py-6 text-ui text-text-3">{grouping || status === "stale" ? "正在整理主题" : status === "off" ? "主题未开通" : "还没有主题"}</p>
      </ExploreFrame>
    );
  }

  const menuFor = (topic: MapTopic): MenuEntry[] => [
    { label: "改名", onSelect: () => setRenaming({ id: topic.id, text: topic.label }) },
    ...(ranked.length > 1 ? ["separator" as const, { heading: "合并到" }, ...ranked.filter((other) => other.id !== topic.id).slice(0, 12).map((other) => ({
      label: other.label, onSelect: () => void edit(topic.id, { mergeInto: other.id }, `已合并到“${other.label}”`),
    }))] : []),
    "separator",
    { label: "不是这个", destructive: true, onSelect: () => void edit(topic.id, { dismiss: true }, "已去掉这个主题") },
  ];

  return (
    <ExploreFrame label="记忆的主题" views={views}>
      <div className={ranked.length >= MIN_TOPICS ? "grid items-start gap-6 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : undefined}>
        {ranked.length >= MIN_TOPICS && <WordCloud topics={ranked} selected={selected} onChoose={(id) => onChoose(id === selected ? null : id)} label={`主题云，共 ${ranked.length} 个主题，排行在旁边。`} />}
        <List label="主题排行">
          {ranked.map((topic) => (
            renaming?.id === topic.id ? (
              <li key={topic.id} className="px-2 py-2">
                <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (renaming.text.trim()) void edit(topic.id, { label: renaming.text.trim() }, "已改名"); }}>
                  <Input ref={renameField} aria-label="主题的新名字" maxLength={20} value={renaming.text} onChange={(event) => setRenaming({ id: topic.id, text: event.target.value })} />
                  <Button type="submit" size="sm" loading={busy} disabled={!renaming.text.trim()}>保存</Button>
                  <Button size="sm" variant="text" data-text-action="cancel" onClick={() => setRenaming(null)}>取消</Button>
                </form>
              </li>
            ) : (
              <ListRow
                key={topic.id}
                title={topic.label}
                selected={selected === topic.id}
                onOpen={() => onChoose(selected === topic.id ? null : topic.id)}
                meta={
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" className="h-1.5 rounded-full bg-accent" style={{ width: `${Math.max(6, Math.round((topic.weight / widest) * 96))}px` }} />
                    <span>{`${topic.weight} 条记忆 · ${trendWords(topic.trend)}`}</span>
                  </span>
                }
                // A topic the page made from the kinds and projects (fewer memories than the model groups) is not the researcher's to rename or merge.
                menu={topic.derived ? undefined : <Menu label={`“${topic.label}”的操作`} items={menuFor(topic)} />}
              />
            )
          ))}
        </List>
      </div>
    </ExploreFrame>
  );
}
