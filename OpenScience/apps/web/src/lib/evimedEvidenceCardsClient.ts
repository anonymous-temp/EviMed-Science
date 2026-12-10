import { productRequest } from "./productClient";

export type EvidenceCardTaskLifecycle =
  | "idle"
  | "loading"
  | "starting"
  | "running"
  | "stopping"
  | "stop-pending"
  | "stopped"
  | "success"
  | "failed"
  | "unknown";

export interface EvidenceCardTaskProgress {
  total: number | null;
  done: number | null;
  processing: number | null;
  pending: number | null;
  abandoned: number | null;
  percent: number | null;
}

export interface EvidenceCardTaskStatus {
  status: EvidenceCardTaskLifecycle;
  finished: boolean;
  statusText: string;
  hint: string;
  canContinue: boolean | null;
  cardCount: number | null;
  taskName: string;
  progress: EvidenceCardTaskProgress;
}

export interface EvidenceCardSubmission {
  result: "success" | "reused" | "duplicate" | "cancelling";
  taskId: string;
  keyword: string;
  status: string;
  message: string;
}

export interface EvidenceCardEvent {
  system: string;
  message: string;
  status: string;
  time: string;
}

export interface EvidenceCardControlPanel {
  key: "clue" | "card";
  title: string;
  activity: string;
  items: EvidenceCardEvent[];
  count: number;
  latest: EvidenceCardEvent | null;
}

export interface EvidenceCardSummary {
  id: string;
  title: string;
  score: number | null;
  createTime: string;
}

export interface EvidenceCardTaskItem {
  taskId: string;
  title: string;
  keyword: string;
  status: string;
  startTime: string;
  cardCount: number | null;
  group: "running" | "finished";
}

export interface EvidenceCardRunningList {
  running: EvidenceCardTaskItem[];
  finished: EvidenceCardTaskItem[];
  counts: { running: number; finished: number };
  truncated: boolean;
}

export interface EvidenceCardDetail extends EvidenceCardSummary {
  cardName: string;
  markdown: string;
  knowledgeMarkdown: string;
  wechat: string;
  xiaohongshu: string;
  baijiahao: string;
  toutiao: string;
  zsxq: string;
  zhihu: string;
  wechat_cover?: string | string[] | null;
  xiaohongshu_cover?: string | string[] | null;
  baijiahao_cover?: string | string[] | null;
  toutiao_cover?: string | string[] | null;
  zsxq_cover?: string | string[] | null;
  zhihu_cover?: string | string[] | null;
  xiaohongshu_img?: string[];
  xiaohongshu_tags?: string[];
  references?: Array<Record<string, unknown>>;
  sourceLinks?: Array<Record<string, unknown>>;
  raw: Record<string, unknown>;
}

export interface GeneratedCardImage {
  url: string;
  kind: "cover" | "page";
}

export interface GeneratedCardStyle {
  key: "evimed" | "wechat" | "xiaohongshu" | "baijiahao" | "toutiao" | "zsxq" | "zhihu";
  label: string;
  markdown: string;
  images: GeneratedCardImage[];
  tags: string[];
  available: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const compactText = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();

const parseCount = (value: unknown): number | null => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (String(value).trim() === "") return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
};

const TERMINAL_STATUSES = new Set(["completed", "success", "failed", "failure", "error", "cancelled", "canceled", "stopped"]);
const ACTIVE_STATUSES = new Set(["pending", "processing", "running", "crawling", "mining"]);

export function evidenceCardStatusText(status: string): string {
  const key = String(status ?? "").trim().toLowerCase();
  const labels: Record<string, string> = {
    pending: "排队中",
    processing: "执行中",
    running: "执行中",
    crawling: "采集中",
    mining: "挖掘中",
    completed: "已完成",
    success: "已完成",
    failed: "执行失败",
    failure: "执行失败",
    error: "执行失败",
    cancelled: "已取消",
    canceled: "已取消",
    stopped: "已取消",
    cancelling: "停止中",
    stopping: "停止中",
    "stop-pending": "停止中",
    unknown: "状态未知",
  };
  return labels[key] ?? "状态未知";
}

function unwrapEnvelope(response: unknown, fallbackMessage: string): unknown {
  if (isRecord(response) && response.code !== undefined && Number(response.code) !== 200 && Number(response.code) !== 0) {
    throw new Error(String(response.message || response.msg || fallbackMessage));
  }
  return isRecord(response) && "data" in response ? response.data : response;
}

