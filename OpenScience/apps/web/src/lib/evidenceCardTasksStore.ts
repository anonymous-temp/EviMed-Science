import { create } from "zustand";
import { webErrorMessage } from "./apiClient";
import { subscribeSessionBoundary } from "./sessionLifecycle";
import {
  getRunningEvidenceCardTasks,
  type EvidenceCardTaskItem,
} from "./evimedEvidenceCardsClient";

const TITLE_STORAGE_PREFIX = "evimed.evidence-card.title:";
const STOP_STORAGE_PREFIX = "evimed.evidence-card.stop:";

function readStoredTitle(taskId: string): string {
  try { return sessionStorage.getItem(`${TITLE_STORAGE_PREFIX}${taskId}`)?.trim() ?? ""; } catch { return ""; }
}

function writeStoredTitle(taskId: string, title: string) {
  try {
    if (title.trim()) sessionStorage.setItem(`${TITLE_STORAGE_PREFIX}${taskId}`, title.trim());
  } catch { /* ignore storage restrictions */ }
}

export function isTaskStopStored(taskId: string): boolean {
  try { return Boolean(taskId && sessionStorage.getItem(`${STOP_STORAGE_PREFIX}${taskId}`)); } catch { return false; }
}

function writeStoredStop(taskId: string, pending: boolean) {
  try {
    if (pending) sessionStorage.setItem(`${STOP_STORAGE_PREFIX}${taskId}`, String(Date.now()));
    else sessionStorage.removeItem(`${STOP_STORAGE_PREFIX}${taskId}`);
  } catch { /* ignore storage restrictions */ }
}

interface EvidenceCardTasksState {
  runningTasks: EvidenceCardTaskItem[];
  finishedTasks: EvidenceCardTaskItem[];
  counts: { running: number; finished: number };
  truncated: boolean;
  loading: boolean;
  loaded: boolean;
  error: string;
  unavailable: boolean;
  titles: Record<string, string>;
  pendingStopIds: string[];
  miniWindowDismissed: boolean;
  activeMiniTaskId: string;
  refreshTasks: () => Promise<EvidenceCardTaskItem[] | null>;
  registerTask: (task: { taskId: string; keyword: string; status?: string; startTime?: string }) => void;
  rememberTitle: (taskId: string, title: string) => void;
  titleFor: (taskId: string, fallback?: string) => string;
  setStopPending: (taskId: string, pending: boolean) => void;
  dismissMiniWindow: () => void;
  setActiveMiniTask: (taskId: string) => void;
  reset: () => void;
}

const initialState = {
  runningTasks: [] as EvidenceCardTaskItem[],
  finishedTasks: [] as EvidenceCardTaskItem[],
  counts: { running: 0, finished: 0 },
  truncated: false,
  loading: false,
  loaded: false,
  error: "",
  unavailable: false,
  titles: {} as Record<string, string>,
  pendingStopIds: [] as string[],
  miniWindowDismissed: false,
  activeMiniTaskId: "",
};

let inFlightRefresh: Promise<EvidenceCardTaskItem[] | null> | null = null;

