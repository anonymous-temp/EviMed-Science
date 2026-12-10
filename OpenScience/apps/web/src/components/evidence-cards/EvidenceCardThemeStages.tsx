import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Compass,
  FileSearch,
  FlipHorizontal2,
  Layers,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { splitAiQaScore } from "./aiQaScore";

export interface StudioCardItem {
  id: string;
  kind: "card" | "platform" | "task" | "topic";
  badge: string;
  /** Real backend AI QA score (null when unrated or not applicable — never fabricated). */
  score: number | null;
  title: string;
  platform: string;
  summary: string;
  highlights: readonly string[];
  citation: string;
  accent: string;
  foil: string;
  payload?: unknown;
}

export interface StudioCluePreview {
  id: string;
  tag: string;
  title: string;
  text: string;
  time: string;
}

export interface GlassLayerCenterpieceProps {
  mode: "landing" | "task";
  active: boolean;
  progress: number;
  flipped: boolean;
  tilt: { rx: number; ry: number; gx: number; gy: number; hovering: boolean };
  card: StudioCardItem;
  clues: readonly StudioCluePreview[];
  eventsCount: number;
  cardsCount: number;
  onCardMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onCardLeave: () => void;
  onToggleFlip: () => void;
  onOpenClues?: () => void;
  onOpenCard?: () => void;
}

const PLATFORM_CHIPS = [
  "EviMed",
  "微信公众号",
  "小红书",
  "知乎",
  "百家号",
  "今日头条",
  "知识星球",
] as const;

const PIPELINE_STAGES = [
  { id: "retrieve", step: "01", label: "文献检索", startAt: 0, endAt: 25 },
  { id: "clues", step: "02", label: "线索解析", startAt: 25, endAt: 50 },
  { id: "compose", step: "03", label: "多平台成卡", startAt: 50, endAt: 78 },
  { id: "qa", step: "04", label: "AI 质检评分", startAt: 78, endAt: 100 },
] as const;

/**
 * Upright Holographic Card Synthesizer (replaces the tilted isometric glass-layer pile).
 * Follows the TRUE backend pipeline order without awkward overlapping slabs:
 *   01 文献检索 (0–25%) -> 02 线索解析 (25–50%) -> 03 多平台成卡 (50–78%) -> 04 AI 质检评分 (78–100%).
 * Never fabricates or inflates scores: shows exact backend score or "AI 评分中 / 待评分".
 */
