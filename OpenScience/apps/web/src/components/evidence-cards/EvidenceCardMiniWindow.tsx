import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Layers, Maximize2, X } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { cn } from "@/lib/cn";
import { useEvidenceCardTasksStore } from "@/lib/evidenceCardTasksStore";

const POLL_INTERVAL_MS = 10_000;

/**
 * Draggable floating mini-window shown on non-studio routes whenever background
 * evidence-card generation tasks are actively running.
 */
export function EvidenceCardMiniWindow() {
  const location = useLocation();
  const navigate = useNavigate();
  const runningTasks = useEvidenceCardTasksStore((state) => state.runningTasks);
  const dismissed = useEvidenceCardTasksStore((state) => state.miniWindowDismissed);
  const activeMiniTaskId = useEvidenceCardTasksStore((state) => state.activeMiniTaskId);
  const unavailable = useEvidenceCardTasksStore((state) => state.unavailable);
  const refreshTasks = useEvidenceCardTasksStore((state) => state.refreshTasks);
  const dismissMiniWindow = useEvidenceCardTasksStore((state) => state.dismissMiniWindow);
  const setActiveMiniTask = useEvidenceCardTasksStore((state) => state.setActiveMiniTask);

  const onCardsRoute = location.pathname.startsWith("/app/evidence-cards");
  const visible = !onCardsRoute && !dismissed && runningTasks.length > 0;

  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragState = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);

  // Periodically check active tasks while running tasks exist so the mini-window stays in sync.
  useEffect(() => {
    if (onCardsRoute || unavailable || runningTasks.length === 0) return;
    const timer = window.setInterval(() => {
      void refreshTasks();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [onCardsRoute, unavailable, runningTasks.length, refreshTasks]);

  if (!visible) return null;

  const activeTask = runningTasks.find((task) => task.taskId === activeMiniTaskId) ?? runningTasks[0];
  if (!activeTask) return null;

  const openTask = () => {
    navigate(`/app/evidence-cards/${encodeURIComponent(activeTask.taskId)}`, {
      state: { keyword: activeTask.title || activeTask.keyword },
    });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    dragState.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState.current) return;
    const dx = event.clientX - dragState.current.startX;
    const dy = event.clientY - dragState.current.startY;
    setOffset({ x: dragState.current.baseX + dx, y: dragState.current.baseY + dy });
  };

  const handlePointerUp = () => {
    dragState.current = null;
  };

  return (
    <aside
      data-evidence-card-mini-window=""
      aria-label="证据卡片后台生成任务"
      style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
      className="fixed bottom-5 right-5 z-sticky w-80 overflow-hidden rounded-panel border border-border shadow-e3"
    >
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={openTask}
        className="flex cursor-grab items-center justify-between gap-2 border-b border-border px-3.5 py-2.5 active:cursor-grabbing"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="evidence-cards-live-dot shrink-0" aria-hidden="true" />
          <Layers size={16} className="shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-ui font-semibold text-text">
            证据卡片制作中（{runningTasks.length}）
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton icon={Maximize2} label="展开任务详情" size="sm" onClick={openTask} />
          <IconButton icon={X} label="收起悬浮窗" size="sm" onClick={dismissMiniWindow} />
        </div>
      </div>

      {runningTasks.length > 1 && (
        <div className="flex gap-1 overflow-x-auto border-b border-border px-2.5 py-1.5">
          {runningTasks.map((task) => {
            const active = task.taskId === activeTask.taskId;
            return (
              <button
                key={task.taskId}
                type="button"
                onClick={() => setActiveMiniTask(task.taskId)}
                className={cn(
                  "max-w-36 truncate rounded-full px-2.5 py-1 text-caption transition-colors",
                  active
                    ? "bg-accent font-semibold text-white"
                    : "text-text-2 hover:bg-surface-2 hover:text-text",
                )}
              >
                {task.title || task.taskId}
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-2 px-3.5 py-3">
        <p className="break-words text-ui font-semibold text-text">
          {activeTask.title || "证据卡片生成任务"}
        </p>
        <div className="flex items-center justify-between gap-2 text-caption text-text-3">
          <span>
            {activeTask.cardCount !== null
              ? `已生成 ${activeTask.cardCount} 张卡片`
              : "正在持续挖掘循证线索"}
          </span>
          <button
            type="button"
            onClick={openTask}
            className="font-semibold text-accent hover:underline"
          >
            查看进度
          </button>
        </div>
      </div>
    </aside>
  );
}