export function normalizeEvidenceCardSubmission(response: unknown): EvidenceCardSubmission {
  const envelope = isRecord(response) ? response : {};
  const result = String(envelope.status || "success").trim().toLowerCase();
  const code = envelope.code;
  if ((code !== undefined && Number(code) !== 200 && Number(code) !== 0)
    || !["success", "reused", "duplicate", "cancelling"].includes(result)) {
    throw new Error(String(envelope.message || envelope.msg || "任务提交失败"));
  }
  const data = isRecord(envelope.data) ? envelope.data : envelope;
  const taskId = String(data.task_id ?? data.taskId ?? "").trim();
  if (!taskId) throw new Error("未能确认任务是否提交成功，请刷新任务列表查看");
  return {
    result: result as EvidenceCardSubmission["result"],
    taskId,
    keyword: String(data.keyword ?? data.task_name ?? "").trim(),
    status: String(data.status ?? "pending").trim().toLowerCase(),
    message: result === "cancelling" ? "任务正在停止中，请稍后再试" : "",
  };
}

export function normalizeEvidenceCardTaskStatus(response: unknown): EvidenceCardTaskStatus {
  const raw = unwrapEnvelope(response, "卡片生成状态查询失败");
  if (!isRecord(raw) || (!raw.status && typeof raw.finished !== "boolean")) {
    throw new Error("暂时无法获取任务状态，请稍后重试");
  }
  const rawStatus = String(raw.status ?? "").trim().toLowerCase();
  const finished = typeof raw.finished === "boolean" ? raw.finished : TERMINAL_STATUSES.has(rawStatus);
  const status: EvidenceCardTaskLifecycle = !finished
    ? ["cancelling", "stopping"].includes(rawStatus)
      ? "stop-pending"
      : ACTIVE_STATUSES.has(rawStatus) || typeof raw.finished === "boolean"
        ? "running"
        : "unknown"
    : ["failed", "failure", "error"].includes(rawStatus)
      ? "failed"
      : ["stopped", "cancelled", "canceled"].includes(rawStatus)
        ? "stopped"
        : "success";
  const progress = isRecord(raw.progress) ? raw.progress : {};
  const percent = parseCount(progress.percent);
  return {
    status,
    finished,
    statusText: String(raw.status_text || evidenceCardStatusText(rawStatus)),
    hint: String(raw.hint || ""),
    canContinue: typeof raw.can_continue === "boolean" ? raw.can_continue : null,
    cardCount: parseCount(raw.card_count),
    taskName: compactText(raw.task_name ?? raw.keyword ?? ""),
    progress: {
      total: parseCount(progress.total),
      done: parseCount(progress.done),
      processing: parseCount(progress.processing),
      pending: parseCount(progress.pending),
      abandoned: parseCount(progress.abandoned),
      percent: percent === null ? null : Math.min(100, percent),
    },
  };
}

function classifyPipeline(event: EvidenceCardEvent): "clue" | "card" {
  const system = event.system.toLocaleLowerCase();
  const message = event.message.toLocaleLowerCase();
  if (/mining|crawl|线索|发现/.test(system)) return "clue";
  if (/card|卡片|质检|去重|dedup/.test(system)) return "card";
  return /card|卡片|质检|去重|dedup|结构化/.test(message) ? "card" : "clue";
}

function cleanEventMessage(value: string): string {
  return compactText(value)
    .replace(/^[\w\s-]*ai\s*(?:分析中|处理中)?[，,:：-]\s*/i, "")
    .replace(/^mining\s*/i, "")
    || "等待新的处理结果";
}

export function normalizeEvidenceCardEvents(items: unknown): EvidenceCardEvent[] {
  const normalized: EvidenceCardEvent[] = [];
  const indexes = new Map<string, number>();
  for (const item of Array.isArray(items) ? items : []) {
    const source: Record<string, unknown> = isRecord(item) ? item : { message: item };
    const event: EvidenceCardEvent = {
      system: compactText(source.system) || "任务系统",
      message: compactText(source.message) || "正在处理",
      status: compactText(source.status).toLocaleLowerCase(),
      time: String(source.time ?? ""),
    };
    const key = `${event.system.toLocaleLowerCase()}\u0000${event.message.toLocaleLowerCase()}`;
    const existing = indexes.get(key);
    if (existing !== undefined) {
      normalized[existing] = {
        ...normalized[existing],
        status: event.status || normalized[existing].status,
        time: event.time || normalized[existing].time,
      };
      continue;
    }
    indexes.set(key, normalized.length);
    normalized.push(event);
  }
  return normalized;
}