export function GlassLayerCenterpiece({
  mode,
  active,
  progress,
  flipped,
  tilt,
  card,
  clues,
  eventsCount,
  cardsCount,
  onCardMove,
  onCardLeave,
  onToggleFlip,
  onOpenClues,
  onOpenCard,
}: GlassLayerCenterpieceProps) {
  const clamped = Math.max(0, Math.min(100, progress));
  const finished = clamped >= 98 || (mode === "task" && !active && cardsCount > 0);
  const stageIdx = finished
    ? 3
    : clamped < 25
      ? 0
      : clamped < 50
        ? 1
        : clamped < 78
          ? 2
          : 3;

  const activeStage = PIPELINE_STAGES[stageIdx];
  const cardMaterialized = stageIdx >= 2;
  const qaInspecting = stageIdx === 3;
  const qaStagePct = stageIdx < 3
    ? 0
    : finished
      ? 100
      : Math.round(((clamped - 78) / 22) * 100);
  const composeStagePct = stageIdx < 2
    ? 0
    : stageIdx > 2
      ? 100
      : Math.round(((clamped - 50) / 28) * 100);
  const litPlatforms = cardMaterialized
    ? Math.max(1, Math.min(PLATFORM_CHIPS.length, Math.ceil((composeStagePct / 100) * PLATFORM_CHIPS.length)))
    : 0;

  const canOpen = (card.kind === "card" || card.kind === "task") && Boolean(onOpenCard);
  const liveClues = clues.slice(0, 2);
  const qaSteps = splitAiQaScore(card.score);

  if (flipped) {
    return (
      <div className="flex w-full flex-col items-center gap-5">
        <div className="flex min-h-[304px] w-full items-center justify-center sm:min-h-[328px]">
          <div className="evidence-vault-back-card relative w-full max-w-[540px] overflow-hidden">
            <div className="evidence-vault-holo-rim" aria-hidden="true" />
            <div className="relative flex h-full flex-col justify-between p-7">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-ui font-semibold tracking-wider text-text-3">
                  PROVENANCE // 循证溯源背书
                </span>
                <span className="evidence-vault-score-badge rounded-full px-3 py-0.5 font-mono text-ui font-semibold">
                  先成卡 · 后质检
                </span>
              </div>

              <div className="grid grid-cols-3 gap-3">
                {[
                  { k: "AI 实测评分", v: card.score !== null ? `${card.score} 分` : "待评分" },
                  { k: "传播适配", v: "7 平台" },
                  { k: "线索轨迹", v: `${eventsCount} 条` },
                ].map((metric) => (
                  <div key={metric.k} className="evidence-vault-stat-cell rounded-input px-3 py-3 text-center">
                    <div className="font-mono text-title font-semibold text-white">{metric.v}</div>
                    <div className="mt-0.5 text-caption text-text-3">{metric.k}</div>
                  </div>
                ))}
              </div>

              <p className="text-ui leading-relaxed text-text-2">
                先完成文献检索、线索解析与 7 平台结构化主卡合成，再由 AI 质检光束扫描成卡并写入后端真实评分，绝不模拟或虚报分数。
              </p>

              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    if (mode === "task" && onOpenClues) onOpenClues();
                    else onToggleFlip();
                  }}
                  className="inline-flex items-center gap-1.5 text-ui font-semibold text-text-2 transition-colors hover:text-white"
                >
                  <Compass size={16} aria-hidden="true" />
                  <span>{mode === "task" ? "查看线索抽屉" : "返回正面"}</span>
                </button>
                <button
                  type="button"
                  onClick={onToggleFlip}
                  className="inline-flex items-center gap-1.5 text-ui font-semibold text-accent transition-opacity hover:opacity-85"
                >
                  <FlipHorizontal2 size={16} aria-hidden="true" />
                  <span>翻转正面</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col items-center gap-5">
      {/* Upright Holographic Card Synthesis Chamber */}
      <div className="relative flex w-full items-center justify-center py-1">
        <div className="evidence-vault-core-aura" aria-hidden="true" />

        <div
          data-forge-stage={activeStage.id}
          data-materialized={cardMaterialized ? "true" : undefined}
          onPointerMove={onCardMove}
          onPointerLeave={onCardLeave}
          onClick={canOpen ? onOpenCard : undefined}
          role={canOpen ? "button" : undefined}
          tabIndex={canOpen ? 0 : undefined}
          onKeyDown={
            canOpen
              ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpenCard?.();
                  }
                }
              : undefined
          }
          style={{
            "--card-accent": card.accent,
            "--card-foil": card.foil,
            "--gx": `${tilt.gx}%`,
            "--gy": `${tilt.gy}%`,
          } as CSSProperties}
          className="evidence-vault-forge-card relative w-full max-w-[540px] overflow-hidden rounded-panel p-6 sm:p-7"
        >
          <div className="evidence-vault-holo-rim" aria-hidden="true" />
          <div className="evidence-vault-card-glow" aria-hidden="true" />
          <div className="evidence-vault-foil" aria-hidden="true" />

          {/* Active optical sweep beam: cyan during drafting, emerald-cyan laser during post-card AI QA */}
          {mode === "task" && active && (
            <div
              data-qa={qaInspecting ? "true" : undefined}
              className="evidence-vault-forge-beam"
              aria-hidden="true"
            />
          )}

          <div className="relative flex min-h-[252px] flex-col justify-between gap-4">
            {/* Top Telemetry Header */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-caption">
                {qaInspecting ? (
                  <ShieldCheck size={16} className="text-accent" aria-hidden="true" />
                ) : cardMaterialized ? (
                  <Layers size={16} className="text-accent" aria-hidden="true" />
                ) : (
                  <FileSearch size={16} className="text-accent" aria-hidden="true" />
                )}
                <span className="font-mono font-semibold text-accent">
                  STAGE {activeStage.step} · {activeStage.label}
                </span>
              </div>

              <span className="evidence-vault-score-badge inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-ui font-semibold tabular-nums">
                {qaInspecting ? (
                  card.score !== null ? (
                    <>
                      <ShieldCheck size={16} aria-hidden="true" />
                      <span>AI 实测 {card.score} 分</span>
                    </>
                  ) : (
                    <>
                      <span className="evidence-vault-qa-pulse" aria-hidden="true" />
                      <span>{mode === "task" && active ? "AI 评分中" : "待评分"}</span>
                    </>
                  )
                ) : (
                  <>
                    <Sparkles size={16} aria-hidden="true" />
                    <span>{mode === "task" && active ? `成卡前序 ${clamped}%` : "EviMed 证据卡片"}</span>
                  </>
                )}
              </span>
            </div>

            {/* Center Body: Transitions cleanly from Source/Clue Synthesis -> Solid Card -> Post-Card AI QA */}
            {!cardMaterialized ? (
              <div className="space-y-3">
                <div className="space-y-1">
                  <p className="font-mono text-caption text-text-3">
                    {stageIdx === 0 ? "RETRIEVAL // 正在锁定权威指南与核心随机对照试验" : "EXTRACTION // 正在将检索线索编排为结构化卡片字段"}
                  </p>
                  <h3 className="line-clamp-2 text-title font-semibold leading-snug text-white">
                    {card.title}
                  </h3>
                </div>

                <div className="space-y-2">
                  {liveClues.map((clue) => (
                    <div
                      key={clue.id}
                      className="evidence-vault-qa-row flex items-start gap-2.5 text-caption"
                    >
                      <span className="evidence-vault-qa-pulse mt-1.5 shrink-0" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <span className="font-mono font-semibold text-accent">{clue.tag}</span>
                        <span className="mx-1.5 text-text-3">·</span>
                        <span className="line-clamp-1 text-text-2">{clue.text}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <h3 className="line-clamp-2 text-title font-semibold leading-snug text-white">
                    {card.title}
                  </h3>
                  <p className="line-clamp-2 text-ui leading-relaxed text-text-2">
                    {card.summary}
                  </p>
                </div>

                {/* 7-Platform Synthesis Strip (illuminates during Stage 03 before AI QA) */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {PLATFORM_CHIPS.map((platform, idx) => {
                    const ready = idx < litPlatforms;
                    return (
                      <span
                        key={platform}
                        data-ready={ready ? "true" : undefined}
                        className="evidence-vault-forge-chip rounded-full px-2.5 py-0.5 font-mono text-caption"
                      >
                        {platform}
                      </span>
                    );
                  })}
                </div>

                {/* Post-Card AI QA 3-Step Verification Strip (ONLY appears in Stage 04 AFTER card is composed!) */}
                {qaInspecting && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-input bg-black/25 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center gap-3 text-caption">
                      {(["溯源核验", "安全审查", "规范校验"] as const).map((label, idx) => {
                        const checked = qaSteps !== null || qaStagePct >= (idx + 1) * 30;
                        const stepScore = qaSteps ? qaSteps[idx].score : null;
                        return (
                          <span key={label} className="inline-flex items-center gap-1 font-mono">
                            {checked ? (
                              <CheckCircle2 size={16} className="text-accent" aria-hidden="true" />
                            ) : (
                              <span className="evidence-vault-qa-pulse" aria-hidden="true" />
                            )}
                            <span className={checked ? "font-semibold text-white" : "text-text-3"}>{label}</span>
                            {stepScore !== null && (
                              <span className="font-semibold text-accent tabular-nums">+{stepScore}</span>
                            )}
                          </span>
                        );
                      })}
                    </div>

                    <span className="font-mono text-ui font-semibold text-accent tabular-nums">
                      {card.score !== null ? `总分 ${card.score} 分` : (mode === "task" && active ? "等待真实评分" : "待评分")}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-between gap-3 border-t border-white/10 pt-3 text-caption">
              <span className="truncate font-mono text-text-3">{card.citation}</span>
              {canOpen ? (
                <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-accent">
                  <span>{card.kind === "task" ? "进入查看卡片" : "预览 7 平台"}</span>
                  <ArrowRight size={16} aria-hidden="true" />
                </span>
              ) : (
                <span className="shrink-0 font-mono text-text-3">
                  {cardMaterialized ? "成卡已就绪" : `STEP ${activeStage.step}/04`}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Horizontal 4-Stage Pipeline Conduit + Flip to Provenance */}
      <div className="relative flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-caption">
        <div className="flex flex-wrap items-center justify-center gap-3">
          {PIPELINE_STAGES.map((stage, idx) => {
            const done = finished || idx < stageIdx;
            const working = !finished && idx === stageIdx;
            return (
              <span
                key={stage.id}
                data-state={done ? "done" : working ? "active" : "idle"}
                className="evidence-vault-step inline-flex items-center gap-1.5"
              >
                <span className="evidence-vault-step-dot" aria-hidden="true" />
                <span className={working ? "font-semibold text-white" : done ? "text-text-2" : "text-text-3"}>
                  {stage.step} {stage.label}
                </span>
              </span>
            );
          })}
        </div>

        <span className="hidden h-3 w-px bg-white/15 sm:inline-block" aria-hidden="true" />

        <button
          type="button"
          onClick={onToggleFlip}
          className="inline-flex items-center gap-1 text-text-2 transition-colors hover:text-white"
        >
          <FlipHorizontal2 size={16} aria-hidden="true" />
          <span>翻转看溯源背面</span>
        </button>
      </div>
    </div>
  );
}
