import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Maximize, Minimize, Network, Pause, Play, RotateCcw, Tags, X } from "lucide-react";
import { ListRow, List } from "@/components/ui/ListRow";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { StateScreen } from "@/components/ui/StateScreen";
import { ExploreFrame, ExploreHead, type ExploreSwitch } from "@/components/memory/overview/ExploreFrame";
import { WordCloud } from "@/components/charts/WordCloud";
import { webErrorMessage } from "@/lib/apiClient";
import { formatNumber } from "@/lib/format";
import { editTopic, type MapNode, type MapTopic, type TopicEdit } from "@/lib/memoryMapClient";
import { toast } from "@/lib/toast";
import { markKindWord } from "./mapModel";

const TOPIC_TONES = ["fact", "method", "decision", "preference", "about", "document", "correction", "entity"] as const;
const TOPIC_BG: Readonly<Record<(typeof TOPIC_TONES)[number], string>> = {
  fact: "bg-star-fact",
  method: "bg-star-method",
  decision: "bg-star-decision",
  preference: "bg-star-preference",
  about: "bg-star-about",
  document: "bg-star-document",
  correction: "bg-star-correction",
  entity: "bg-star-entity",
};

/** 「近 30 天 +3」 / 「持平」 / 「近 30 天 −2」: the trend as words and a sign, never colour alone. */
export function trendWords(trend: number): string {
  return trend > 0 ? `↑ 近 30 天 +${trend}` : trend < 0 ? `↓ 近 30 天 −${Math.abs(trend)}` : "→ 持平";
}

/**
 * Component: TopicsView; owner: H; rules: DS21, DS22, DESIGN.md memory overview.
 * Anatomy: shared observatory head, translucent glass ranked index rail, live cosmic topic orbital constellation,
 * and a floating glass topic-member inspector card linked by an optical leader line when a topic is chosen.
 * Variants: Editable stored topics and read-only groups from current records.
 * States: Grouping, empty, off, and selected; a failed rename keeps its draft.
 * Hit area: Whole topic and member rows, orbital clusters, independent menus, and labeled clear and relationship actions.
 * Keyboard: Escape clears the chosen topic; each orbital action is available from the ranking; rename starts in the focused input.
 * Long content: Names wrap and longer lists scroll within the view.
 * Theme: shares the Star Ring's seamless ground, translucent glass panels, and semantic `--star-*` accents.
 * Responsive: Glass ranking rail and cosmic nebula share the stage at wide widths and stack cleanly on compact screens.
 * Verification: TopicsView.test.tsx; browser appearance and canvas input are separate.
 */