export function buildEvidenceCardControlPanels(items: EvidenceCardEvent[]): EvidenceCardControlPanel[] {
  const panels: Record<"clue" | "card", {
    key: "clue" | "card";
    title: string;
    activity: string;
    items: EvidenceCardEvent[];
    indexes: Map<string, number>;
  }> = {
    clue: { key: "clue", title: "线索发现", activity: "证据线索解析", items: [], indexes: new Map() },
    card: { key: "card", title: "卡片生成", activity: "证据卡片编制", items: [], indexes: new Map() },
  };
  for (const event of normalizeEvidenceCardEvents(items)) {
    const panel = panels[classifyPipeline(event)];
    const message = cleanEventMessage(event.message);
    const key = message.toLocaleLowerCase();
    const nextEvent: EvidenceCardEvent = { ...event, message };
    const existing = panel.indexes.get(key);
    if (existing !== undefined) {
      panel.items[existing] = {
        ...panel.items[existing],
        ...nextEvent,
        time: nextEvent.time || panel.items[existing].time,
      };
      continue;
    }
    panel.indexes.set(key, panel.items.length);
    panel.items.push(nextEvent);
  }
  return [panels.clue, panels.card].map(({ indexes: _indexes, ...panel }) => ({
    ...panel,
    count: panel.items.length,
    latest: panel.items.at(-1) ?? null,
  }));
}

const normalizeSearchToken = (value: string) =>
  compactText(value).toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

export function filterEvidenceCards(items: readonly EvidenceCardSummary[], query = ""): EvidenceCardSummary[] {
  const terms = compactText(query).split(/\s+/).map(normalizeSearchToken).filter(Boolean);
  if (!terms.length) return [...items];
  return items.filter((card, index) => {
    const haystack = normalizeSearchToken([
      card.title,
      card.id,
      card.score === null ? "" : `质检 ${card.score} 分`,
      card.createTime,
      `证据卡片 ${index + 1}`,
    ].filter(Boolean).join(" "));
    return terms.every(term => haystack.includes(term));
  });
}

function normalizeTaskRow(item: unknown, group: "running" | "finished"): EvidenceCardTaskItem | null {
  if (!isRecord(item)) return null;
  const taskId = String(item.task_id ?? item.taskId ?? item.id ?? "").trim();
  if (!taskId) return null;
  const title = compactText(item.task_name ?? item.keyword ?? item.title ?? "");
  return {
    taskId,
    title: title || "证据卡片生成任务",
    keyword: title,
    status: String(item.status ?? (group === "running" ? "running" : "completed")).trim().toLowerCase(),
    startTime: String(item.start_time ?? item.startTime ?? item.create_time ?? ""),
    cardCount: parseCount(item.card_count ?? item.cardCount),
    group,
  };
}

export function normalizeRunningTaskList(response: unknown): EvidenceCardRunningList {
  const raw = unwrapEnvelope(response, "任务列表加载失败");
  const data = isRecord(raw) ? raw : {};
  const runningSource = Array.isArray(data.running_tasks) ? data.running_tasks
    : Array.isArray(data.running) ? data.running
      : Array.isArray(raw) ? raw : [];
  const finishedSource = Array.isArray(data.finished_tasks) ? data.finished_tasks
    : Array.isArray(data.finished) ? data.finished : [];
  const running = runningSource.map(item => normalizeTaskRow(item, "running")).filter((row): row is EvidenceCardTaskItem => row !== null);
  const finished = finishedSource.map(item => normalizeTaskRow(item, "finished")).filter((row): row is EvidenceCardTaskItem => row !== null);
  const rawCounts = isRecord(data.counts) ? data.counts : {};
  return {
    running,
    finished,
    counts: {
      running: parseCount(rawCounts.running) ?? running.length,
      finished: parseCount(rawCounts.finished) ?? finished.length,
    },
    truncated: data.truncated === true,
  };
}

export function mergeEvidenceCardTasks(running: readonly EvidenceCardTaskItem[], finished: readonly EvidenceCardTaskItem[]): EvidenceCardTaskItem[] {
  const seen = new Set<string>();
  const merged: EvidenceCardTaskItem[] = [];
  for (const item of [...running, ...finished]) {
    if (!item.taskId || seen.has(item.taskId)) continue;
    seen.add(item.taskId);
    merged.push(item);
  }
  return merged;
}

