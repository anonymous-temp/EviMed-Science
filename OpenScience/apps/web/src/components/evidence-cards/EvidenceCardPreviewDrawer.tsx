import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  ImageOff,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { FormDialog } from "@/components/ui/FormDialog";
import { Checkbox } from "@/components/ui/Checkbox";
import { Textarea } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Tag } from "@/components/ui/Tag";
import { EmptyState } from "@/components/cards/EmptyState";
import { MarkdownViewer } from "@/components/markdown-viewer/MarkdownViewer";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { webErrorMessage } from "@/lib/apiClient";
import { toast } from "@/lib/toast";
import {
  getEvidenceCardDetail,
  getGeneratedCardStyles,
  regenerateEvidenceCard,
  type EvidenceCardDetail,
  type EvidenceCardSummary,
  type GeneratedCardStyle,
} from "@/lib/evimedEvidenceCardsClient";
import { saveEvidenceCardReturn, takeEvidenceCardReturn, type EvidenceCardReturnSnapshot } from "@/lib/evidenceCardReturnCache";
import { splitAiQaScore } from "./aiQaScore";

function sourceUrlKey(value: string): string | null {
  try {
    if (!/^https?:\/\//i.test(value) && !/^\/(?!\/)/.test(value)) return null;
    const url = new URL(value, "https://www.evimed.com");
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Match only provider-supplied URLs to a signed record or its trial registration number. */
export function evidenceCardSourceLinks(references: Array<Record<string, unknown>> | undefined): Map<string, string> {
  const links = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const reference of references ?? []) {
    const nested = reference.fields && typeof reference.fields === "object" && !Array.isArray(reference.fields) ? reference.fields as Record<string, unknown> : {};
    const row = { ...nested, ...reference };
    const category = row.searchCategory;
    const ref = row.detailRef;
    const type = String(row.quote_type ?? row.quoteType ?? row.referenceType ?? row.type ?? "").toLowerCase().replace(/[-_\s]/g, "");
    const registration = typeof (row.registerNo ?? row.register_no) === "string" ? String(row.registerNo ?? row.register_no).trim() : "";
    const to = typeof category === "string" && ["literature", "guidelines", "drugs"].includes(category) && typeof ref === "string" && ref
      ? `/app/search/${category}?detail=${encodeURIComponent(ref)}`
      : /^(?:trial|clinicaltrial|临床试验)$/.test(type) && registration
        ? `/app/search/trials?${new URLSearchParams({ q: registration })}` : "";
    if (!to) continue;
    const url = row.url;
    const urls = typeof url === "string" ? [url] : url && typeof url === "object" && !Array.isArray(url) ? Object.values(url) : [];
    for (const value of urls) {
      if (typeof value !== "string") continue;
      const key = sourceUrlKey(value);
      if (!key || ambiguous.has(key)) continue;
      if (links.has(key) && links.get(key) !== to) { links.delete(key); ambiguous.add(key); }
      else links.set(key, to);
    }
  }
  return links;
}

const REGEN_REASONS = [
  "主题不够聚焦",
  "标题不够清晰",
  "证据引用不足",
  "结构需要更精炼",
  "补充临床实践建议",
  "其他",
];

export interface EvidenceCardPreviewDrawerProps {
  card: EvidenceCardSummary | null;
  taskId?: string;
  restoreOnReturn?: boolean;
  onSourceNavigate?: () => void;
  originRect?: DOMRect | null;
  cards?: readonly EvidenceCardSummary[];
  onSelectCard?: (card: EvidenceCardSummary) => void;
  onClose: () => void;
  onRegenerated?: (cardId: string) => void;
}

/**
 * 3-Step Sequential AI QA Score Meter:
 * - Step 1 (溯源核对) scores 0 -> s1 (0..380ms)
 * - Step 2 (安全审查) scores 0 -> s2 (420..800ms)
 * - Step 3 (规范校验) scores 0 -> s3 (840..1220ms)
 * Running total strictly equals step1 + step2 + step3 === exact backend score.
 */
function AiQaThreeStepMeter({ score, cardKey }: { score: number; cardKey: string }) {
  const steps = useMemo(() => splitAiQaScore(score), [score]);
  const [shownSteps, setShownSteps] = useState<[number, number, number]>([0, 0, 0]);
  const [completedMask, setCompletedMask] = useState<[boolean, boolean, boolean]>([false, false, false]);
  const [activeStepIdx, setActiveStepIdx] = useState<number>(0);

  useEffect(() => {
    if (!steps) return;
    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setShownSteps([steps[0].score, steps[1].score, steps[2].score]);
      setCompletedMask([true, true, true]);
      setActiveStepIdx(3);
      return;
    }

    setShownSteps([0, 0, 0]);
    setCompletedMask([false, false, false]);
    setActiveStepIdx(0);

    const windows: readonly [number, number][] = [
      [300, 660],
      [700, 1_060],
      [1_100, 1_460],
    ];
    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      const nextScores: [number, number, number] = [0, 0, 0];
      const nextDone: [boolean, boolean, boolean] = [false, false, false];
      let currentActive = 3;

      for (let i = 0; i < 3; i += 1) {
        const [t0, t1] = windows[i];
        const targetVal = steps[i].score;
        if (elapsed <= t0) {
          nextScores[i] = 0;
          nextDone[i] = false;
          if (currentActive === 3) currentActive = i;
        } else if (elapsed >= t1) {
          nextScores[i] = targetVal;
          nextDone[i] = true;
        } else {
          const raw = (elapsed - t0) / (t1 - t0);
          const eased = 1 - (1 - raw) ** 3;
          nextScores[i] = Math.min(targetVal, Math.round(eased * targetVal));
          nextDone[i] = false;
          currentActive = i;
        }
      }

      setShownSteps(nextScores);
      setCompletedMask(nextDone);
      setActiveStepIdx(currentActive);

      if (elapsed < 1_480) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setShownSteps([steps[0].score, steps[1].score, steps[2].score]);
        setCompletedMask([true, true, true]);
        setActiveStepIdx(3);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [steps, cardKey]);

  if (!steps) return null;

  const runningTotal = shownSteps[0] + shownSteps[1] + shownSteps[2];
  const allSettled = completedMask[0] && completedMask[1] && completedMask[2];
  const clampedTarget = Math.max(0, Math.min(100, Math.round(score)));
  const ringColor = clampedTarget >= 90 ? "var(--evidence-studio-green)" : clampedTarget >= 75 ? "var(--evidence-studio-azure)" : "var(--evidence-studio-gold)";
  const radius = 20;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - Math.min(100, runningTotal) / 100);

  return (
    <div
      data-qa-meter=""
      data-settled={allSettled ? "true" : undefined}
      className="evidence-inspector-qa-panel flex flex-col gap-3 rounded-panel p-3.5 sm:flex-row sm:items-center"
    >
      {/* Total Score Ring (strictly equals s1 + s2 + s3) */}
      <div className="flex shrink-0 items-center gap-3 pr-2 sm:border-r sm:border-white/10 sm:pr-4">
        <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
          <svg width="48" height="48" viewBox="0 0 48 48" className="-rotate-90" aria-hidden="true">
            <circle cx="24" cy="24" r={radius} fill="none" stroke="var(--evidence-studio-white-14)" strokeWidth="3.2" />
            <circle
              cx="24"
              cy="24"
              r={radius}
              fill="none"
              stroke={ringColor}
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              className="evidence-ring-glow"
              style={{ "--ring-glow": ringColor } as CSSProperties}
            />
          </svg>
          <span className="absolute font-mono text-ui font-semibold text-white tabular-nums">
            {runningTotal}
          </span>
        </div>
        <div className="leading-tight">
          <div className="inline-flex items-center gap-1 font-mono text-ui font-semibold text-accent">
            <ShieldCheck size={16} style={{ color: ringColor }} aria-hidden="true" />
            <span>AI 质检总分</span>
          </div>
          <div className="mt-0.5 font-mono text-caption text-text-3 tabular-nums">
            {allSettled ? `3 步核对 · 共 ${clampedTarget} 分` : "正在逐项核对三步"}
          </div>
        </div>
      </div>

      {/* 3 Sequential Step Score Tiles */}
      <div className="grid min-w-0 flex-1 grid-cols-3 gap-2">
        {steps.map((step, idx) => {
          const val = shownSteps[idx];
          const done = completedMask[idx];
          const working = activeStepIdx === idx && !done;
          const pct = step.max > 0 ? Math.min(100, Math.round((val / step.max) * 100)) : 0;

          return (
            <div
              key={step.key}
              data-qa-step={step.key}
              data-state={done ? "done" : working ? "active" : "idle"}
              className="evidence-inspector-qa-step rounded-input px-2.5 py-2"
            >
              <div className="flex items-center justify-between gap-1 text-caption">
                <span className="inline-flex items-center gap-1 truncate font-semibold text-text-2">
                  {done ? (
                    <CheckCircle2 size={16} className="shrink-0 text-accent" aria-hidden="true" />
                  ) : working ? (
                    <span className="evidence-vault-qa-pulse shrink-0" aria-hidden="true" />
                  ) : (
                    <span className="font-mono text-text-3">{step.step}</span>
                  )}
                  <span className="truncate">{step.label}</span>
                </span>
                <span className="shrink-0 font-mono font-semibold text-white tabular-nums">
                  +{val}
                </span>
              </div>
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="evidence-inspector-qa-bar h-full rounded-full"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Centered Holographic Card-Draw Theater (replaces the right-side slide-in drawer).
 * - Draws the clicked card smoothly out of its exact deck/grid screen coordinates via FLIP + 3D lift-and-unfold.
 * - Clicking any blank space outside the drawn card (or pressing Esc) tucks it cleanly back into the deck.
 * - Hosts the 3-step AI QA Score Meter, 7-platform switcher, copy/regenerate controls, and clean reading canvas.
 */
export function EvidenceCardPreviewDrawer({
  card,
  taskId = "",
  restoreOnReturn = false,
  onSourceNavigate,
  originRect = null,
  cards = [],
  onSelectCard,
  onClose,
  onRegenerated,
}: EvidenceCardPreviewDrawerProps) {
  const location = useLocation();
  const returnTo = `${location.pathname}${location.search}${location.hash}`;
  const [detail, setDetail] = useState<EvidenceCardDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedStyleKey, setSelectedStyleKey] = useState<GeneratedCardStyle["key"]>("evimed");
  const [imageIndex, setImageIndex] = useState(0);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [regenOpen, setRegenOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [swapPulse, setSwapPulse] = useState<"left" | "right" | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawVars, setDrawVars] = useState<{ x: number; y: number; scale: number }>({
    x: 0,
    y: 90,
    scale: 0.44,
  });

  const detailRef = useRef(detail);
  detailRef.current = detail;
  const styleRef = useRef(selectedStyleKey);
  styleRef.current = selectedStyleKey;
  const imageIndexRef = useRef(imageIndex);
  imageIndexRef.current = imageIndex;
  const cardRef = useRef(card);
  cardRef.current = card;
  const cardId = card?.id;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const restoreScrollRef = useRef<number | null>(null);
  const restoredRef = useRef<{ key: string; snapshot: EvidenceCardReturnSnapshot | null } | null>(null);
  const wasOpenRef = useRef(false);

  const cardIndex = useMemo(
    () => (card ? cards.findIndex((item) => item.id === card.id) : -1),
    [card, cards],
  );
  const canStepCards = Boolean(onSelectCard && cards.length > 1 && cardIndex >= 0);

  const stepCard = useCallback(
    (delta: -1 | 1) => {
      if (!canStepCards || !onSelectCard) return;
      const nextIdx = (cardIndex + delta + cards.length) % cards.length;
      setSwapPulse(delta > 0 ? "right" : "left");
      onSelectCard(cards[nextIdx]);
    },
    [canStepCards, onSelectCard, cardIndex, cards],
  );

  useEffect(() => {
    if (!swapPulse) return;
    const timer = window.setTimeout(() => setSwapPulse(null), 320);
    return () => window.clearTimeout(timer);
  }, [swapPulse]);

  // Single-Surface Seamless 3D Flip-and-Expand (180° -> 0°):
  // One unified 3D double-sided card starts at the exact clicked card rect & scale (showing the Card Cover face at 180°),
  // smoothly rotates through 90° edge-on while expanding along a single continuous curve, and settles flat at 0° (Detail Inspector) with ZERO cut or seam.
  useLayoutEffect(() => {
    if (!card) {
      wasOpenRef.current = false;
      setIsDrawing(false);
      return;
    }

    const isFreshOpen = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (!isFreshOpen) return;
    if (restoreOnReturn) { setIsDrawing(false); return; }

    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setIsDrawing(false);
      return;
    }

    const el = stageRef.current;
    const targetRect = el?.getBoundingClientRect();
    let dx = 0;
    let dy = 80;
    let scale = 0.44;

    if (
      originRect
      && originRect.width > 0
      && originRect.height > 0
      && targetRect
      && targetRect.width > 0
      && targetRect.height > 0
    ) {
      const originCx = originRect.left + originRect.width / 2;
      const originCy = originRect.top + originRect.height / 2;
      const targetCx = targetRect.left + targetRect.width / 2;
      const targetCy = targetRect.top + targetRect.height / 2;
      dx = Math.round(originCx - targetCx);
      dy = Math.round(originCy - targetCy);
      scale = Math.max(0.36, Math.min(0.62, originRect.width / targetRect.width));
    }

    setDrawVars({ x: dx, y: dy, scale });
    setIsDrawing(true);

    const timer = window.setTimeout(() => setIsDrawing(false), 680);
    return () => window.clearTimeout(timer);
  }, [card, originRect, restoreOnReturn]);

  useEffect(() => {
    const selectedCard = cardRef.current;
    if (!selectedCard) {
      restoredRef.current = null;
      setDetail(null);
      setError("");
      setLoading(false);
      setRegenOpen(false);
      setCopied(false);
      return;
    }
    const controller = new AbortController();
    const restoreKey = `${taskId}:${selectedCard.id}:${reloadTick}`;
    if (restoredRef.current?.key !== restoreKey) {
      restoredRef.current = { key: restoreKey, snapshot: taskId && restoreOnReturn ? takeEvidenceCardReturn(taskId, selectedCard.id) : null };
    }
    const restored = restoredRef.current.snapshot;
    const retained = !restored && reloadTick > 0 && detailRef.current?.id === selectedCard.id ? detailRef.current : null;
    setLoading(true);
    setError("");
    setDetail(restored?.detail ?? retained);
    setSelectedStyleKey(restored?.style ?? (retained ? styleRef.current : "evimed"));
    setImageIndex(restored?.imageIndex ?? (retained ? imageIndexRef.current : 0));
    restoreScrollRef.current = restored?.scrollTop ?? null;
    setBrokenImages({});
    setCopied(false);

    void getEvidenceCardDetail(selectedCard, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setDetail(loaded);
        const loadedStyles = getGeneratedCardStyles(loaded);
        const firstAvailable = loadedStyles.find((item) => item.available);
        if (!restored && !retained) setSelectedStyleKey(firstAvailable?.key ?? "evimed");
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(webErrorMessage(err, { fallback: "证据卡片详情加载失败，请重试。" }));
        setLoading(false);
      });

    return () => controller.abort();
  }, [cardId, reloadTick, taskId, restoreOnReturn]);

  useLayoutEffect(() => {
    if (detail && bodyRef.current && restoreScrollRef.current !== null) {
      bodyRef.current.scrollTop = restoreScrollRef.current;
      restoreScrollRef.current = null;
    }
  }, [detail]);

  const sourceLinks = useMemo(() => {
    const links = evidenceCardSourceLinks(detail?.references);
    for (const [url, to] of evidenceCardSourceLinks(detail?.sourceLinks)) links.set(url, to);
    return links;
  }, [detail?.references, detail?.sourceLinks]);
  const renderSourceLink = useCallback((href: string | undefined, children: React.ReactNode) => {
    if (!href) return undefined;
    const key = sourceUrlKey(href);
    const to = key ? sourceLinks.get(key) : undefined;
    if (!to) return undefined;
    if (loading || error) return <span>{children}</span>;
    return <Link to={to} state={{ returnTo }} className="text-link underline underline-offset-2" onClick={event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !card || !detail || !taskId) return;
      saveEvidenceCardReturn({ taskId, card, detail, style: selectedStyleKey, imageIndex, scrollTop: bodyRef.current?.scrollTop ?? 0 });
      onSourceNavigate?.();
    }}>{children}</Link>;
  }, [returnTo, sourceLinks, loading, error, card, detail, taskId, selectedStyleKey, imageIndex, onSourceNavigate]);

  const styles = useMemo(() => getGeneratedCardStyles(detail), [detail]);
  const activeStyle = useMemo(
    () => styles.find((item) => item.key === selectedStyleKey) ?? styles[0],
    [styles, selectedStyleKey],
  );

  useEffect(() => {
    setImageIndex(0);
    setCopied(false);
  }, [selectedStyleKey, detail?.id]);

  // Escape to close + Left/Right arrow keys to flip cards inside the drawn-card theater
  useEffect(() => {
    if (!card || regenOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (!canStepCards) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.key === "ArrowLeft") stepCard(-1);
      else if (event.key === "ArrowRight") stepCard(1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [card, canStepCards, regenOpen, stepCard, onClose]);

  const images = activeStyle?.images ?? [];
  const currentImage = images[imageIndex] ?? null;
  const availableCount = styles.filter((s) => s.available).length;

  const title = detail?.title || card?.title || "证据卡片详情";
  const score = detail?.score ?? card?.score ?? null;
  const createTime = detail?.createTime || card?.createTime || "";

  const handleCopyMarkdown = async () => {
    const content = activeStyle?.markdown?.trim();
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      toast.success(`已复制${activeStyle.label}正文`);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      toast.error("复制失败，请手动选中文本复制");
    }
  };

  const overlay = card ? (
    <div
      role="presentation"
      data-card-draw-backdrop=""
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="evidence-draw-backdrop fixed inset-0 z-modal flex items-center justify-center p-3 sm:p-6 md:p-8"
    >
      {/* Single Unified 3D Flip-and-Expand Card (180° Card Cover -> 90° Edge -> 0° Crisp Detail Reader) */}
      <div
        ref={stageRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-card-draw-stage=""
        data-drawing={isDrawing ? "true" : undefined}
        data-swap={swapPulse ?? undefined}
        style={{
          "--draw-x": `${drawVars.x}px`,
          "--draw-y": `${drawVars.y}px`,
          "--draw-scale": String(drawVars.scale),
        } as CSSProperties}
        className="evidence-draw-stage relative h-[min(90dvh,860px)] w-full max-w-5xl"
      >
        {/* Front Face (180° pre-rotated): Visible smoothly from 0% -> 48% while lifting & flipping out of the deck */}
        {isDrawing && (
          <div className="evidence-draw-cover-face pointer-events-none absolute inset-0 flex flex-col justify-between overflow-hidden rounded-panel p-10 md:p-14" aria-hidden="true">
            <div className="evidence-vault-holo-rim" />
            <div className="relative flex items-center justify-between font-mono text-title font-semibold text-accent">
              <span className="inline-flex items-center gap-2.5">
                <Sparkles size={20} />
                <span>EviMed · 循证卡片</span>
              </span>
              {score !== null && <span>AI 质检 {score} 分</span>}
            </div>
            <div className="relative my-auto space-y-4">
              <div className="line-clamp-3 text-doc-title font-semibold leading-snug text-white">
                {title}
              </div>
              <p className="font-mono text-body text-text-2">
                7 平台结构化循证证据卡片 · 正在翻转展开
              </p>
            </div>
            <div className="relative flex items-center justify-between border-t border-white/15 pt-5 font-mono text-ui text-text-3">
              <span>EviMed · Verified</span>
              <span>7 平台适配</span>
            </div>
          </div>
        )}

        {/* Reveal Face (0° at rest): Seamlessly appears past 90° mid-flip and settles flat & razor-sharp */}
        <div className="evidence-draw-detail-face relative flex h-full w-full flex-col overflow-hidden rounded-panel shadow-e3">
          {/* Holographic Card-Draw Sheen Flash */}
          <div className="evidence-draw-sheen pointer-events-none absolute inset-0" aria-hidden="true" />

        {/* Full-Bleed Midnight-Sapphire Drawn Card Header */}
        <header className="evidence-inspector-header relative shrink-0 px-6 pt-4 pb-3.5 md:px-7">
          <div className="evidence-inspector-aurora pointer-events-none absolute inset-0" aria-hidden="true" />

          {/* Top Utility Row */}
          <div className="relative flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 text-caption">
              <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-accent">
                <Sparkles size={16} aria-hidden="true" />
                <span>EviMed · 证据卡片详情</span>
              </span>
              {canStepCards && (
                <div className="evidence-inspector-pill-group inline-flex items-center rounded-full p-0.5">
                  <button
                    type="button"
                    aria-label="上一张证据卡片"
                    onClick={() => stepCard(-1)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-text-2 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                  <span className="px-1.5 font-mono text-caption text-white tabular-nums">
                    {String(cardIndex + 1).padStart(2, "0")} / {String(cards.length).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    aria-label="下一张证据卡片"
                    onClick={() => stepCard(1)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-text-2 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
              {createTime && (
                <span className="hidden font-mono text-text-3 sm:inline">
                  {formatDateTime(createTime) || createTime}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {activeStyle?.markdown && (
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown()}
                  className="evidence-detail-copy-btn inline-flex min-h-sm items-center gap-1.5 rounded-full px-3 py-1 text-ui font-semibold text-white transition-all"
                >
                  {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                  <span>{copied ? "已复制" : "复制正文"}</span>
                </button>
              )}
              <button
                type="button"
                disabled={loading || !detail}
                onClick={() => setRegenOpen(true)}
                className="evidence-detail-copy-btn inline-flex min-h-sm items-center gap-1.5 rounded-full px-3 py-1 text-ui font-semibold text-text-2 transition-all hover:text-white disabled:opacity-45"
              >
                <RefreshCw size={16} aria-hidden="true" />
                <span>重新生成</span>
              </button>
              <button
                type="button"
                aria-label="关闭"
                onClick={onClose}
                className="evidence-inspector-close-btn inline-flex h-8 w-8 items-center justify-center rounded-full text-text-2 transition-all hover:text-white"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Title + 3-Step AI QA Breakdown */}
          <div className="relative mt-3.5 space-y-3">
            <h2 className="text-heading font-semibold leading-snug text-white">{title}</h2>

            {score !== null ? (
              <AiQaThreeStepMeter score={score} cardKey={detail?.id || card.id} />
            ) : (
              <div className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 font-mono text-caption text-text-3">
                <ShieldCheck size={16} aria-hidden="true" />
                <span>AI 质检 · 待评分</span>
              </div>
            )}
          </div>

          {/* Integrated 7-Platform Tab Bar */}
          {detail && (
            <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
              <div
                role="tablist"
                aria-label="内容风格切换"
                className="flex flex-wrap gap-1.5"
              >
                {styles.map((style) => {
                  const selected = style.key === activeStyle?.key;
                  return (
                    <button
                      key={style.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      disabled={!style.available}
                      onClick={() => setSelectedStyleKey(style.key)}
                      data-selected={selected ? "true" : undefined}
                      className={cn(
                        "evidence-detail-style-tab inline-flex min-h-sm items-center gap-1.5 rounded-full px-3.5 py-1 text-caption transition-all",
                        selected
                          ? "evidence-vault-tab-active font-semibold text-white"
                          : style.available
                            ? "font-normal text-text-2 hover:text-white"
                            : "cursor-not-allowed font-normal text-text-3 opacity-35",
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          selected ? "bg-white" : style.available ? "bg-accent" : "bg-white/25",
                        )}
                        aria-hidden="true"
                      />
                      <span>{style.label}</span>
                    </button>
                  );
                })}
              </div>
              <span className="hidden font-mono text-caption text-text-3 md:inline">
                {availableCount} / 7 平台已就绪 · 点击空白处收起
              </span>
            </div>
          )}
        </header>

        {/* Clean Porcelain Editorial Body */}
        <div ref={bodyRef} className="evidence-inspector-body min-h-0 flex-1 overflow-y-auto px-6 py-6 md:px-8">
          {detail && error && <Note tone="warn" action={<Button variant="text" size="sm" onClick={() => setReloadTick(n => n + 1)}>重新加载</Button>}>{error}</Note>}
          {loading && !detail ? (
            <div className="flex flex-col items-center justify-center gap-3 py-24 text-ui text-text-3" role="status" aria-live="polite">
              <Loader2 size={20} className="animate-spin text-accent" aria-hidden="true" />
              <span>正在展开多平台循证卡片内容</span>
            </div>
          ) : error && !detail ? (
            <Note
              tone="warn"
              action={(
                <Button variant="text" size="sm" onClick={() => setReloadTick((n) => n + 1)}>
                  重新加载
                </Button>
              )}
            >
              {error}
            </Note>
          ) : !detail ? (
            <EmptyState icon={FileText} title="暂无卡片内容" reason="请选择一张已生成的证据卡片进行查看。" />
          ) : (
            <div
              key={`${detail.id}-${activeStyle?.key ?? "empty"}`}
              className={cn(
                "evidence-cards-style-stage grid gap-6",
                images.length > 0 && currentImage
                  ? "lg:grid-cols-[352px_minmax(0,1fr)] lg:items-start"
                  : "grid-cols-1",
              )}
            >
              {/* Left Sticky Optical Media Showcase when images exist */}
              {images.length > 0 && currentImage && (
                <div className="evidence-detail-media-card space-y-3 rounded-panel p-3.5 lg:sticky lg:top-0">
                  <div className="flex items-center justify-between px-1 text-caption">
                    <span className="font-mono font-semibold text-text-3">配图预览</span>
                    <span className="font-mono font-semibold text-accent">
                      {String(imageIndex + 1).padStart(2, "0")} / {String(images.length).padStart(2, "0")}
                    </span>
                  </div>

                  <div className="relative flex min-h-64 items-center justify-center overflow-hidden rounded-input bg-surface-2">
                    {brokenImages[currentImage.url] ? (
                      <div className="flex flex-col items-center gap-2 py-12 text-caption text-text-3">
                        <ImageOff size={20} aria-hidden="true" />
                        <span>图片加载失败</span>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setBrokenImages((prev) => ({ ...prev, [currentImage.url]: false }))}
                        >
                          重试加载
                        </Button>
                      </div>
                    ) : (
                      <img
                        key={currentImage.url}
                        src={currentImage.url}
                        alt={`${title} - ${activeStyle.label}配图 ${imageIndex + 1}`}
                        className="evidence-cards-image-stage max-h-[440px] w-full object-contain"
                        onError={() => setBrokenImages((prev) => ({ ...prev, [currentImage.url]: true }))}
                      />
                    )}

                    {images.length > 1 && (
                      <>
                        <div className="evidence-cards-carousel-btn absolute left-2.5 top-1/2 -translate-y-1/2">
                          <IconButton
                            icon={ChevronLeft}
                            label="上一张配图"
                            size="sm"
                            onClick={() => setImageIndex((idx) => (idx - 1 + images.length) % images.length)}
                          />
                        </div>
                        <div className="evidence-cards-carousel-btn absolute right-2.5 top-1/2 -translate-y-1/2">
                          <IconButton
                            icon={ChevronRight}
                            label="下一张配图"
                            size="sm"
                            onClick={() => setImageIndex((idx) => (idx + 1) % images.length)}
                          />
                        </div>
                      </>
                    )}
                  </div>

                  {images.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-0.5">
                      {images.map((image, idx) => (
                        <button
                          key={image.url}
                          type="button"
                          aria-label={`切换到第 ${idx + 1} 张配图`}
                          onClick={() => setImageIndex(idx)}
                          className={cn(
                            "evidence-cards-thumb-btn h-14 w-14 shrink-0 overflow-hidden rounded-input bg-surface-2 transition-all",
                            idx === imageIndex ? "ring-2 ring-accent" : "opacity-70 hover:opacity-100",
                          )}
                        >
                          <img src={image.url} alt="" className="h-full w-full object-cover" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Right (or Centered) Editorial Reading Sheet */}
              <div
                className={cn(
                  "evidence-detail-reader-sheet rounded-panel px-6 py-6 md:px-8 md:py-7",
                  images.length === 0 && "mx-auto w-full max-w-3xl",
                )}
              >
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-ui font-semibold text-accent">
                      {activeStyle?.label ?? "循证正文"}
                    </span>
                    {activeStyle?.markdown && (
                      <span className="font-mono text-caption text-text-3">
                        · 约 {activeStyle.markdown.length} 字
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-caption text-text-3">EviMed · Verified</span>
                </div>

                {activeStyle && activeStyle.tags.length > 0 && (
                  <div className="mb-4 flex flex-wrap gap-1.5" aria-label="推荐话题标签">
                    {activeStyle.tags.map((tag) => (
                      <Tag key={tag} tone="accent">
                        #{tag}
                      </Tag>
                    ))}
                  </div>
                )}

                {activeStyle?.markdown ? (
                  <MarkdownViewer variant="document" renderLink={renderSourceLink}>{activeStyle.markdown}</MarkdownViewer>
                ) : (
                  <EmptyState
                    icon={FileText}
                    title={`暂无${activeStyle?.label ?? "当前风格"}正文`}
                    reason="可以切换到其他平台风格查看已生成的证据卡片内容。"
                  />
                )}
              </div>
            </div>
          )}
        </div>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      {overlay && (typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay)}

      {regenOpen && card && (
        <RegenerateCardDialog
          cardId={card.id}
          cardTitle={title}
          onClose={() => setRegenOpen(false)}
          onSuccess={() => {
            setRegenOpen(false);
            toast.success("改进建议已提交，卡片正在重新生成");
            onRegenerated?.(card.id);
          }}
        />
      )}
    </>
  );
}

function RegenerateCardDialog({
  cardId,
  cardTitle,
  onClose,
  onSuccess,
}: {
  cardId: string;
  cardTitle: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const formId = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [selectedReasons, setSelectedReasons] = useState<string[]>([]);
  const [focusText, setFocusText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const combinedSuggestion = useMemo(() => {
    const parts: string[] = [];
    if (selectedReasons.length > 0) parts.push(`关注问题：${selectedReasons.join("、")}`);
    if (focusText.trim()) parts.push(focusText.trim());
    return parts.join("；").slice(0, 300);
  }, [selectedReasons, focusText]);

  const toggleReason = (reason: string) => {
    setSelectedReasons((prev) =>
      prev.includes(reason) ? prev.filter((item) => item !== reason) : [...prev, reason],
    );
  };

  const handleSubmit = async () => {
    if (!combinedSuggestion) {
      setError("请至少勾选一项改进原因，或填写具体优化方向（1–300 字）。");
      textRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await regenerateEvidenceCard(cardId, combinedSuggestion);
      onSuccess();
    } catch (err) {
      setError(webErrorMessage(err, { fallback: "重新生成提交失败，请重试。" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      title="重新生成证据卡片"
      busy={busy}
      dirty={selectedReasons.length > 0 || focusText.trim().length > 0}
      onClose={onClose}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button loading={busy} onClick={() => void handleSubmit()}>
            提交并重新生成
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <p className="text-ui text-text-2">
          针对“<span className="font-semibold text-text">{cardTitle}</span>”提供调整方向，系统将基于原循证线索重新生成卡片。
        </p>

        <div className="space-y-2">
          <div className="text-ui font-semibold text-text-2">常见优化方向（可多选）</div>
          <div className="grid grid-cols-2 gap-2">
            {REGEN_REASONS.map((reason) => (
              <Checkbox
                key={reason}
                label={reason}
                checked={selectedReasons.includes(reason)}
                disabled={busy}
                onChange={() => toggleReason(reason)}
              />
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={formId} className="block text-ui font-semibold text-text-2">
            具体修改建议（最多 300 字）
          </label>
          <Textarea
            ref={textRef}
            id={formId}
            rows={4}
            maxLength={300}
            value={focusText}
            disabled={busy}
            onChange={(event) => setFocusText(event.target.value)}
            placeholder="例如：重点补充 2024 年最新指南推荐等级，并突出用药禁忌人群与不良反应。"
          />
          <div className="flex justify-between text-caption text-text-3">
            <span>合并提交内容将控制在 300 字以内</span>
            <span>{combinedSuggestion.length} / 300</span>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-ui text-error">
            {error}
          </p>
        )}
      </div>
    </FormDialog>
  );
}
