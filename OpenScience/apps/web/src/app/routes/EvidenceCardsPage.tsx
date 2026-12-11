import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from "react-router";
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ClipboardCheck,
  Layers,
  Play,
  RefreshCw,
  Search,
  Square,
  X,
} from "lucide-react";
import { PageShell } from "@/components/layout/PageShell";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { IconButton } from "@/components/ui/IconButton";
import { Note } from "@/components/ui/Note";
import { EvidenceFactory } from "@/components/evidence-zone/EvidenceFactory";
import { EvidenceCardClueDrawer } from "@/components/evidence-cards/EvidenceCardClueDrawer";
import { EvidenceCardPreviewDrawer } from "@/components/evidence-cards/EvidenceCardPreviewDrawer";
import { EvidenceCardForgeStage } from "@/components/evidence-cards/EvidenceCardForgeStage";
import { cn } from "@/lib/cn";
import { webErrorMessage } from "@/lib/apiClient";
import { toast } from "@/lib/toast";
import { useEvidenceCardTasksStore } from "@/lib/evidenceCardTasksStore";
import { peekEvidenceCardReturn } from "@/lib/evidenceCardReturnCache";
import { subscribeSessionBoundary } from "@/lib/sessionLifecycle";
import {
  buildEvidenceCardControlPanels,
  createEvidenceCardTask,
  getEvidenceCardList,
  getEvidenceCardTaskStatus,
  getEvidenceCardTaskTrace,
  getStopVerificationDecision,
  mergeEvidenceCardTasks,
  stopEvidenceCardTask,
  type EvidenceCardEvent,
  type EvidenceCardSummary,
  type EvidenceCardTaskItem,
  type EvidenceCardTaskStatus,
} from "@/lib/evimedEvidenceCardsClient";

const EXAMPLE_TOPICS = [
  "高血压治疗方案",
  "速效救心丸",
  "二甲双胍临床应用",
  "房颤抗凝策略",
] as const;

const POLL_INTERVAL_MS = 2_400;
const STOP_VERIFY_DELAY_MS = 1_500;
const MAX_STOP_VERIFY_ATTEMPTS = 8;

type TaskReturnSnapshot = { taskId: string; status: EvidenceCardTaskStatus; events: EvidenceCardEvent[]; cards: EvidenceCardSummary[]; cardsLoaded: boolean; lastUpdated: Date | null };
let taskReturn: TaskReturnSnapshot | null = null;
subscribeSessionBoundary(() => { taskReturn = null; });