export function getStopVerificationDecision({ taskId, tasks, attempt, missingCount, maxAttempts }: {
  taskId: string;
  tasks: readonly EvidenceCardTaskItem[] | null;
  attempt: number;
  missingCount: number;
  maxAttempts: number;
}): { state: "resolved" | "pending" | "retry"; nextAttempt: number; nextMissingCount: number } {
  const listed = Array.isArray(tasks) ? tasks.some(task => task.taskId === taskId) : null;
  if (listed === false) {
    const nextMissing = missingCount + 1;
    if (nextMissing >= 2 || attempt + 1 >= maxAttempts) {
      return { state: "resolved", nextAttempt: attempt + 1, nextMissingCount: nextMissing };
    }
    return { state: "retry", nextAttempt: attempt + 1, nextMissingCount: nextMissing };
  }
  if (attempt + 1 >= maxAttempts) {
    return { state: "pending", nextAttempt: attempt + 1, nextMissingCount: 0 };
  }
  return { state: "retry", nextAttempt: attempt + 1, nextMissingCount: 0 };
}

const STYLE_DEFINITIONS: ReadonlyArray<{
  key: GeneratedCardStyle["key"];
  label: string;
  fields?: readonly string[];
}> = [
  { key: "evimed", label: "EviMed 风格", fields: ["markdown", "knowledgeMarkdown", "knowledge_markdown"] },
  { key: "wechat", label: "微信风格" },
  { key: "xiaohongshu", label: "小红书风格" },
  { key: "baijiahao", label: "百家号风格" },
  { key: "toutiao", label: "今日头条风格" },
  { key: "zsxq", label: "知识星球风格" },
  { key: "zhihu", label: "知乎风格" },
];

function generatedText(value: unknown): string {
  return typeof value === "string" && !value.includes("尚未生成") ? value.trim() : "";
}

function safeCardAssetUrl(value: unknown): string {
  const src = generatedText(value);
  if (!src) return "";
  if (src.startsWith("/api/evimed-evidence-cards/asset?")) return src;
  if (/^data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,]/i.test(src)) return src;
  try {
    const parsed = new URL(src);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      if (/\/api\/card\/asset$/i.test(parsed.pathname) && parsed.searchParams.has("path")) {
        return `/api/evimed-evidence-cards/asset?path=${encodeURIComponent(parsed.searchParams.get("path") ?? "")}`;
      }
      return src;
    }
  } catch { /* Reject malformed URLs. */ }
  return "";
}

function collectImageUrls(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.map(safeCardAssetUrl).filter(Boolean))];
}