export const useEvidenceCardTasksStore = create<EvidenceCardTasksState>((set, get) => ({
  ...initialState,
  refreshTasks: async () => {
    if (inFlightRefresh) return inFlightRefresh;
    set({ loading: true });
    inFlightRefresh = (async () => {
      try {
        const list = await getRunningEvidenceCardTasks();
        const prevTitles = get().titles;
        const nextTitles = { ...prevTitles };
        for (const item of [...list.running, ...list.finished]) {
          if (item.keyword) {
            nextTitles[item.taskId] = item.keyword;
            writeStoredTitle(item.taskId, item.keyword);
          } else if (nextTitles[item.taskId]) {
            item.title = nextTitles[item.taskId];
            item.keyword = nextTitles[item.taskId];
          } else {
            const cached = readStoredTitle(item.taskId);
            if (cached) {
              nextTitles[item.taskId] = cached;
              item.title = cached;
              item.keyword = cached;
            }
          }
        }
        const hadRunning = get().runningTasks.length > 0;
        const hasNewRunning = list.running.some(item => !get().runningTasks.some(prev => prev.taskId === item.taskId));
        set({
          runningTasks: list.running,
          finishedTasks: list.finished,
          counts: list.counts,
          truncated: list.truncated,
          loading: false,
          loaded: true,
          error: "",
          unavailable: false,
          titles: nextTitles,
          miniWindowDismissed: hasNewRunning ? false : hadRunning ? get().miniWindowDismissed : false,
          activeMiniTaskId: list.running.some(t => t.taskId === get().activeMiniTaskId)
            ? get().activeMiniTaskId
            : list.running[0]?.taskId ?? "",
        });
        return list.truncated ? null : list.running;
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        const unavailable = code === "evimed_evidence_factory_unavailable";
        set({
          loading: false,
          loaded: true,
          unavailable,
          error: unavailable
            ? "证据卡片生成服务尚未配置（请设置 OPEN_SCIENCE_EVIMED_EVIDENCE_FACTORY_API_BASE_URL）。"
            : webErrorMessage(error, { fallback: "任务列表加载失败，请稍后重试。" }),
        });
        return null;
      } finally {
        inFlightRefresh = null;
      }
    })();
    return inFlightRefresh;
  },
  registerTask: ({ taskId, keyword, status = "running", startTime = new Date().toISOString() }) => {
    const cleanId = taskId.trim();
    if (!cleanId) return;
    const cleanTitle = keyword.trim();
    if (cleanTitle) writeStoredTitle(cleanId, cleanTitle);
    const current = get();
    const exists = current.runningTasks.some(item => item.taskId === cleanId);
    const nextRow: EvidenceCardTaskItem = {
      taskId: cleanId,
      title: cleanTitle || current.titles[cleanId] || "证据卡片生成任务",
      keyword: cleanTitle || current.titles[cleanId] || "",
      status,
      startTime,
      cardCount: null,
      group: "running",
    };
    const nextRunning = exists
      ? current.runningTasks.map(item => item.taskId === cleanId ? { ...item, ...nextRow } : item)
      : [nextRow, ...current.runningTasks];
    const nextFinished = current.finishedTasks.filter(item => item.taskId !== cleanId);
    set({
      runningTasks: nextRunning,
      finishedTasks: nextFinished,
      counts: { running: nextRunning.length, finished: nextFinished.length },
      titles: cleanTitle ? { ...current.titles, [cleanId]: cleanTitle } : current.titles,
      miniWindowDismissed: false,
      activeMiniTaskId: cleanId,
    });
  },
  rememberTitle: (taskId, title) => {
    const cleanId = taskId.trim();
    const cleanTitle = title.trim();
    if (!cleanId || !cleanTitle) return;
    writeStoredTitle(cleanId, cleanTitle);
    if (get().titles[cleanId] === cleanTitle) return;
    set(state => ({ titles: { ...state.titles, [cleanId]: cleanTitle } }));
  },
  titleFor: (taskId, fallback = "证据卡片生成任务") => {
    const cleanId = taskId.trim();
    if (!cleanId) return fallback;
    return get().titles[cleanId] || readStoredTitle(cleanId) || fallback;
  },
  setStopPending: (taskId, pending) => {
    const cleanId = taskId.trim();
    if (!cleanId) return;
    writeStoredStop(cleanId, pending);
    set(state => {
      const next = new Set(state.pendingStopIds);
      if (pending) next.add(cleanId);
      else next.delete(cleanId);
      return { pendingStopIds: [...next] };
    });
  },
  dismissMiniWindow: () => set({ miniWindowDismissed: true }),
  setActiveMiniTask: (taskId) => set({ activeMiniTaskId: taskId }),
  reset: () => {
    inFlightRefresh = null;
    set({ ...initialState });
  },
}));

subscribeSessionBoundary(() => {
  useEvidenceCardTasksStore.getState().reset();
});