function formatClock(date: Date | null): string {
  if (!date) return "";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

/**
 * Evidence Card Studio — unified full-width Porcelain Glass Laminator,
 * 3D Card Stack, 7-platform preview, and pending-review workbench.
 */
export function EvidenceCardsPage() {
  const { taskId } = useParams<{ taskId?: string }>();
  if (taskId) {
    return <EvidenceCardTaskView key={taskId} taskId={taskId} />;
  }
  return <EvidenceCardLandingView />;
}

function EvidenceCardLandingView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") === "review" ? "review" : "create";

  const runningTasks = useEvidenceCardTasksStore((state) => state.runningTasks);
  const finishedTasks = useEvidenceCardTasksStore((state) => state.finishedTasks);
  const pendingStopIds = useEvidenceCardTasksStore((state) => state.pendingStopIds);
  const refreshTasks = useEvidenceCardTasksStore((state) => state.refreshTasks);
  const registerTask = useEvidenceCardTasksStore((state) => state.registerTask);
  const setStopPending = useEvidenceCardTasksStore((state) => state.setStopPending);

  const [keyword, setKeyword] = useState("");
  const [composerPulse, setComposerPulse] = useState(false);
  const [prismPulse, setPrismPulse] = useState(0);
  const [launchingTopic, setLaunchingTopic] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitNotice, setSubmitNotice] = useState("");
  const [stopCandidate, setStopCandidate] = useState<EvidenceCardTaskItem | null>(null);
  const [stoppingTaskId, setStoppingTaskId] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const pulseTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
  }, []);

  const triggerComposerPulse = () => {
    setComposerPulse(true);
    setPrismPulse((n) => n + 1);
    if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setComposerPulse(false), 650);
  };

  const allLandingTasks = useMemo(
    () => mergeEvidenceCardTasks(runningTasks, finishedTasks),
    [runningTasks, finishedTasks],
  );

  useEffect(() => {
    if (activeTab !== "create") return;
    void refreshTasks();
  }, [activeTab, refreshTasks]);

  const setTab = (next: "create" | "review") => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === "review") nextParams.set("tab", "review");
    else nextParams.delete("tab");
    setSearchParams(nextParams, { replace: true });
  };

  const handleSubmit = async (rawKeyword?: string) => {
    const text = (rawKeyword ?? keyword).trim();
    if (!text) {
      setSubmitError("请输入医学主题、疾病、药物或指南关键词。");
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setLaunchingTopic(text);
    setSubmitError("");
    setSubmitNotice("");
    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const minWarpDelay = reducedMotion ? 0 : 380;
    const startedAt = Date.now();
    try {
      const submission = await createEvidenceCardTask(text);
      if (submission.result === "cancelling") {
        setLaunchingTopic("");
        setSubmitNotice(submission.message || "相同主题任务正在结束中，请稍后再试。");
        void refreshTasks();
        return;
      }
      const remainingWarp = Math.max(0, minWarpDelay - (Date.now() - startedAt));
      if (remainingWarp > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, remainingWarp));
      }
      const resolvedKeyword = submission.keyword || text;
      registerTask({
        taskId: submission.taskId,
        keyword: resolvedKeyword,
        status: submission.status || "running",
      });
      if (submission.result === "duplicate" || submission.result === "reused") {
        toast.success(submission.message || "已定位到该主题的制作任务");
      } else {
        toast.success("已启动证据卡片制作任务");
      }
      navigate(`/app/evidence-cards/${encodeURIComponent(submission.taskId)}`, {
        state: { keyword: resolvedKeyword, justLaunched: true },
      });
    } catch (err) {
      setLaunchingTopic("");
      setSubmitError(webErrorMessage(err, { fallback: "启动证据卡片制作失败，请稍后重试。" }));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmStop = async () => {
    if (!stopCandidate) return;
    const targetId = stopCandidate.taskId;
    setStoppingTaskId(targetId);
    try {
      await stopEvidenceCardTask(targetId);
      setStopPending(targetId, true);
      setStopCandidate(null);
      toast.success("已发送停止请求，正在等待任务安全收尾");
      void refreshTasks();
    } catch (err) {
      toast.error(webErrorMessage(err, { fallback: "结束任务失败，请重试。" }));
    } finally {
      setStoppingTaskId("");
    }
  };

  return (
    <div data-evidence-cards-canvas="" className="h-full overflow-y-auto">
      <PageShell
        title="证据卡片工作台"
        meta={activeTab === "create" ? "EviMed 循证线索挖掘 · 7 平台智能成卡" : "证据工厂审核工作台"}
        width="wide"
        fullWidthStickyChrome
        actions={(
          <div role="tablist" aria-label="工作台视图切换" className="evidence-cards-mode-tray inline-flex items-center gap-1 rounded-full p-1">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "create"}
              onClick={() => setTab("create")}
              className={cn(
                "inline-flex min-h-sm items-center gap-1.5 rounded-full px-3.5 py-1 text-caption transition-colors",
                activeTab === "create"
                  ? "bg-accent font-semibold text-white shadow-e1"
                  : "font-normal text-text-2 hover:text-text",
              )}
            >
              <Layers size={16} aria-hidden="true" />
              <span>卡片制作</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "review"}
              onClick={() => setTab("review")}
              className={cn(
                "inline-flex min-h-sm items-center gap-1.5 rounded-full px-3.5 py-1 text-caption transition-colors",
                activeTab === "review"
                  ? "bg-accent font-semibold text-white shadow-e1"
                  : "font-normal text-text-2 hover:text-text",
              )}
            >
              <ClipboardCheck size={16} aria-hidden="true" />
              <span>待审核卡片</span>
            </button>
          </div>
        )}
      >
        {activeTab === "review" ? (
          <div className="evidence-cards-glass-panel p-5">
            <EvidenceFactory />
          </div>
        ) : (
          <div className="pb-4">
            <EvidenceCardForgeStage
              mode="landing"
              topic={keyword}
              pulseSignal={prismPulse}
              launchingTopic={launchingTopic}
              active={submitting || runningTasks.length > 0}
              tasks={allLandingTasks}
              exampleTopics={EXAMPLE_TOPICS}
              stoppingTaskId={stoppingTaskId}
              pendingStopIds={pendingStopIds}
              onRefreshTasks={() => void refreshTasks()}
              onRequestStopTask={(task) => setStopCandidate(task)}
              onSelectTopic={(topic) => {
                setKeyword(topic);
                setSubmitError("");
                triggerComposerPulse();
                inputRef.current?.focus();
              }}
              onOpenTask={(task) => {
                navigate(`/app/evidence-cards/${encodeURIComponent(task.taskId)}`, {
                  state: { keyword: task.title || task.keyword },
                });
              }}
              composerSlot={(
                <section aria-label="创建证据卡片任务" className="space-y-2.5">
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleSubmit();
                    }}
                    data-pulse={composerPulse ? "true" : undefined}
                    data-busy={submitting ? "true" : undefined}
                    className="evidence-vault-dock-composer flex flex-col gap-2 rounded-full p-1.5 sm:flex-row sm:items-center"
                  >
                    <div className="relative flex min-w-0 flex-1 items-center">
                      <Search size={16} className="pointer-events-none absolute left-3.5 text-accent" aria-hidden="true" />
                      <input
                        ref={inputRef}
                        type="text"
                        value={keyword}
                        disabled={submitting}
                        onChange={(event) => {
                          setKeyword(event.target.value);
                          if (submitError) setSubmitError("");
                        }}
                        placeholder="输入医学主题，例如：高血压治疗方案、司美格鲁肽心血管获益..."
                        aria-label="证据卡片制作主题"
                        className="evidence-vault-dock-input h-control w-full bg-transparent pl-10 pr-8 text-ui text-white focus:outline-none"
                      />
                      {keyword && !submitting && (
                        <div className="absolute right-1">
                          <IconButton icon={X} label="清空主题" size="sm" className="text-white" onClick={() => setKeyword("")} />
                        </div>
                      )}
                    </div>
                    <Button
                      type="submit"
                      loading={submitting}
                      className="evidence-cards-submit-btn group shrink-0 rounded-full px-5"
                    >
                      <span>开始制作</span>
                      <ArrowRight size={16} className="transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
                    </Button>
                  </form>

                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <span className="text-caption text-text-3">推荐方向：</span>
                    {EXAMPLE_TOPICS.map((topic) => (
                      <button
                        key={topic}
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setKeyword(topic);
                          setSubmitError("");
                          triggerComposerPulse();
                          inputRef.current?.focus();
                        }}
                        className="evidence-vault-dock-pill rounded-full px-3 py-0.5 text-caption text-text-2 transition-all disabled:opacity-50"
                      >
                        {topic}
                      </button>
                    ))}
                  </div>

                  {submitError && (
                    <p role="alert" className="text-center text-caption text-error">{submitError}</p>
                  )}
                  {submitNotice && (
                    <p role="status" className="text-center text-caption text-text-2">{submitNotice}</p>
                  )}
                </section>
              )}
            />
          </div>
        )}
      </PageShell>

      {stopCandidate && (
        <ConfirmDialog
          title="结束当前生成任务？"
          subject={stopCandidate.title || stopCandidate.taskId}
          consequences="任务将停止继续生成新的证据卡片，已生成的卡片会保留。"
          recovery="后续可在任务详情中点击“继续生成”恢复制作。"
          confirmLabel="确认结束"
          busy={stoppingTaskId === stopCandidate.taskId}
          onConfirm={() => void handleConfirmStop()}
          onCancel={() => setStopCandidate(null)}
        />
      )}
    </div>
  );
}