export function getGeneratedCardStyles(card: Partial<EvidenceCardDetail> | null | undefined): GeneratedCardStyle[] {
  const record = (card?.raw ?? card ?? {}) as Record<string, unknown>;
  return STYLE_DEFINITIONS.map(({ key, label, fields = [key] }) => {
    const markdown = fields.map(field => generatedText(record[field] ?? (card as Record<string, unknown> | undefined)?.[field])).find(Boolean) ?? "";
    const covers = key === "evimed" ? [] : collectImageUrls(record[`${key}_cover`]);
    const pages = key === "xiaohongshu" ? collectImageUrls(record.xiaohongshu_img ?? card?.xiaohongshu_img) : [];
    const rawTags = key === "xiaohongshu" && Array.isArray(record.xiaohongshu_tags) ? record.xiaohongshu_tags : [];
    const tags = [...new Set(rawTags.filter((tag): tag is string => typeof tag === "string").map(tag => tag.trim().replace(/^#+/, "")).filter(Boolean))];
    const images: GeneratedCardImage[] = [
      ...covers.map(url => ({ url, kind: "cover" as const })),
      ...pages.filter(url => !covers.includes(url)).map(url => ({ url, kind: "page" as const })),
    ];
    return { key, label, markdown, images, tags, available: Boolean(markdown || images.length) };
  });
}

async function cardsRequest<T>(operation: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  return productRequest<T>(`/evimed-evidence-cards/${operation}`, "POST", body, { signal });
}

export async function createEvidenceCardTask(keyword: string, options: { task_id?: string; topic_id?: string } = {}, signal?: AbortSignal): Promise<EvidenceCardSubmission> {
  const clean = keyword.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").replace(/\u3000/g, " ").trim();
  const payload = await cardsRequest<unknown>("submit", {
    keyword: clean,
    ...(options.task_id ? { task_id: options.task_id } : {}),
    ...(options.topic_id ? { topic_id: options.topic_id } : {}),
  }, signal);
  return normalizeEvidenceCardSubmission(payload);
}

export async function getRunningEvidenceCardTasks(signal?: AbortSignal): Promise<EvidenceCardRunningList> {
  const payload = await cardsRequest<unknown>("running-tasks", {}, signal);
  return normalizeRunningTaskList(payload);
}

export async function stopEvidenceCardTask(taskId: string, signal?: AbortSignal): Promise<void> {
  const payload = await cardsRequest<unknown>("stop-task", { task_id: taskId }, signal);
  unwrapEnvelope(payload, "未能结束任务");
}

export async function getEvidenceCardTaskStatus(taskId: string, signal?: AbortSignal): Promise<EvidenceCardTaskStatus> {
  const payload = await cardsRequest<unknown>("task-status", { task_id: taskId }, signal);
  return normalizeEvidenceCardTaskStatus(payload);
}

export async function getEvidenceCardTaskTrace(taskId: string, signal?: AbortSignal): Promise<{ taskName: string; globalStatus: string; message: string; events: EvidenceCardEvent[] }> {
  const payload = await cardsRequest<unknown>("trace-task", { task_id: taskId }, signal);
  const raw = unwrapEnvelope(payload, "执行轨迹查询失败");
  const data = isRecord(raw) ? raw : {};
  return {
    taskName: compactText(data.task_name ?? data.keyword ?? ""),
    globalStatus: String(data.global_status ?? "").trim().toLowerCase(),
    message: compactText(data.message ?? ""),
    events: normalizeEvidenceCardEvents(data.events),
  };
}

export async function getEvidenceCardList(taskId: string, signal?: AbortSignal): Promise<EvidenceCardSummary[]> {
  const payload = await cardsRequest<unknown>("list-task", { task_id: taskId }, signal);
  const raw = unwrapEnvelope(payload, "卡片列表查询失败");
  if (!Array.isArray(raw)) throw new Error("暂时无法加载证据卡片，请刷新重试");
  const seen = new Map<string, EvidenceCardSummary>();
  for (const item of raw) {
    const source: Record<string, unknown> = isRecord(item) ? item : { id: item };
    const id = String(source.id ?? source.card_id ?? "").trim();
    if (!id) continue;
    const score = source.score === undefined || source.score === null || source.score === ""
      ? null
      : Number.isFinite(Number(source.score)) ? Number(source.score) : null;
    seen.set(id, {
      id,
      title: compactText(source.title ?? source.card_name ?? ""),
      score,
      createTime: String(source.create_time ?? source.createTime ?? ""),
    });
  }
  return [...seen.values()];
}

export async function getEvidenceCardDetail(card: EvidenceCardSummary, signal?: AbortSignal): Promise<EvidenceCardDetail> {
  const payload = await cardsRequest<unknown>("card-task", { card_id: card.id }, signal);
  const raw = unwrapEnvelope(payload, "证据卡片详情加载失败");
  const detail = isRecord(raw) ? raw : {};
  return {
    id: String(detail.card_id ?? detail.id ?? card.id),
    title: compactText(detail.title ?? card.title) || `证据卡片 ${card.id}`,
    cardName: compactText(card.title || detail.title) || `证据卡片 ${card.id}`,
    score: card.score,
    createTime: card.createTime || String(detail.create_time ?? ""),
    markdown: String(detail.markdown ?? detail.knowledge_markdown ?? ""),
    knowledgeMarkdown: String(detail.knowledge_markdown ?? ""),
    wechat: String(detail.wechat ?? ""),
    xiaohongshu: String(detail.xiaohongshu ?? ""),
    baijiahao: String(detail.baijiahao ?? ""),
    toutiao: String(detail.toutiao ?? ""),
    zsxq: String(detail.zsxq ?? ""),
    zhihu: String(detail.zhihu ?? ""),
    wechat_cover: detail.wechat_cover as string | string[] | null | undefined,
    xiaohongshu_cover: detail.xiaohongshu_cover as string | string[] | null | undefined,
    baijiahao_cover: detail.baijiahao_cover as string | string[] | null | undefined,
    toutiao_cover: detail.toutiao_cover as string | string[] | null | undefined,
    zsxq_cover: detail.zsxq_cover as string | string[] | null | undefined,
    zhihu_cover: detail.zhihu_cover as string | string[] | null | undefined,
    xiaohongshu_img: Array.isArray(detail.xiaohongshu_img) ? detail.xiaohongshu_img.filter((v): v is string => typeof v === "string") : [],
    xiaohongshu_tags: Array.isArray(detail.xiaohongshu_tags) ? detail.xiaohongshu_tags.filter((v): v is string => typeof v === "string") : [],
    references: Array.isArray(detail.references) ? detail.references.filter(isRecord) : undefined,
    sourceLinks: Array.isArray(detail.sourceLinks) ? detail.sourceLinks.filter(isRecord) : undefined,
    raw: detail,
  };
}

export async function regenerateEvidenceCard(cardId: string, evidenceFocus: string, signal?: AbortSignal): Promise<void> {
  const payload = await cardsRequest<unknown>("regenerate", {
    card_id: cardId,
    evidence_focus: evidenceFocus.trim(),
  }, signal);
  unwrapEnvelope(payload, "重新生成提交失败");
}