export function TopicsView({ topics, selected, grouping, status, onChoose, onChanged, views, nodes, onOpenNode, onViewRelations, footer, fullscreen }: {
  topics: readonly MapTopic[];
  selected: string | null;
  /** A regrouping is on its way. */
  grouping: boolean;
  status: "ready" | "stale" | "empty" | "off";
  onChoose: (id: string | null) => void;
  /** After an edit: the document is read again. */
  onChanged: () => void;
  /** The views of 总览's picture, as the head row's tabs. */
  views?: ExploreSwitch;
  /** Memory marks in the current scope and date range. */
  nodes?: readonly MapNode[];
  onOpenNode?: (node: MapNode) => void;
  onViewRelations?: (topicId: string) => void;
  /** Optional dark-glass telemetry HUD anchored at the foot of the stage. */
  footer?: ReactNode;
  /** Shared fullscreen controller owned by ExplorePanel so view switches preserve fullscreen. */
  fullscreen?: { active: boolean; onToggle: () => void };
}) {
  const stage = useRef<HTMLElement>(null);
  const [localFull, setLocalFull] = useState(false);
  const full = fullscreen ? fullscreen.active : localFull;
  useEffect(() => {
    if (fullscreen) return undefined;
    const change = () => setLocalFull(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, [fullscreen]);
  const toggleFull = () => {
    if (fullscreen) { fullscreen.onToggle(); return; }
    if (document.fullscreenElement) void document.exitFullscreen(); else void stage.current?.requestFullscreen?.();
  };
  const openMemberNode = (node: MapNode) => {
    if (!onOpenNode) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    onOpenNode(node);
  };
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [hoveredTopic, setHoveredTopic] = useState<string | null>(null);
  const [moving, setMoving] = useState(true);
  const [busy, setBusy] = useState(false);
  const activeEdit = useRef(false);
  // 改名 was a menu item a moment ago, so the field it opens takes the focus (the drawer's 编辑 does the same).
  const renameField = useRef<HTMLInputElement>(null);
  const renamingId = renaming?.id;
  useEffect(() => { if (renamingId) renameField.current?.focus(); }, [renamingId]);

  useEffect(() => {
    if (!selected || renamingId) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      onChoose(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, renamingId, onChoose]);

  const ranked = useMemo(() => [...topics].sort((left, right) => right.weight - left.weight || left.id.localeCompare(right.id)), [topics]);
  const widest = Math.max(1, ...ranked.map((topic) => topic.weight));
  const chosen = ranked.find((topic) => topic.id === selected);
  const members = useMemo(() => {
    if (!chosen || !nodes) return [];
    const memberIds = new Set(chosen.members);
    return nodes.filter((node) => node.type === "memory" && node.state !== "replaced" && (
      memberIds.has(node.id) || node.topics?.includes(chosen.id)
    )).sort((left, right) => (right.at ?? "").localeCompare(left.at ?? "") || left.id.localeCompare(right.id));
  }, [chosen, nodes]);
  const selectTopic = (id: string) => onChoose(selected === id ? null : id);

  const edit = async (id: string, change: TopicEdit, done: string) => {
    if (activeEdit.current) return;
    activeEdit.current = true;
    setBusy(true);
    try {
      await editTopic(id, change);
      toast.success(done);
      if ("dismiss" in change && selected === id) onChoose(null);
      if ("mergeInto" in change && selected === id) onChoose(change.mergeInto);
      if ("label" in change) setRenaming(null);
      onChanged();
    } catch (error) {
      toast.error(webErrorMessage(error, { fallback: "没有改成，请重试。" }));
    } finally {
      activeEdit.current = false;
      setBusy(false);
    }
  };

  if (ranked.length === 0) {
    const waiting = grouping || status === "stale";
    return (
      <ExploreFrame
        label="记忆的主题"
        views={views}
        footer={footer}
        fullscreen={full}
        controls={<IconButton size="sm" icon={full ? Minimize : Maximize} label={full ? "退出全屏" : "全屏"} onClick={toggleFull} />}
      >
        <StateScreen icon={Tags} title={waiting ? "正在整理主题" : status === "off" ? "主题未开通" : "还没有主题"} role={waiting ? "status" : undefined} className="min-h-48" />
      </ExploreFrame>
    );
  }

  const menuFor = (topic: MapTopic): MenuEntry[] => [
    { label: "改名", disabled: busy, onSelect: () => setRenaming({ id: topic.id, text: topic.label }) },
    ...(ranked.length > 1 ? ["separator" as const, { heading: "合并到" }, ...ranked.filter((other) => other.id !== topic.id).slice(0, 12).map((other) => ({
      label: other.label, disabled: busy, onSelect: () => void edit(topic.id, { mergeInto: other.id }, `已合并到“${other.label}”`),
    }))] : []),
    "separator",
    { label: "不是这个", destructive: true, disabled: busy, onSelect: () => void edit(topic.id, { dismiss: true }, "已去掉这个主题") },
  ];

  const hasMemberOverlay = Boolean(chosen && nodes);
  const controls = (
    <>
      {selected && <IconButton size="sm" icon={RotateCcw} label="返回全景" onClick={() => onChoose(null)} />}
      <IconButton size="sm" icon={moving ? Pause : Play} label={moving ? "暂停流动" : "继续流动"} aria-pressed={!moving} active={!moving} onClick={() => setMoving((value) => !value)} />
      <IconButton size="sm" icon={full ? Minimize : Maximize} label={full ? "退出全屏" : "全屏"} onClick={toggleFull} />
    </>
  );

  return (
    <section
      ref={stage}
      data-memory-stage=""
      data-theme="dark"
      data-fullscreen={full ? "true" : undefined}
      aria-label="记忆的主题"
      className={`flex min-w-0 flex-1 flex-col text-text ${full ? "px-4" : ""}`}
      style={full ? { height: fullscreen ? "100%" : "100vh" } : undefined}
    >
      <ExploreHead views={views} controls={controls} />
      <div className={full ? "grid min-h-0 min-w-0 flex-1 gap-4 px-4 pb-4 pt-3 md:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]" : "grid min-h-0 min-w-0 flex-1 gap-4 px-4 pb-4 pt-3 md:h-[clamp(460px,calc(100svh-21.5rem),38rem)] md:grid-cols-[minmax(13.5rem,17.5rem)_minmax(0,1fr)] xl:min-h-[30rem]"}>
        {/* Left translucent glass telemetry index synced bidirectionally with the cosmic topic constellation */}
        <div
          data-memory-subpanel=""
          className="flex min-h-0 min-w-0 flex-col rounded-card border border-faint bg-star-panel p-3 shadow-e1 backdrop-blur-md"
          onMouseOver={(event) => {
            const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-topic-id]");
            const id = target?.dataset.topicId ?? null;
            if (id) setHoveredTopic(id);
          }}
          onFocus={(event) => {
            const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-topic-id]");
            const id = target?.dataset.topicId ?? null;
            if (id) setHoveredTopic(id);
          }}
          onMouseLeave={() => setHoveredTopic(null)}
          onBlur={() => setHoveredTopic(null)}
        >
          <div className="mb-2 flex min-h-control shrink-0 items-center justify-between gap-2 px-1">
            <h2 className="text-caption text-text-3">主题排行</h2>
            <span className="shrink-0 text-caption tabular-nums text-text-3" role={grouping ? "status" : undefined}>
              {grouping ? "正在更新" : `${formatNumber(ranked.length)} 个主题`}
            </span>
          </div>
          <List label="主题排行" ordered className="min-h-0 flex-1 gap-1 overflow-y-auto overscroll-contain p-0.5">
            {ranked.map((topic, index) => {
              const tone = TOPIC_TONES[index % TOPIC_TONES.length];
              const isSelected = selected === topic.id;
              return renaming?.id === topic.id ? (
                <li key={topic.id} className="rounded bg-surface-2 px-2 py-2">
                  <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
                    event.preventDefault();
                    const label = renaming.text.trim();
                    if (label) void edit(topic.id, { label }, "已改名");
                  }}>
                    <Input ref={renameField} aria-label="主题的新名字" maxLength={20} value={renaming.text} readOnly={busy}
                      onChange={(event) => setRenaming({ id: topic.id, text: event.target.value })}
                      onKeyDown={(event) => { if (event.key === "Escape" && !busy) setRenaming(null); }} />
                    <Button type="submit" size="sm" loading={busy} disabled={!renaming.text.trim()}>保存</Button>
                    <Button size="sm" variant="text" data-text-action="cancel" disabled={busy} onClick={() => setRenaming(null)}>取消</Button>
                  </form>
                </li>
              ) : (
                <ListRow
                  key={topic.id}
                  titleProps={{ "data-topic-id": topic.id }}
                  title={
                    <span className="inline-flex items-center gap-2 break-words">
                      <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${TOPIC_BG[tone]}`} />
                      <span>{topic.label}</span>
                    </span>
                  }
                  selected={isSelected}
                  onOpen={() => selectTopic(topic.id)}
                  chevron={false}
                  className="px-2.5"
                  meta={
                    <div className="space-y-1.5 pl-4">
                      <p className="flex flex-wrap items-baseline gap-x-1 tabular-nums">
                        <span className="text-text-2">{formatNumber(topic.weight)} 条记忆</span>
                        <span> · {trendWords(topic.trend)}</span>
                      </p>
                      <span aria-hidden="true" className="block h-1 w-full max-w-44 overflow-hidden rounded-full bg-surface-3">
                        <span
                          className={`block h-full rounded-full transition-all duration-fast ${TOPIC_BG[tone]}`}
                          style={{ width: `${(topic.weight / widest) * 100}%`, opacity: isSelected || hoveredTopic === topic.id ? 1 : 0.62 }}
                        />
                      </span>
                    </div>
                  }
                  // Derived topics follow the record kinds and projects and have no change endpoint.
                  menu={topic.derived ? undefined : <Menu label={`“${topic.label}”的操作`} items={menuFor(topic)} />}
                />
              );
            })}
          </List>
        </div>

        {/* Right full-bleed cosmic topic orbital nebula + floating glass member inspector when a topic is focused */}
        <div className="relative isolate min-h-80 min-w-0 overflow-hidden md:h-full">
          <WordCloud
            topics={ranked}
            selected={selected}
            hoveredId={hoveredTopic}
            onHover={setHoveredTopic}
            onChoose={selectTopic}
            onDismiss={() => onChoose(null)}
            moving={moving}
            hasOverlay={hasMemberOverlay}
            label={`主题云，共 ${ranked.length} 个主题，排行在旁边。`}
          />

          {chosen && nodes && (
            <div className="pointer-events-none absolute inset-y-4 right-4 z-sticky flex w-[min(21.5rem,52%)] items-center justify-end">
              <div className="pointer-events-auto flex max-h-full w-full flex-col rounded-card border border-faint bg-star-panel p-4 shadow-e3 backdrop-blur-md">
                <div className="mb-3 flex shrink-0 flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="break-words text-ui font-semibold text-text">{chosen.label}</h2>
                    <p className="mt-0.5 text-caption tabular-nums text-text-3">
                      {members.length !== chosen.weight ? `当前范围 ${formatNumber(members.length)} 条 · ` : ""}{formatNumber(chosen.weight)} 条记忆
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {onViewRelations && members.length > 0 && (
                      <Button size="sm" variant="secondary" onClick={() => onViewRelations(chosen.id)}>
                        <Network size={16} aria-hidden="true" />查看关系
                      </Button>
                    )}
                    <Button size="sm" variant="text" data-text-action="view" onClick={() => onChoose(null)}>
                      <X size={16} aria-hidden="true" />清除主题
                    </Button>
                  </div>
                </div>
                {members.length > 0 ? (
                  <List label={`“${chosen.label}”的记忆`} divided className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    {members.map((node) => {
                      const title = /^[a-z0-9]+(?:_[a-z0-9]+)+$/iu.test(node.label) ? node.description || "记忆内容" : node.label;
                      return (
                        <ListRow
                          key={node.id}
                          title={<span className="line-clamp-2 break-words">{title}</span>}
                          onOpen={onOpenNode && node.open ? () => openMemberNode(node) : undefined}
                          meta={
                            <>
                              <span className="text-text-2">{markKindWord(node)}</span>
                              {node.description && node.description !== title && (
                                <span className="mt-0.5 block line-clamp-2 break-words">{node.description}</span>
                              )}
                            </>
                          }
                        />
                      );
                    })}
                  </List>
                ) : <StateScreen icon={Tags} title="当前范围没有这个主题的记忆" className="min-h-40" />}
              </div>
            </div>
          )}
        </div>
      </div>
      {!full && footer && <div data-memory-stage-hud="" className="shrink-0">{footer}</div>}
    </section>
  );
}