function EvidenceCardTaskView({ taskId }: { taskId: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const arrival = useNavigationType();
  const [restored] = useState(() => arrival === "POP" && taskReturn?.taskId === taskId && peekEvidenceCardReturn(taskId) ? taskReturn : null);
  const [returnCard] = useState(() => restored ? peekEvidenceCardReturn(taskId)?.card ?? null : null);
  useEffect(() => { if (restored && taskReturn === restored) taskReturn = null; }, [restored]);
  const navState = location.state as { keyword?: string; justLaunched?: boolean } | null;
  const stateKeyword = navState?.keyword ?? "";
  const justLaunched = Boolean(navState?.justLaunched);

  const runningTasks = useEvidenceCardTasksStore((state) => state.runningTasks);
  const finishedTasks = useEvidenceCardTasksStore((state) => state.finishedTasks);
  const pendingStopIds = useEvidenceCardTasksStore((state) => state.pendingStopIds);
  const titleFor = useEvidenceCardTasksStore((state) => state.titleFor);
  const rememberTitle = useEvidenceCardTasksStore((state) => state.rememberTitle);
  const refreshTasks = useEvidenceCardTasksStore((state) => state.refreshTasks);
  const registerTask = useEvidenceCardTasksStore((state) => state.registerTask);
  const setStopPending = useEvidenceCardTasksStore((state) => state.setStopPending);

  const [status, setStatus] = useState<EvidenceCardTaskStatus>(restored?.status ?? {
    status: "loading",
    finished: false,
    statusText: "正在同步任务状态",
    hint: "",
    canContinue: null,
    cardCount: null,
    taskName: stateKeyword,
    progress: { total: null, done: null, processing: null, pending: null, abandoned: null, percent: null },
  });
  const [events, setEvents] = useState<EvidenceCardEvent[]>(restored?.events ?? []);
  const [cards, setCards] = useState<EvidenceCardSummary[]>(restored?.cards ?? []);
  const [cardsLoaded, setCardsLoaded] = useState(restored?.cardsLoaded ?? false);
  const [pollError, setPollError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(restored?.lastUpdated ?? null);
  const [clueDrawerOpen, setClueDrawerOpen] = useState(false);
  const [selectedCard, setSelectedCard] = useState<EvidenceCardSummary | null>(returnCard);
  const [selectedCardOrigin, setSelectedCardOrigin] = useState<DOMRect | null>(null);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState("");
  const [pollEpoch, setPollEpoch] = useState(0);
  const [freshCardIds, setFreshCardIds] = useState<string[]>([]);
  const [insertingCardId, setInsertingCardId] = useState("");

  const prevCardCountRef = useRef<number | null>(null);
  const knownCardIdsRef = useRef<Set<string>>(new Set());
  const settledAfterFinishRef = useRef(0);
  const switcherRef = useRef<HTMLDivElement>(null);
  const stopVerifyTimerRef = useRef<number | null>(null);
  const insertTimerRef = useRef<number | null>(null);

  const isStopPending = pendingStopIds.includes(taskId);

  useEffect(() => {
    if (stateKeyword) rememberTitle(taskId, stateKeyword);
  }, [taskId, stateKeyword, rememberTitle]);

  useEffect(() => {
    void refreshTasks();
  }, [refreshTasks]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSwitcherOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [switcherOpen]);

  useEffect(() => () => {
    if (stopVerifyTimerRef.current !== null) {
      window.clearTimeout(stopVerifyTimerRef.current);
    }
    if (insertTimerRef.current !== null) {
      window.clearTimeout(insertTimerRef.current);
    }
  }, []);

  // Poll task-status, trace-task, and list-task concurrently every 2.4s until settled.
  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;
    const controller = new AbortController();
    settledAfterFinishRef.current = 0;

    const pollOnce = async () => {
      try {
        const [statusRes, traceRes, cardsRes] = await Promise.allSettled([
          getEvidenceCardTaskStatus(taskId, controller.signal),
          getEvidenceCardTaskTrace(taskId, controller.signal),
          getEvidenceCardList(taskId, controller.signal),
        ]);
        if (cancelled) return;

        let nextFinished = false;
        let expectedCardCount: number | null = null;
        let fetchedCardCount = 0;
        let anySuccess = false;

        if (statusRes.status === "fulfilled") {
          anySuccess = true;
          const nextStatus = statusRes.value;
          nextFinished = nextStatus.finished;
          expectedCardCount = nextStatus.cardCount;
          setStatus(nextStatus);
          if (nextStatus.taskName) rememberTitle(taskId, nextStatus.taskName);
          if (nextStatus.finished) {
            setStopPending(taskId, false);
          }
        }

        if (traceRes.status === "fulfilled") {
          anySuccess = true;
          setEvents(traceRes.value.events);
          if (traceRes.value.taskName) rememberTitle(taskId, traceRes.value.taskName);
        }

        if (cardsRes.status === "fulfilled") {
          anySuccess = true;
          const nextCards = cardsRes.value;
          fetchedCardCount = nextCards.length;
          setCards(nextCards);
          setCardsLoaded(true);

          const prevCount = prevCardCountRef.current;
          const newlyAdded = nextCards
            .filter((item) => !knownCardIdsRef.current.has(item.id))
            .map((item) => item.id);
          for (const item of nextCards) knownCardIdsRef.current.add(item.id);
          // Only trigger live insert animation for cards generated AFTER initial history hydration
          if (prevCount !== null && newlyAdded.length > 0) {
            const latestNewId = newlyAdded[newlyAdded.length - 1];
            setFreshCardIds((prev) => Array.from(new Set([...prev, ...newlyAdded])));
            setInsertingCardId(latestNewId);
            if (insertTimerRef.current !== null) window.clearTimeout(insertTimerRef.current);
            insertTimerRef.current = window.setTimeout(() => setInsertingCardId(""), 1_100);
          }

          prevCardCountRef.current = nextCards.length;
        }

        if (anySuccess) {
          setPollError("");
          setLastUpdated(new Date());
        } else {
          setCardsLoaded(true);
          const firstError = statusRes.status === "rejected"
            ? statusRes.reason
            : cardsRes.status === "rejected"
              ? cardsRes.reason
              : traceRes.status === "rejected"
                ? traceRes.reason
                : null;
          setPollError(webErrorMessage(firstError, { fallback: "任务进度同步失败，请稍后重试。" }));
        }

        const countsSynced = expectedCardCount === null || fetchedCardCount >= expectedCardCount;
        if (nextFinished) {
          settledAfterFinishRef.current += 1;
          void refreshTasks();
          if (countsSynced || settledAfterFinishRef.current >= 2) {
            return;
          }
        }
      } catch (err) {
        if (!cancelled) {
          setPollError(webErrorMessage(err, { fallback: "任务进度同步失败，请重试。" }));
        }
      }

      if (!cancelled) {
        timerId = window.setTimeout(() => void pollOnce(), POLL_INTERVAL_MS);
      }
    };

    void pollOnce();
    return () => {
      cancelled = true;
      controller.abort();
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [taskId, pollEpoch, rememberTitle, refreshTasks, setStopPending]);

  const verifyStopLoop = useCallback((attempt: number, missingCount = 0) => {
    stopVerifyTimerRef.current = window.setTimeout(() => {
      void (async () => {
        const running = await refreshTasks();
        const decision = getStopVerificationDecision({
          taskId,
          tasks: running,
          attempt,
          missingCount,
          maxAttempts: MAX_STOP_VERIFY_ATTEMPTS,
        });
        if (decision.state === "resolved") {
          setStopPending(taskId, false);
          setPollEpoch((n) => n + 1);
          toast.success("任务已停止生成");
        } else if (decision.state === "retry") {
          verifyStopLoop(decision.nextAttempt, decision.nextMissingCount);
        } else {
          toast.success("正在处理停止请求，可稍后刷新确认");
        }
      })();
    }, STOP_VERIFY_DELAY_MS);
  }, [taskId, refreshTasks, setStopPending]);

  const handleConfirmStop = async () => {
    setStopping(true);
    try {
      await stopEvidenceCardTask(taskId);
      setStopPending(taskId, true);
      setStopDialogOpen(false);
      setStatus((prev) => ({
        ...prev,
        status: "stopping",
        statusText: "正在停止生成",
        hint: "已发送停止指令，正在等待当前卡片安全收尾。",
      }));
      toast.success("已发送停止请求");
      verifyStopLoop(0, 0);
    } catch (err) {
      toast.error(webErrorMessage(err, { fallback: "结束任务失败，请重试。" }));
    } finally {
      setStopping(false);
    }
  };

  const handleContinue = async () => {
    const cleanTitle = displayTitle || taskId;
    setContinuing(true);
    try {
      const submission = await createEvidenceCardTask(cleanTitle, { task_id: taskId });
      if (submission.result === "cancelling") {
        toast.success(submission.message || "任务正在停止收尾，请稍后再试");
        return;
      }
      setStopPending(taskId, false);
      registerTask({
        taskId: submission.taskId || taskId,
        keyword: submission.keyword || cleanTitle,
        status: submission.status || "running",
      });
      toast.success("已继续生成证据卡片");
      if (submission.taskId && submission.taskId !== taskId) {
        navigate(`/app/evidence-cards/${encodeURIComponent(submission.taskId)}`, {
          state: { keyword: submission.keyword || cleanTitle },
        });
      } else {
        setPollEpoch((n) => n + 1);
      }
    } catch (err) {
      toast.error(webErrorMessage(err, { fallback: "继续生成失败，请重试。" }));
    } finally {
      setContinuing(false);
    }
  };

  const displayTitle = titleFor(taskId, status.taskName || stateKeyword || "证据卡片制作任务");
  const controlPanels = useMemo(() => buildEvidenceCardControlPanels(events), [events]);
  const cluePanel = controlPanels[0];

  const effectiveLifecycle = isStopPending && !status.finished ? "stopping" : status.status;
  const isRunning = !status.finished
    && effectiveLifecycle !== "loading"
    && effectiveLifecycle !== "stopped"
    && effectiveLifecycle !== "failed";
  const canStop = isRunning && effectiveLifecycle !== "stopping";
  const canContinue = status.finished && status.canContinue !== false && !isStopPending;

  const allSwitchableTasks = useMemo(() => {
    const merged = mergeEvidenceCardTasks(runningTasks, finishedTasks);
    const clean = switcherQuery.trim().toLowerCase();
    if (!clean) return merged;
    return merged.filter((item) =>
      `${item.title} ${item.keyword} ${item.taskId}`.toLowerCase().includes(clean),
    );
  }, [runningTasks, finishedTasks, switcherQuery]);

  const totalTasksCount = runningTasks.length + finishedTasks.length;

  return (
    <div data-evidence-cards-canvas="" className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-3 px-4 py-3 md:px-6">
        {pollError && (
          <Note
            tone="warn"
            action={<Button variant="text" size="sm" onClick={() => setPollEpoch((n) => n + 1)}>重试</Button>}
          >
            {pollError}
          </Note>
        )}

        {/* Unified Immersive EviMed Workbench — all task controls integrated directly into the HUD bar */}
        <EvidenceCardForgeStage
          mode="task"
          immersive
          topic={displayTitle}
          metaText={lastUpdated ? `更新于 ${formatClock(lastUpdated)}` : "实时同步中"}
          active={isRunning}
          cardsLoading={!cardsLoaded}
          arrivalFlash={justLaunched}
          progressPercent={status.progress.percent}
          statusHint={status.hint || cluePanel.activity}
          events={events}
          cards={cards}
          freshCardIds={freshCardIds}
          insertingCardId={insertingCardId}
          onSelectCard={(card, originRect) => {
            setSelectedCardOrigin(originRect ?? null);
            setSelectedCard(card);
          }}
          onOpenClues={() => setClueDrawerOpen(true)}
          backSlot={(
            <Link
              to="/app/evidence-cards"
              className="evidence-vault-hud-btn inline-flex min-h-sm shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-ui font-semibold text-text-2 transition-all hover:text-white"
            >
              <ChevronLeft size={16} aria-hidden="true" />
              <span>工作台</span>
            </Link>
          )}
          headerActionsSlot={(
            <div className="flex flex-wrap items-center gap-2">
              <div ref={switcherRef} className="relative">
                <button
                  type="button"
                  onClick={() => setSwitcherOpen((open) => !open)}
                  aria-expanded={switcherOpen}
                  aria-haspopup="listbox"
                  className="evidence-vault-hud-btn inline-flex min-h-sm items-center gap-1.5 rounded-full px-3 py-1 text-ui font-semibold text-text-2 transition-all hover:text-white"
                >
                  <span>任务（{totalTasksCount || 1}）</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
                {switcherOpen && (
                  <div className="evidence-vault-popover absolute right-0 top-full z-popover mt-2 w-80 overflow-hidden rounded-panel shadow-e3">
                    <div className="border-b border-white/10 p-2.5">
                      <div className="relative flex items-center">
                        <Search size={16} className="pointer-events-none absolute left-2.5 text-text-3" aria-hidden="true" />
                        <input
                          type="search"
                          value={switcherQuery}
                          onChange={(event) => setSwitcherQuery(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape" || !switcherQuery || event.nativeEvent.isComposing) return;
                            event.preventDefault(); event.stopPropagation(); setSwitcherQuery("");
                          }}
                          placeholder="搜索历史或进行中任务"
                          aria-label="搜索任务"
                          className="evidence-vault-popover-search h-sm w-full rounded-input pl-8 pr-9 text-caption focus:outline-none"
                        />
                        {switcherQuery && (
                          <div className="absolute right-1">
                            <IconButton icon={X} label="清除搜索" size="sm" className="text-white" onClick={() => setSwitcherQuery("")} />
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="max-h-72 overflow-y-auto p-1.5" role="listbox" aria-label="切换任务">
                      {allSwitchableTasks.length === 0 ? (
                        <p className="px-3 py-4 text-center text-caption text-text-3">没有匹配的任务记录</p>
                      ) : (
                        allSwitchableTasks.map((item) => {
                          const current = item.taskId === taskId;
                          return (
                            <button
                              key={item.taskId}
                              type="button"
                              role="option"
                              aria-selected={current}
                              onClick={() => {
                                setSwitcherOpen(false);
                                if (!current) {
                                  navigate(`/app/evidence-cards/${encodeURIComponent(item.taskId)}`, {
                                    state: { keyword: item.title || item.keyword },
                                  });
                                }
                              }}
                              className="evidence-vault-popover-item flex w-full items-center justify-between gap-2 rounded-input px-2.5 py-2 text-left"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-ui font-semibold">
                                  {item.title || item.taskId}
                                </div>
                                <div className="truncate text-caption text-text-3">
                                  {item.group === "running" ? "进行中" : "已结束"}
                                  {item.cardCount !== null ? ` · ${item.cardCount} 张卡片` : ""}
                                </div>
                              </div>
                              {item.group === "running" && (
                                <span className="evidence-cards-live-dot shrink-0" aria-hidden="true" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {canStop && (
                <button
                  type="button"
                  disabled={stopping}
                  onClick={() => setStopDialogOpen(true)}
                  className="evidence-vault-hud-btn-danger inline-flex min-h-sm items-center gap-1.5 rounded-full px-3 py-1 text-ui font-semibold transition-all disabled:opacity-50"
                >
                  <Square size={16} aria-hidden="true" />
                  <span>结束生成</span>
                </button>
              )}

              {canContinue && (
                <button
                  type="button"
                  disabled={continuing}
                  onClick={() => void handleContinue()}
                  className="evidence-vault-hud-btn-primary inline-flex min-h-sm items-center gap-1.5 rounded-full px-3.5 py-1 text-ui font-semibold text-white transition-all disabled:opacity-50"
                >
                  <Play size={16} aria-hidden="true" />
                  <span>继续生成</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setPollEpoch((n) => n + 1)}
                className="evidence-vault-hud-btn inline-flex min-h-sm items-center gap-1.5 rounded-full px-3 py-1 text-ui font-semibold text-text-2 transition-all hover:text-white"
              >
                <RefreshCw size={16} aria-hidden="true" />
                <span>刷新</span>
              </button>
            </div>
          )}
        />
      </div>

      <EvidenceCardClueDrawer
        open={clueDrawerOpen}
        onClose={() => setClueDrawerOpen(false)}
        events={events}
        statusText={status.statusText}
        active={isRunning}
      />

      <EvidenceCardPreviewDrawer
        taskId={taskId}
        restoreOnReturn={Boolean(returnCard)}
        onSourceNavigate={() => { taskReturn = { taskId, status, events, cards, cardsLoaded, lastUpdated }; }}
        card={selectedCard}
        originRect={selectedCardOrigin}
        cards={cards}
        onSelectCard={(nextCard) => setSelectedCard(nextCard)}
        onClose={() => {
          setSelectedCard(null);
          setSelectedCardOrigin(null);
        }}
        onRegenerated={() => setPollEpoch((n) => n + 1)}
      />

      {stopDialogOpen && (
        <ConfirmDialog
          title="结束当前生成任务？"
          subject={displayTitle}
          consequences="任务将停止继续生成新的证据卡片，已生成的卡片会完整保留。"
          recovery="停止后可随时点击“继续生成”恢复制作。"
          confirmLabel="确认结束"
          busy={stopping}
          onConfirm={() => void handleConfirmStop()}
          onCancel={() => setStopDialogOpen(false)}
        />
      )}
    </div>
  );
}
