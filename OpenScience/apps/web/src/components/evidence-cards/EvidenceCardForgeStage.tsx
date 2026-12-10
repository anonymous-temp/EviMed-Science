import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  LayoutGrid,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Wand2,
} from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import type {
  EvidenceCardEvent,
  EvidenceCardSummary,
  EvidenceCardTaskItem,
} from "@/lib/evimedEvidenceCardsClient";
import {
  GlassLayerCenterpiece,
  type StudioCardItem,
  type StudioCluePreview,
} from "./EvidenceCardThemeStages";
import { splitAiQaScore } from "./aiQaScore";

export type CardForgeView = "deck" | "grid";

export interface EvidenceCardForgeStageProps {
  mode: "landing" | "task";
  topic?: string;
  metaText?: string;
  immersive?: boolean;
  pulseSignal?: number;
  active?: boolean;
  cardsLoading?: boolean;
  progressPercent?: number | null;
  statusHint?: string;
  events?: readonly EvidenceCardEvent[];
  cards?: readonly EvidenceCardSummary[];
  freshCardIds?: readonly string[];
  insertingCardId?: string;
  tasks?: readonly EvidenceCardTaskItem[];
  exampleTopics?: readonly string[];
  stoppingTaskId?: string;
  pendingStopIds?: readonly string[];
  backSlot?: ReactNode;
  headerActionsSlot?: ReactNode;
  composerSlot?: ReactNode;
  launchingTopic?: string;
  arrivalFlash?: boolean;
  onSelectTopic?: (topic: string) => void;
  onOpenTask?: (task: EvidenceCardTaskItem) => void;
  onRequestStopTask?: (task: EvidenceCardTaskItem) => void;
  onRefreshTasks?: () => void;
  onSelectCard?: (card: EvidenceCardSummary, originRect?: DOMRect | null) => void;
  onOpenClues?: () => void;
  className?: string;
}

const HOLO_ACCENTS = [
  { accent: "var(--evidence-studio-azure)", foil: "var(--evidence-studio-foil-1)" },
  { accent: "var(--evidence-studio-indigo)", foil: "var(--evidence-studio-foil-2)" },
  { accent: "var(--evidence-studio-green)", foil: "var(--evidence-studio-foil-3)" },
  { accent: "var(--evidence-studio-blue)", foil: "var(--evidence-studio-foil-4)" },
] as const;

const SHOWCASE_DECK: readonly StudioCardItem[] = [
  {
    id: "plat-evimed",
    kind: "platform",
    badge: "01",
    score: null,
    title: "高血压联合降压方案核心循证要点",
    platform: "EviMed 循证",
    summary: "起始单片复方制剂可显著提升达标率并降低主要心血管终点事件风险。",
    highlights: ["2024 ESC/ESH I 类推荐", "收缩压达标率提升 24%", "高危患者优先 RASi + CCB"],
    citation: "ESC Guidelines 2024 · NEJM · Lancet",
    accent: HOLO_ACCENTS[0].accent,
    foil: HOLO_ACCENTS[0].foil,
  },
  {
    id: "plat-wechat",
    kind: "platform",
    badge: "02",
    score: null,
    title: "临床速览：指南更新后的阶梯用药路径",
    platform: "微信公众号",
    summary: "围绕门诊高频误区拆解剂量滴定、肾功能监测节点与特殊人群获益边界。",
    highlights: ["结构化导读卡片 + 封面图", "关键数据可视化拆解", "附一线临床随访清单"],
    citation: "循证综述 · 临床药学共识",
    accent: HOLO_ACCENTS[2].accent,
    foil: HOLO_ACCENTS[2].foil,
  },
  {
    id: "plat-xhs",
    kind: "platform",
    badge: "03",
    score: null,
    title: "3 张图看懂降压药什么时候该联合吃",
    platform: "小红书",
    summary: "高可读信息卡片配多图轮播与高频科普标签，兼顾严谨循证与易传播表达。",
    highlights: ["封面主图 + 5 页知识滑卡", "#高血压管理 #临床循证", "避坑提醒与复查时间表"],
    citation: "患者教育循证摘要",
    accent: HOLO_ACCENTS[1].accent,
    foil: HOLO_ACCENTS[1].foil,
  },
  {
    id: "plat-zhihu",
    kind: "platform",
    badge: "04",
    score: null,
    title: "为什么指南更推荐早期低剂量联合而非单药加量？",
    platform: "知乎",
    summary: "从血流动力学机制、大型 RCT 亚组证据与不良反应曲线给出完整逻辑闭环。",
    highlights: ["机制 + RCT 双重论证", "附 NNT 与 HR 置信区间", "完整参考文献溯源"],
    citation: "JAMA Cardiology · SPRINT Trial",
    accent: HOLO_ACCENTS[3].accent,
    foil: HOLO_ACCENTS[3].foil,
  },
];

const AMBIENT_CLUES: readonly StudioCluePreview[] = [
  {
    id: "sample-1",
    tag: "指南检索",
    title: "ESC 2024 临床实践指南",
    text: "检索核心推荐意见与循证等级（Class I / Level A），建立主要临床问题锚点。",
    time: "00:24",
  },
  {
    id: "sample-2",
    tag: "核心 RCT",
    title: "多中心随机对照研究汇总",
    text: "提取主要终点效应量（HR / 95% CI）、样本量与亚组获益特征。",
    time: "01:12",
  },
  {
    id: "sample-3",
    tag: "成卡合成",
    title: "多平台结构化卡片编制",
    text: "先完成 7 平台图文成卡，随后由 AI 质检写入真实评分。",
    time: "02:35",
  },
];

const AMBIENT_TELEMETRY = [
  "正在检索国际指南、系统评价与关键随机对照试验",
  "正在执行证据线索解析，提取研究人群与核心终点",
  "正在合成 7 平台结构化证据卡片",
  "成卡完成后将由 AI 质检分三步给出真实评分",
] as const;

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function CardOpticalWave({ color }: { color: string }) {
  return (
    <svg
      viewBox="0 0 220 28"
      fill="none"
      aria-hidden="true"
      className="h-5 w-28 shrink-0 opacity-65"
    >
      <path
        d="M2 16 C22 16, 28 6, 44 6 C60 6, 66 22, 84 22 C102 22, 112 8, 130 8 C148 8, 158 20, 178 14 C194 9, 204 12, 218 12"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="44" cy="6" r="2.2" fill={color} />
      <circle cx="130" cy="8" r="2.2" fill={color} />
      <circle cx="218" cy="12" r="2" fill="var(--evidence-studio-white)" />
    </svg>
  );
}

/**
 * Ambient Compute Pulse Rings behind the center stage (never blocks interaction or text readability).
 */
function ComputeBackdrop({ active }: { active: boolean }) {
  return (
    <div
      data-compute-active={active ? "true" : undefined}
      className="evidence-vault-compute-bg pointer-events-none absolute inset-0 overflow-hidden"
      aria-hidden="true"
    >
      <div className="evidence-vault-compute-ring evidence-vault-compute-ring-a" />
      <div className="evidence-vault-compute-ring evidence-vault-compute-ring-b" />
    </div>
  );
}

/**
 * Interactive Newest-First Sci-Fi Compute Console Dock (Task Mode):
 * - Always places the LATEST backend clue/system log at #1 (top) with smooth entry animation.
 * - 100% interactive & mouse-scrollable through ALL historical logs (never truncated or buried behind cards).
 * - Preserves user's scroll position when reading earlier logs, with a 1-click "回到最新" pill.
 * - Supports 3 heights: compact (default), expanded, or collapsed to a single status bar.
 */
function InteractiveComputeConsole({
  active,
  topic,
  events,
  cardsCount,
  displayPercent,
  onOpenClues,
}: {
  active: boolean;
  topic: string;
  events: readonly EvidenceCardEvent[];
  cardsCount: number;
  displayPercent: number;
  onOpenClues?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [scrolledDown, setScrolledDown] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const logLines = useMemo(() => {
    const cleanTopic = (topic.trim() || "循证医学证据引擎").slice(0, 40);
    if (events.length > 0) {
      return [...events]
        .reverse()
        .map((ev, revIdx) => {
          const seq = events.length - revIdx;
          const clock = ev.time.match(/\b(\d{2}:\d{2}:\d{2})\b/)?.[1] ?? `#${String(seq).padStart(2, "0")}`;
          const tag = (ev.system || "CLUE").toUpperCase().slice(0, 16);
          return {
            id: `ev-${seq}-${ev.time}-${tag}`,
            seq,
            clock,
            tag,
            body: ev.message || "线索解析中",
            latest: revIdx === 0,
          };
        });
    }

    return [
      {
        id: "standby-1",
        seq: 1,
        clock: "LIVE",
        tag: "EviMed",
        body: active
          ? `正在为“${cleanTopic}”检索权威指南与随机对照试验线索`
          : `“${cleanTopic}”计算日志同步就绪`,
        latest: true,
      },
    ];
  }, [events, topic, active]);

  // Keep top pinned ONLY if user is already at the top (never hijack while scrolling history!)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || scrolledDown) return;
    el.scrollTop = 0;
  }, [events.length, scrolledDown]);

  const scrollToLatest = () => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    setScrolledDown(false);
  };

  return (
    <section
      data-compute-console=""
      aria-label="实时计算与线索日志"
      className="evidence-vault-console-dock relative shrink-0"
    >
      {/* Interactive Console Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 md:px-7">
        <div className="flex min-w-0 items-center gap-2.5 font-mono text-caption">
          <Terminal size={16} className="shrink-0 text-accent" aria-hidden="true" />
          <span className="font-semibold text-white">EviMed.Console</span>
          <span className="evidence-vault-console-pill rounded-full px-2 py-0.5 text-accent tabular-nums">
            {events.length} 条日志
          </span>
          <span className="hidden text-text-3 sm:inline">
            {active ? "最新置顶 · 可滚动查看历史" : `已完成 · 共 ${cardsCount} 张卡片 · SYNC ${displayPercent}%`}
          </span>
          {scrolledDown && (
            <button
              type="button"
              onClick={scrollToLatest}
              className="evidence-vault-console-jump inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold text-white transition-opacity hover:opacity-90"
            >
              <ChevronUp size={16} aria-hidden="true" />
              <span>回到最新</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 text-caption">
          {onOpenClues && (
            <button
              type="button"
              onClick={onOpenClues}
              className="inline-flex items-center gap-1 font-semibold text-text-2 transition-colors hover:text-white"
            >
              <Compass size={16} aria-hidden="true" />
              <span>完整轨迹</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="evidence-vault-hud-btn inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold text-text-2 transition-colors hover:text-white"
          >
            {expanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronUp size={16} aria-hidden="true" />}
            <span>{expanded ? "收起日志" : "展开日志"}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Interactive Log List (ALL events, newest at top #1) */}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          setScrolledDown(event.currentTarget.scrollTop > 24);
        }}
        className={cn(
          "evidence-vault-console-scroll overflow-y-auto px-5 pb-3 md:px-7",
          expanded ? "h-[280px]" : "h-[124px]",
        )}
      >
        <div className="flex flex-col gap-1.5 font-mono text-caption">
          {logLines.map((entry) => (
            <div
              key={entry.id}
              data-latest={entry.latest ? "true" : undefined}
              className="evidence-vault-terminal-line"
            >
              {entry.latest ? (
                <span className="evidence-vault-terminal-live-dot" aria-hidden="true" />
              ) : (
                <span className="w-6 shrink-0 text-right text-text-3 tabular-nums">
                  #{entry.seq}
                </span>
              )}
              <span className="evidence-vault-terminal-prefix">
                [{entry.clock}] {entry.tag}
              </span>
              <span className="evidence-vault-terminal-sep" aria-hidden="true">▸</span>
              <span className="min-w-0 flex-1 break-words leading-relaxed">{entry.body}</span>
              {entry.latest && active && <span className="evidence-vault-cursor" aria-hidden="true" />}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * 3-Step Sequential Real AI QA Score Badge:
 * - Never fabricates or inflates a score when backend score is null (displays "待评分").
 * - When a newly generated card drops in (animate=true), steps sequentially through
 *   01 溯源核验 (+s1) -> 02 安全审查 (+s2) -> 03 规范校验 (+s3), summing strictly to exact backend score.
 * - For existing recorded cards (animate=false), renders immediately at exact real score with zero animation.
 */
function RealAiScoreBadge({
  score,
  animate,
  cardId,
}: {
  score: number | null;
  animate: boolean;
  cardId: string;
}) {
  const steps = useMemo(() => splitAiQaScore(score), [score]);
  const [shown, setShown] = useState<number>(score !== null && !animate ? Math.round(score) : 0);
  const [stepPhase, setStepPhase] = useState<string>("");

  useEffect(() => {
    if (!steps || score === null) return;
    const target = Math.max(0, Math.min(100, Math.round(score)));
    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!animate || reducedMotion) {
      setShown(target);
      setStepPhase("");
      return;
    }

    setShown(0);
    setStepPhase(`${steps[0].label} +0`);
    const windows: readonly [number, number][] = [
      [0, 340],
      [380, 720],
      [760, 1_100],
    ];
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      let total = 0;
      let label = "";

      for (let i = 0; i < 3; i += 1) {
        const [t0, t1] = windows[i];
        const targetStep = steps[i].score;
        if (elapsed >= t1) {
          total += targetStep;
        } else if (elapsed > t0) {
          const raw = (elapsed - t0) / (t1 - t0);
          const eased = 1 - (1 - raw) ** 3;
          const partial = Math.min(targetStep, Math.round(eased * targetStep));
          total += partial;
          label = `${steps[i].label} +${partial}`;
        }
      }

      setShown(Math.min(target, total));
      setStepPhase(label);

      if (elapsed < 1_120) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setShown(target);
        setStepPhase("");
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [steps, score, animate, cardId]);

  if (score === null) {
    return (
      <span className="evidence-vault-score-badge inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-ui font-semibold text-text-3">
        <ShieldCheck size={16} aria-hidden="true" />
        <span>待评分</span>
      </span>
    );
  }

  const ringColor = score >= 90 ? "var(--evidence-studio-green)" : score >= 75 ? "var(--evidence-studio-azure)" : "var(--evidence-studio-gold)";
  const r = 9;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamp(shown, 0, 100) / 100);

  return (
    <span className="evidence-vault-score-badge inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-ui font-semibold tabular-nums">
      <svg width="22" height="22" viewBox="0 0 22 22" className="shrink-0 -rotate-90" aria-hidden="true">
        <circle cx="11" cy="11" r={r} fill="none" stroke="var(--evidence-studio-white-16)" strokeWidth="2.2" />
        <circle
          cx="11"
          cy="11"
          r={r}
          fill="none"
          stroke={ringColor}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
        />
      </svg>
      <span>{stepPhase ? `${stepPhase} · ${shown} 分` : `质检 ${shown} 分`}</span>
    </span>
  );
}

/**
 * Midnight-Sapphire Holographic Optical Vault:
 * - Upright Holographic Card Synthesizer during generation (true order: Card FIRST -> Real AI QA Score AFTER).
 * - Collectible 3D Card Stack (`3D 叠卡台`) with live drop-in for newly forged cards and zero-animation load for historical cards.
 * - True FLIP Radial Scatter Transition when expanding from the stacked deck to the All-Cards Grid (`展开全部`), plus inward Gather when returning.
 */
export function EvidenceCardForgeStage({
  mode,
  topic = "",
  metaText = "",
  immersive = false,
  pulseSignal = 0,
  active = false,
  cardsLoading = false,
  progressPercent = null,
  statusHint = "",
  events = [],
  cards = [],
  freshCardIds = [],
  insertingCardId = "",
  tasks = [],
  exampleTopics = [],
  stoppingTaskId = "",
  pendingStopIds = [],
  backSlot,
  headerActionsSlot,
  composerSlot,
  launchingTopic = "",
  arrivalFlash = false,
  onSelectTopic,
  onOpenTask,
  onRequestStopTask,
  onRefreshTasks,
  onSelectCard,
  onOpenClues,
  className,
}: EvidenceCardForgeStageProps) {
  const [view, setView] = useState<CardForgeView>("deck");
  const [peekingForge, setPeekingForge] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [forgeProgress, setForgeProgress] = useState(mode === "task" ? (active ? 10 : 0) : 100);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 30, hovering: false });
  const [elapsedSec, setElapsedSec] = useState(0);
  const [telemetryTick, setTelemetryTick] = useState(0);
  const [arrivalActive, setArrivalActive] = useState(arrivalFlash);
  const [scatterToken, setScatterToken] = useState(0);
  const [gatheringDeck, setGatheringDeck] = useState(false);

  const highWaterRef = useRef(0);
  const forgeProgressRef = useRef(mode === "task" ? 0 : 100);
  const targetProgressRef = useRef(mode === "task" ? 0 : 100);
  const deckRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const scatterOriginRef = useRef<{ x: number; y: number } | null>(null);
  const fanCardOriginsRef = useRef<Map<string, { x: number; y: number; rot: number }>>(new Map());

  useEffect(() => {
    if (!arrivalFlash) return;
    setArrivalActive(true);
    const timer = window.setTimeout(() => setArrivalActive(false), 760);
    return () => window.clearTimeout(timer);
  }, [arrivalFlash]);

  useEffect(() => {
    if (mode !== "task" || !active) return;
    const timer = window.setInterval(() => setElapsedSec((sec) => sec + 1), 1_000);
    const ticker = window.setInterval(
      () => setTelemetryTick((n) => (n + 1) % AMBIENT_TELEMETRY.length),
      5_000,
    );
    return () => {
      window.clearInterval(timer);
      window.clearInterval(ticker);
    };
  }, [mode, active]);

  useEffect(() => {
    setElapsedSec(0);
    setPeekingForge(false);
  }, [mode]);

  useEffect(() => {
    if (pulseSignal > 0) {
      setFlipped(false);
    }
  }, [pulseSignal]);

  // Newly generated card: snap straight to the front of the 3D deck on arrival (zero 1-frame flicker)
  const [prevInsertingCardId, setPrevInsertingCardId] = useState(insertingCardId);
  if (insertingCardId !== prevInsertingCardId) {
    setPrevInsertingCardId(insertingCardId);
    if (mode === "task" && insertingCardId) {
      const insertedIdx = cards.findIndex((c) => c.id === insertingCardId);
      const targetIdx = insertedIdx >= 0 ? insertedIdx : Math.max(0, cards.length - 1);
      setPeekingForge(false);
      setFlipped(false);
      setView("deck");
      setActiveIndex(targetIdx);
    }
  }

  // Capture exact fan card screen rects & overall fan center before scattering cards out into the All-Cards Grid
  const switchToGrid = useCallback(() => {
    if (view !== "grid") {
      const deckEl = deckRef.current;
      const rect = deckEl?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        scatterOriginRef.current = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
      } else {
        scatterOriginRef.current = null;
      }

      const cardOrigins = new Map<string, { x: number; y: number; rot: number }>();
      if (deckEl) {
        deckEl.querySelectorAll<HTMLElement>("[data-fan-card-id]").forEach((el) => {
          const id = el.getAttribute("data-fan-card-id");
          if (!id) return;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return;
          const rotRaw = Number.parseFloat(el.getAttribute("data-fan-rot") || "0");
          cardOrigins.set(id, {
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            rot: Number.isFinite(rotRaw) ? rotRaw : 0,
          });
        });
      }
      fanCardOriginsRef.current = cardOrigins;
      setScatterToken((n) => n + 1);
    }
    setPeekingForge(false);
    setFlipped(false);
    setView("grid");
  }, [view]);

  const switchToDeck = useCallback(() => {
    if (view === "grid") {
      setGatheringDeck(true);
    }
    setFlipped(false);
    setView("deck");
  }, [view]);

  useEffect(() => {
    if (!gatheringDeck) return;
    const timer = window.setTimeout(() => setGatheringDeck(false), 540);
    return () => window.clearTimeout(timer);
  }, [gatheringDeck]);

  // True FLIP fan-out scatter transition: each card flies out from its exact fan position/angle into its grid cell
  useLayoutEffect(() => {
    if (view !== "grid" || scatterToken === 0) return;
    const container = gridRef.current;
    if (!container) return;

    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;

    const cardsEls = Array.from(container.querySelectorAll<HTMLElement>("[data-scatter-card]"));
    if (cardsEls.length === 0) return;

    const containerRect = container.getBoundingClientRect();
    const fallbackX = scatterOriginRef.current?.x ?? (containerRect.left + containerRect.width / 2);
    const fallbackY = scatterOriginRef.current?.y ?? (containerRect.top + Math.min(containerRect.height * 0.42, 220));

    cardsEls.forEach((el, idx) => {
      const cardId = el.getAttribute("data-scatter-card") || "";
      const exactOrigin = fanCardOriginsRef.current.get(cardId);
      const cardRect = el.getBoundingClientRect();
      const cardCenterX = cardRect.left + cardRect.width / 2;
      const cardCenterY = cardRect.top + cardRect.height / 2;
      const dx = Math.round((exactOrigin?.x ?? fallbackX) - cardCenterX);
      const dy = Math.round((exactOrigin?.y ?? fallbackY) - cardCenterY);
      const rot = exactOrigin?.rot ?? (((idx % 5) - 2) * 4.5);
      const delay = Math.min(idx * 42, 320);

      el.style.setProperty("--scatter-x", `${dx}px`);
      el.style.setProperty("--scatter-y", `${dy}px`);
      el.style.setProperty("--scatter-rot", `${rot}deg`);
      el.style.setProperty("--scatter-delay", `${delay}ms`);
      el.setAttribute("data-scattering", "true");
    });

    const cleanupTimer = window.setTimeout(() => {
      cardsEls.forEach((el) => {
        el.removeAttribute("data-scattering");
      });
    }, 1_080);

    return () => window.clearTimeout(cleanupTimer);
  }, [view, scatterToken]);

  // Build 100% real deck items with ZERO fabricated scores!
  const deckItems = useMemo<StudioCardItem[]>(() => {
    const cleanTopic = topic.trim();

    if (mode === "task" && cards.length > 0) {
      return cards.map((card, index) => {
        const theme = HOLO_ACCENTS[index % HOLO_ACCENTS.length];
        return {
          id: `card-${card.id}`,
          kind: "card",
          badge: String(index + 1).padStart(2, "0"),
          score: card.score,
          title: card.title || `证据卡片 ${card.id}`,
          platform: "7 平台适配",
          summary: card.createTime
            ? `生成于 ${formatDateTime(card.createTime) || card.createTime} · 支持 EviMed、微信公众号、小红书、知乎等 7 种排版预览。`
            : "已完成多平台成卡与 AI 循证质检，点击即可展开完整图文预览。",
          highlights: [
            card.score !== null ? `AI 质检评分 ${card.score} 分` : "AI 质检评分待同步",
            "支持 EviMed / 微信 / 小红书 / 知乎等 7 种风格",
          ],
          citation: cleanTopic || "EviMed 循证工坊",
          accent: card.score !== null && card.score >= 90 ? "var(--evidence-studio-green)" : theme.accent,
          foil: theme.foil,
          payload: card,
        };
      });
    }

    if (mode === "task") {
      return [];
    }

    if (tasks.length > 0) {
      return tasks.map((t, index) => {
        const theme = HOLO_ACCENTS[index % HOLO_ACCENTS.length];
        return {
          id: `task-${t.taskId}`,
          kind: "task",
          badge: t.group === "running" ? "LIVE" : String(index + 1).padStart(2, "0"),
          score: null,
          title: t.title || t.taskId,
          platform: t.cardCount !== null ? `${t.cardCount} 张证据卡` : (t.group === "running" ? "生成中" : "历史任务"),
          summary: t.startTime
            ? `创建于 ${formatDateTime(t.startTime) || t.startTime} · 点击进入查看该任务全部证据卡片与 7 平台排版详情。`
            : "点击进入查看该任务的证据卡片与 7 平台详情。",
          highlights: [
            t.group === "running" ? "后台持续挖掘循证线索" : "全部卡片已归档可预览",
          ],
          citation: `TASK // ${t.taskId}`,
          accent: t.group === "running" ? "var(--evidence-studio-azure)" : theme.accent,
          foil: theme.foil,
          payload: t,
        };
      });
    }

    const base = SHOWCASE_DECK.map((item, idx) =>
      cleanTopic && idx === 0
        ? { ...item, title: `${cleanTopic} · 核心循证证据卡片`, citation: cleanTopic }
        : item,
    );

    if (exampleTopics.length > 0 && !cleanTopic) {
      return base.map((item, idx) =>
        idx < exampleTopics.length
          ? { ...item, kind: "topic", title: `${exampleTopics[idx]} · 循证卡片示例`, payload: exampleTopics[idx] }
          : item,
      );
    }

    return base;
  }, [mode, cards, tasks, topic, exampleTopics]);

  const liveForgingCard = useMemo<StudioCardItem>(() => {
    const cleanTopic = topic.trim();
    const liveClues = events.slice(-3).map((ev) => ev.message || ev.system).filter(Boolean);
    const template = SHOWCASE_DECK[0];
    return {
      ...template,
      id: "live-forging-preview",
      badge: active ? "SYNC" : "IDLE",
      score: null,
      title: cleanTopic ? `${cleanTopic} · 循证证据卡片` : template.title,
      summary: statusHint || liveClues[0] || template.summary,
      highlights: liveClues.length > 0 ? liveClues : template.highlights,
      citation: cleanTopic || template.citation,
    };
  }, [topic, events, active, statusHint]);

  const currentIndex = clamp(activeIndex, 0, Math.max(0, deckItems.length - 1));
  const currentCard = deckItems[currentIndex]
    ?? (mode === "task" ? liveForgingCard : SHOWCASE_DECK[0]);

  const visibleFan = useMemo(() => {
    const total = deckItems.length;
    if (total === 0) return [];
    const slots: number[] = total === 1
      ? [0]
      : total === 2
        ? [0, 1]
        : total === 3
          ? [-1, 0, 1]
          : total === 4
            ? [-1, 0, 1, 2]
            : [-2, -1, 0, 1, 2];

    return slots.map((slot) => {
      const idx = (currentIndex + slot + total) % total;
      return { item: deckItems[idx], idx, slot };
    });
  }, [deckItems, currentIndex]);

  const cluePreviews = useMemo<readonly StudioCluePreview[]>(() => {
    if (events.length > 0) {
      return [...events].slice(-3).reverse().map((ev, idx) => ({
        id: `${ev.time}-${idx}`,
        tag: ev.system || "线索解析",
        title: ev.system || "循证线索",
        text: ev.message || "正在挖掘证据线索",
        time: ev.time.match(/\b(\d{2}:\d{2}:\d{2})\b/)?.[1] ?? "",
      }));
    }
    return AMBIENT_CLUES;
  }, [events]);

  // Strict monotonic progress calculation
  const effectiveLivePercent = useMemo(() => {
    if (mode !== "task") return 100;
    if (!active) {
      if (cardsLoading) return highWaterRef.current;
      const settled = cards.length > 0 ? 100 : (progressPercent ?? Math.max(highWaterRef.current, 100));
      highWaterRef.current = Math.max(highWaterRef.current, settled);
      return highWaterRef.current;
    }
    const fallback = clamp(
      10 + Math.min(46, events.length * 6) + Math.min(34, Math.floor(elapsedSec * 0.2)),
      10,
      92,
    );
    const candidate = progressPercent !== null
      ? clamp(Math.round(progressPercent), 8, 96)
      : fallback;
    const next = Math.max(highWaterRef.current, candidate);
    highWaterRef.current = next;
    return next;
  }, [mode, active, cardsLoading, cards.length, progressPercent, events.length, elapsedSec]);

  useEffect(() => {
    if (mode !== "task") return;
    targetProgressRef.current = Math.max(targetProgressRef.current, effectiveLivePercent);
  }, [mode, effectiveLivePercent]);

  useEffect(() => {
    if (mode !== "task") {
      forgeProgressRef.current = 100;
      setForgeProgress(100);
      return;
    }

    if (!active) {
      if (cardsLoading) return;
      forgeProgressRef.current = 100;
      setForgeProgress(100);
      return;
    }

    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      const settled = Math.max(forgeProgressRef.current, effectiveLivePercent);
      forgeProgressRef.current = settled;
      setForgeProgress(settled);
      return;
    }

    let rafId = 0;
    const stepForward = () => {
      const target = targetProgressRef.current;
      if (target > forgeProgressRef.current) {
        const delta = target - forgeProgressRef.current;
        forgeProgressRef.current = delta < 0.25
          ? target
          : forgeProgressRef.current + delta * 0.045;
      }
      const rounded = Math.round(forgeProgressRef.current);
      setForgeProgress((prev) => (rounded > prev ? rounded : prev));
      rafId = window.requestAnimationFrame(stepForward);
    };
    rafId = window.requestAnimationFrame(stepForward);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active, cardsLoading, mode, effectiveLivePercent]);

  const showSynthesizerInDeck = (mode === "task" && cards.length === 0)
    || (mode === "landing" && tasks.length === 0)
    || (mode === "task" && active && peekingForge);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (fullscreen) {
          setFullscreen(false);
          return;
        }
        if (view === "grid") {
          switchToDeck();
          return;
        }
      }
      if (view !== "deck" || showSynthesizerInDeck || deckItems.length <= 1) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.key === "ArrowLeft") {
        setActiveIndex((idx) => (idx - 1 + deckItems.length) % deckItems.length);
      } else if (event.key === "ArrowRight") {
        setActiveIndex((idx) => (idx + 1) % deckItems.length);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen, view, showSynthesizerInDeck, deckItems.length, switchToDeck]);

  const handleHeroCardMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const py = clamp((event.clientY - rect.top) / rect.height, 0, 1);
    setTilt({
      rx: (0.5 - py) * 9,
      ry: (px - 0.5) * 11,
      gx: Math.round(px * 100),
      gy: Math.round(py * 100),
      hovering: true,
    });
  };

  const handleHeroCardLeave = () => {
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 30, hovering: false });
  };

  const activateCard = useCallback((
    item: StudioCardItem,
    index: number,
    originEl?: HTMLElement | null,
  ) => {
    setActiveIndex(index);
    if (item.kind === "card" && item.payload) {
      const cardHost = originEl?.closest<HTMLElement>(
        ".evidence-vault-fan-card, .evidence-vault-grid-card, .evidence-vault-forge-card",
      ) ?? originEl;
      onSelectCard?.(
        item.payload as EvidenceCardSummary,
        cardHost ? cardHost.getBoundingClientRect() : null,
      );
    } else if (item.kind === "task" && item.payload) {
      onOpenTask?.(item.payload as EvidenceCardTaskItem);
    } else if (item.kind === "topic" && typeof item.payload === "string") {
      onSelectTopic?.(item.payload);
    }
  }, [onSelectCard, onOpenTask, onSelectTopic]);

  const displayPercent = mode === "task" ? Math.max(forgeProgress, effectiveLivePercent) : 100;
  const latestEvent = events.length > 0 ? events[events.length - 1] : null;
  const liveSubtitle = mode === "task"
    ? active
      ? (latestEvent?.message || statusHint || AMBIENT_TELEMETRY[telemetryTick])
      : cards.length > 0
        ? `共 ${cards.length} 张全息循证卡片 · 先成卡后 AI 真实评分`
        : statusHint || "当前任务已结束"
    : tasks.length > 0
      ? `共 ${tasks.length} 个循证卡片任务 · 左右切换或展开全部查看`
      : "输入医学主题，按序完成检索、成卡与 AI 真实评分";

  const totalBadgeCount = mode === "task" ? cards.length : tasks.length;

  return (
    <div
      data-card-forge-stage=""
      data-studio-theme="vault"
      data-fullscreen={fullscreen ? "true" : undefined}
      className={cn(
        "evidence-vault-stage relative flex flex-col overflow-hidden",
        fullscreen
          ? "fixed inset-4 z-modal rounded-panel shadow-e3"
          : immersive
            ? "rounded-panel lg:h-[calc(100dvh-28px)] lg:min-h-[620px]"
            : "rounded-panel lg:h-[calc(100dvh-100px)] lg:min-h-[590px] lg:max-h-[860px]",
        className,
      )}
    >
      {/* Volumetric Midnight-Sapphire Aurora + Coordinate Grid + Concentric Flush Corner Arcs */}
      <div className="evidence-vault-aurora pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className="evidence-vault-grid pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className="evidence-vault-reticle evidence-scifi-reticle-tl pointer-events-none" aria-hidden="true" />
      <div className="evidence-vault-reticle evidence-scifi-reticle-tr pointer-events-none" aria-hidden="true" />
      <div className="evidence-vault-reticle evidence-scifi-reticle-bl pointer-events-none" aria-hidden="true" />
      <div className="evidence-vault-reticle evidence-scifi-reticle-br pointer-events-none" aria-hidden="true" />

      {/* Top Luminous 3px Monotonic Optical Progress Rail */}
      {mode === "task" && (
        <div className="evidence-vault-progress-rail" aria-hidden="true">
          <div
            className="evidence-vault-progress-bar"
            style={{ width: `${Math.min(100, Math.max(4, displayPercent))}%` }}
          />
        </div>
      )}

      {/* Observatory Glass Top HUD Bar (hosts all task controls inside the workbench!) */}
      <header className="evidence-vault-header relative flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 md:px-7">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            {backSlot}
            {mode === "task" && active ? (
              <span className="evidence-cards-live-dot shrink-0" aria-hidden="true" />
            ) : (
              <Sparkles size={16} className="shrink-0 text-accent" aria-hidden="true" />
            )}
            <span className="truncate text-ui font-semibold text-white">
              {mode === "task"
                ? topic.trim() || (active ? "正在检索循证线索并撰写证据卡片" : `已完成 · ${cards.length} 张证据卡片`)
                : "EviMed · 证据卡片工作台"}
            </span>
            {mode === "task" && (
              <span className="evidence-vault-hud-chip rounded-full px-2.5 py-0.5 font-mono text-ui font-semibold text-accent tabular-nums">
                {active ? `实时进度 ${displayPercent}% · ${formatElapsed(elapsedSec)}` : `已完成 · ${cards.length} 张`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-3">
            {mode === "task" && active && (
              <span className="font-semibold text-text-2">正在检索循证线索并撰写证据卡片</span>
            )}
            <span className="truncate">{liveSubtitle}</span>
            {metaText && <span className="hidden font-mono text-text-3 xl:inline">· {metaText}</span>}
            {mode === "task" && (
              <button
                type="button"
                onClick={() => onOpenClues?.()}
                className="inline-flex shrink-0 items-center gap-1 font-semibold text-accent transition-opacity hover:opacity-85"
              >
                <Compass size={16} aria-hidden="true" />
                <span>查看完整线索轨迹（{events.length}）</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap shrink-0 items-center gap-2">
          {headerActionsSlot}

          <div
            role="tablist"
            aria-label="卡片视图切换"
            className="evidence-vault-segmented inline-flex items-center gap-0.5 rounded-full p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === "deck"}
              onClick={switchToDeck}
              className={cn(
                "inline-flex min-h-sm items-center gap-1.5 rounded-full px-3.5 py-1 text-caption transition-all",
                view === "deck"
                  ? "evidence-vault-tab-active font-semibold text-white"
                  : "font-normal text-text-3 hover:text-white",
              )}
            >
              <Layers size={16} aria-hidden="true" />
              <span>收起</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "grid"}
              onClick={switchToGrid}
              className={cn(
                "inline-flex min-h-sm items-center gap-1.5 rounded-full px-3.5 py-1 text-caption transition-all",
                view === "grid"
                  ? "evidence-vault-tab-active font-semibold text-white"
                  : "font-normal text-text-3 hover:text-white",
              )}
            >
              <LayoutGrid size={16} aria-hidden="true" />
              <span>{totalBadgeCount > 0 ? `展开（${totalBadgeCount}）` : "展开"}</span>
            </button>
          </div>

          {mode === "landing" && onRefreshTasks && (
            <IconButton icon={RefreshCw} label="刷新任务列表" size="sm" className="text-white" onClick={onRefreshTasks} />
          )}
          <IconButton
            icon={fullscreen ? Minimize2 : Maximize2}
            label={fullscreen ? "退出全屏" : "全屏展开"}
            size="sm"
            className="text-white"
            onClick={() => setFullscreen((prev) => !prev)}
          />
        </div>
      </header>

      {/* Main Optical Chamber Body */}
      <div className="relative flex min-h-0 flex-1 flex-col justify-between">
        <ComputeBackdrop active={active} />
        {mode === "task" && cardsLoading && cards.length === 0 && !active ? (
          <div className="relative flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center" role="status" aria-live="polite">
            <Loader2 size={20} className="animate-spin text-accent" aria-hidden="true" />
            <div className="text-ui font-semibold text-white">正在读取该任务的证据卡片</div>
            <p className="font-mono text-caption text-text-3">OPTICAL SYNC // 正在同步历史全息卡片</p>
          </div>
        ) : view === "grid" ? (
          /* Expanded All-Cards Holographic Bento Grid — click any blank space (or press Esc) to collapse back into Fan Deck */
          <section
            aria-label={mode === "task" && cards.length > 0 ? "已生成证据卡片" : "全部卡片"}
            className="relative min-h-0 flex-1 overflow-y-auto px-5 py-5 md:px-7"
          >
            <div
              role="presentation"
              data-grid-backdrop=""
              onClick={(event) => {
                const target = event.target as HTMLElement | null;
                if (!target) return;
                if (target.closest("[data-scatter-card], button, a, input")) return;
                switchToDeck();
              }}
              className="min-h-full"
            >
            {deckItems.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 py-12 text-center">
                <p className="text-ui font-semibold text-white">
                  {active ? "首张证据卡片正在合成中，完成后将显示在这里" : "当前任务暂无已生成证据卡片"}
                </p>
                <button
                  type="button"
                  onClick={switchToDeck}
                  className="text-ui font-semibold text-accent hover:underline"
                >
                  收起视图
                </button>
              </div>
            ) : (
              <div
                ref={gridRef}
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
              >
                {deckItems.map((item, idx) => {
                  const cardPayloadId = item.kind === "card" && item.payload
                    ? (item.payload as EvidenceCardSummary).id
                    : "";
                  const isFresh = Boolean(cardPayloadId && freshCardIds.includes(cardPayloadId));
                  const taskItem = item.kind === "task" ? (item.payload as EvidenceCardTaskItem) : null;
                  const isRunningTask = taskItem?.group === "running";
                  const isStoppingTask = Boolean(
                    taskItem && (
                      stoppingTaskId === taskItem.taskId
                      || pendingStopIds.includes(taskItem.taskId)
                      || taskItem.status.trim().toLowerCase() === "stopping"
                    ),
                  );

                  return (
                    <div
                      key={item.id}
                      data-scatter-card={item.id}
                      data-fresh={isFresh ? "true" : undefined}
                      style={{ "--card-accent": item.accent, "--card-foil": item.foil } as CSSProperties}
                      className="evidence-vault-grid-card group relative overflow-hidden rounded-panel"
                    >
                      <div className="evidence-vault-holo-rim" aria-hidden="true" />
                      <div className="evidence-vault-card-glow" aria-hidden="true" />

                      <button
                        type="button"
                        onClick={(event) => activateCard(item, idx, event.currentTarget)}
                        className="relative flex h-full w-full flex-col justify-between gap-4 p-5 text-left"
                      >
                        <div className="flex items-center justify-between gap-2 text-caption">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold" style={{ color: item.accent }}>
                              UNIT {item.badge}
                            </span>
                            <span className="text-text-3">{item.platform}</span>
                            {isFresh && (
                              <span className="evidence-vault-fresh-badge rounded-full px-2 py-0.5 font-semibold">
                                新成卡
                              </span>
                            )}
                          </div>
                          {item.kind === "card" && (
                            <RealAiScoreBadge score={item.score} animate={false} cardId={item.id} />
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <h3 className="line-clamp-2 text-body font-semibold leading-snug text-white transition-colors group-hover:text-accent">
                            {item.title}
                          </h3>
                          <p className="line-clamp-2 text-caption leading-relaxed text-text-2">
                            {item.summary}
                          </p>
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-3 text-caption">
                          <CardOpticalWave color={item.accent} />
                          <span className="inline-flex shrink-0 items-center gap-1 font-semibold" style={{ color: item.accent }}>
                            <span>{item.kind === "card" ? "查看详情" : item.kind === "task" ? "进入任务" : "选用"}</span>
                            <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                          </span>
                        </div>
                      </button>

                      {isRunningTask && taskItem && onRequestStopTask && (
                        <button
                          type="button"
                          disabled={isStoppingTask}
                          onClick={(event) => {
                            event.stopPropagation();
                            onRequestStopTask(taskItem);
                          }}
                          className="evidence-vault-stop-float inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-ui font-semibold text-text-2 hover:text-white disabled:opacity-50"
                        >
                          <Square size={16} aria-hidden="true" />
                          <span>{isStoppingTask ? "停止中" : "结束"}</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            </div>
          </section>
        ) : (
          /* Unified Center Chamber: Upright Holographic Synthesizer (while forging) -> Radial Fan Card Deck */
          <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-4 md:px-8">
            {showSynthesizerInDeck ? (
              <div className="flex w-full max-w-4xl flex-col items-center gap-3">
                <div className="flex w-full items-center justify-center gap-4">
                  {deckItems.length > 1 && (
                    <button
                      type="button"
                      aria-label="上一张卡片"
                      onClick={() => {
                        setActiveIndex((idx) => (idx - 1 + deckItems.length) % deckItems.length);
                        setFlipped(false);
                      }}
                      className="evidence-vault-nav-btn hidden h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-all sm:flex"
                    >
                      <ChevronLeft size={20} aria-hidden="true" />
                    </button>
                  )}

                  <GlassLayerCenterpiece
                    mode={mode}
                    active={active}
                    progress={forgeProgress}
                    flipped={flipped}
                    tilt={tilt}
                    card={peekingForge ? liveForgingCard : currentCard}
                    clues={cluePreviews}
                    eventsCount={events.length}
                    cardsCount={cards.length}
                    onCardMove={handleHeroCardMove}
                    onCardLeave={handleHeroCardLeave}
                    onToggleFlip={() => setFlipped((f) => !f)}
                    onOpenClues={onOpenClues}
                    onOpenCard={
                      !peekingForge && (currentCard.kind === "card" || currentCard.kind === "task")
                        ? () => activateCard(currentCard, currentIndex)
                        : undefined
                    }
                  />

                  {deckItems.length > 1 && (
                    <button
                      type="button"
                      aria-label="下一张卡片"
                      onClick={() => {
                        setActiveIndex((idx) => (idx + 1) % deckItems.length);
                        setFlipped(false);
                      }}
                      className="evidence-vault-nav-btn hidden h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-all sm:flex"
                    >
                      <ChevronRight size={20} aria-hidden="true" />
                    </button>
                  )}
                </div>

                {peekingForge && cards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPeekingForge(false)}
                    className="inline-flex items-center gap-1.5 text-ui font-semibold text-accent hover:underline"
                  >
                    <Layers size={16} aria-hidden="true" />
                    <span>查看已生成的 {cards.length} 张卡片</span>
                  </button>
                )}
              </div>
            ) : (
              <section
                aria-label={mode === "task" && cards.length > 0 ? "已生成证据卡片" : "扇形卡片叠层"}
                className="relative flex w-full max-w-5xl flex-col items-center gap-5"
              >
                <div className="evidence-vault-core-aura" aria-hidden="true" />

                {mode === "task" && active && (
                  <button
                    type="button"
                    onClick={() => setPeekingForge(true)}
                    className="evidence-vault-hud-chip relative inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-ui font-semibold text-accent transition-opacity hover:opacity-90"
                  >
                    <Wand2 size={16} aria-hidden="true" />
                    <span>正在后台合成下一张卡片（{displayPercent}%）· 点击查看实时进度</span>
                  </button>
                )}

                <div className="relative flex w-full items-center justify-center gap-2 sm:gap-5">
                  {deckItems.length > 1 && (
                    <button
                      type="button"
                      aria-label="上一张"
                      onClick={() => setActiveIndex((idx) => (idx - 1 + deckItems.length) % deckItems.length)}
                      className="evidence-vault-nav-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-all"
                    >
                      <ChevronLeft size={20} aria-hidden="true" />
                    </button>
                  )}

                  {/* Radial Hand-Held Fan Card Deck */}
                  <div ref={deckRef} className="evidence-vault-fan-deck">
                    {visibleFan.map(({ item, idx, slot }) => {
                      const isFront = slot === 0;
                      const absSlot = Math.abs(slot);
                      const dir = Math.sign(slot);
                      const cardPayloadId = item.kind === "card" && item.payload
                        ? (item.payload as EvidenceCardSummary).id
                        : "";
                      const isFresh = Boolean(cardPayloadId && freshCardIds.includes(cardPayloadId));
                      const isInserting = Boolean(isFront && cardPayloadId && insertingCardId === cardPayloadId);
                      const taskItem = item.kind === "task" ? (item.payload as EvidenceCardTaskItem) : null;
                      const isRunningTask = taskItem?.group === "running";
                      const isStoppingTask = Boolean(
                        taskItem && (
                          stoppingTaskId === taskItem.taskId
                          || pendingStopIds.includes(taskItem.taskId)
                          || taskItem.status.trim().toLowerCase() === "stopping"
                        ),
                      );
                      const rot = absSlot === 0 ? 0 : absSlot === 1 ? dir * 5 : dir * 9.5;
                      const tx = absSlot === 0 ? 0 : absSlot === 1 ? dir * 100 : dir * 178;
                      const ty = absSlot === 0 ? -6 : absSlot === 1 ? 10 : 28;
                      const scale = absSlot === 0 ? 1 : absSlot === 1 ? 0.91 : 0.82;
                      const opacity = absSlot === 0 ? 1 : absSlot === 1 ? 0.88 : 0.72;
                      const zIndex = 20 - absSlot * 4 + (slot >= 0 ? 1 : 0);

                      return (
                        <div
                          key={item.id}
                          data-fan-card-id={item.id}
                          data-fan-rot={String(rot)}
                          data-front={isFront ? "true" : undefined}
                          data-fresh={isFresh ? "true" : undefined}
                          data-inserting={isInserting ? "true" : undefined}
                          data-gathering={gatheringDeck ? "true" : undefined}
                          onPointerMove={isFront ? handleHeroCardMove : undefined}
                          onPointerLeave={isFront ? handleHeroCardLeave : undefined}
                          style={{
                            "--fan-x": `${tx}px`,
                            "--fan-y": `${ty}px`,
                            "--fan-rot": `${rot}deg`,
                            "--fan-scale": scale,
                            "--card-accent": item.accent,
                            "--card-foil": item.foil,
                            "--gx": `${tilt.gx}%`,
                            "--gy": `${tilt.gy}%`,
                            zIndex,
                            opacity,
                          } as CSSProperties}
                          className="evidence-vault-fan-card"
                        >
                          <div className="evidence-vault-holo-rim" aria-hidden="true" />
                          <div className="evidence-vault-card-glow" aria-hidden="true" />
                          {isFront && <div className="evidence-vault-foil" aria-hidden="true" />}

                          <button
                            type="button"
                            onClick={(event) => {
                              if (isFront) activateCard(item, idx, event.currentTarget);
                              else setActiveIndex(idx);
                            }}
                            className="relative flex h-full w-full flex-col justify-between p-6 text-left"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                              <div className="flex items-center gap-2">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: item.accent, boxShadow: `0 0 10px ${item.accent}` }}
                                  aria-hidden="true"
                                />
                                <span className="font-mono font-semibold" style={{ color: item.accent }}>
                                  UNIT {item.badge}
                                </span>
                                <span className="text-text-3" aria-hidden="true">//</span>
                                <span className="font-semibold text-text-2">{item.platform}</span>
                                {isFresh && (
                                  <span className="evidence-vault-fresh-badge rounded-full px-2 py-0.5 font-semibold">
                                    新成卡
                                  </span>
                                )}
                              </div>
                              {item.kind === "card" && (
                                <RealAiScoreBadge
                                  score={item.score}
                                  animate={isInserting}
                                  cardId={item.id}
                                />
                              )}
                            </div>

                            <div className="space-y-2">
                              <h3 className="line-clamp-2 text-title font-semibold leading-snug text-white">
                                {item.title}
                              </h3>
                              <p className="line-clamp-2 text-ui leading-relaxed text-text-2">
                                {item.summary}
                              </p>
                            </div>

                            <div className="flex items-center justify-between gap-3 border-t border-white/10 pt-3 text-caption">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <CardOpticalWave color={item.accent} />
                                <span className="hidden truncate font-mono text-text-3 sm:inline">{item.citation}</span>
                              </div>
                              <span className="inline-flex shrink-0 items-center gap-1 font-semibold" style={{ color: item.accent }}>
                                <span>
                                  {isFront
                                    ? item.kind === "card"
                                      ? "查看 7 平台详情"
                                      : item.kind === "task"
                                        ? "进入查看卡片"
                                        : "选用主题"
                                    : "旋至正中"}
                                </span>
                                <ArrowRight size={16} aria-hidden="true" />
                              </span>
                            </div>
                          </button>

                          {isFront && isRunningTask && taskItem && onRequestStopTask && (
                            <button
                              type="button"
                              disabled={isStoppingTask}
                              onClick={(event) => {
                                event.stopPropagation();
                                onRequestStopTask(taskItem);
                              }}
                              className="evidence-vault-stop-float inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-ui font-semibold text-text-2 transition-colors hover:text-white disabled:opacity-50"
                            >
                              <Square size={16} aria-hidden="true" />
                              <span>{isStoppingTask ? "停止中" : "结束任务"}</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {deckItems.length > 1 && (
                    <button
                      type="button"
                      aria-label="下一张"
                      onClick={() => setActiveIndex((idx) => (idx + 1) % deckItems.length)}
                      className="evidence-vault-nav-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-all"
                    >
                      <ChevronRight size={20} aria-hidden="true" />
                    </button>
                  )}
                </div>

                {/* Precision Index + Fan-Out Expand All Button */}
                <div className="relative flex flex-wrap items-center justify-center gap-4 text-caption text-text-3">
                  <span className="font-mono tabular-nums text-text-2">
                    {String(currentIndex + 1).padStart(2, "0")} / {String(deckItems.length).padStart(2, "0")}
                  </span>

                  {deckItems.length > 1 && deckItems.length <= 12 && (
                    <div className="flex items-center gap-1.5">
                      {deckItems.map((item, idx) => (
                        <button
                          key={item.id}
                          type="button"
                          aria-label={`跳转到第 ${idx + 1} 张`}
                          onClick={() => setActiveIndex(idx)}
                          data-active={idx === currentIndex ? "true" : undefined}
                          className="evidence-vault-dot-btn"
                        />
                      ))}
                    </div>
                  )}

                  {deckItems.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToGrid}
                      className="inline-flex items-center gap-1 font-semibold text-accent transition-opacity hover:opacity-85"
                    >
                      <LayoutGrid size={16} aria-hidden="true" />
                      <span>展开全部 {deckItems.length} 张</span>
                    </button>
                  )}
                </div>
              </section>
            )}
          </div>
        )}

        {/* Interactive Dockable Compute Console on Task View / Luminous Glass Composer on Landing */}
        {mode === "task" ? (
          <InteractiveComputeConsole
            active={active}
            topic={topic}
            events={events}
            cardsCount={cards.length}
            displayPercent={displayPercent}
            onOpenClues={onOpenClues}
          />
        ) : composerSlot ? (
          <div className="evidence-vault-composer-dock relative shrink-0 px-5 py-4 md:px-8">
            <div className="mx-auto max-w-2xl">{composerSlot}</div>
          </div>
        ) : null}
      </div>

      {/* Luminous Launch Transition Overlay */}
      {launchingTopic && (
        <div
          role="status"
          aria-live="assertive"
          data-launch-warp="true"
          className="evidence-vault-launch-overlay fixed inset-0 z-modal flex flex-col items-center justify-center px-6 text-center"
        >
          <div className="evidence-forge-warp-rings" aria-hidden="true" />
          <div className="evidence-forge-warp-card" aria-hidden="true">
            <div className="evidence-forge-warp-laser" />
            <div className="evidence-forge-warp-lines">
              <span className="w-1/2" />
              <span className="w-4/5" />
              <span className="w-3/5" />
            </div>
          </div>
          <div className="relative mt-7 space-y-1.5">
            <p className="font-mono text-ui font-semibold text-accent">EviMed // 启动循证证据成卡</p>
            <p className="text-title font-semibold text-white">{launchingTopic}</p>
          </div>
        </div>
      )}

      {arrivalActive && (
        <div className="evidence-vault-arrival-curtain pointer-events-none absolute inset-0" aria-hidden="true" />
      )}
    </div>
  );
}
