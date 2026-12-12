import { fetchWithWebAuth, WebApiError, webApiBase, webRetryAfterSeconds } from "./apiClient";

export type UserFeedbackCategory = "bug" | "feature" | "quality" | "experience";
export type UserFeedbackStatus = "open" | "reviewing" | "resolved" | "closed";
export type UserFeedbackEmailStatus = "pending" | "sent" | "failed" | "unconfigured";

export const USER_FEEDBACK_EMAIL = "liupeng@sentumhealth.com";
export const MAX_USER_FEEDBACK_ATTACHMENTS = 3;
export const MAX_USER_FEEDBACK_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const MAX_USER_FEEDBACK_CONTENT = 4_000;
export const MAX_USER_FEEDBACK_CONTACT = 200;

export const USER_FEEDBACK_CATEGORIES: ReadonlyArray<{
  value: UserFeedbackCategory;
  label: string;
  hint: string;
}> = [
  { value: "bug", label: "问题报错", hint: "页面报错、卡顿或功能异常" },
  { value: "feature", label: "功能建议", hint: "希望新增或完善的能力" },
  { value: "quality", label: "回答质量", hint: "内容准确度、引用或报告格式" },
  { value: "experience", label: "体验不足", hint: "界面、交互或流程不够顺手" },
];

export const USER_FEEDBACK_STATUS_LABELS: Readonly<Record<UserFeedbackStatus, string>> = {
  open: "待处理",
  reviewing: "跟进中",
  resolved: "已解决",
  closed: "已关闭",
};

export interface UserFeedbackAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface UserFeedbackRecord {
  id: string;
  userId: string;
  userName: string;
  category: UserFeedbackCategory;
  content: string;
  contact: string;
  pagePath: string;
  attachments: UserFeedbackAttachment[];
  status: UserFeedbackStatus;
  operatorNote: string;
  handledBy: string | null;
  emailStatus?: UserFeedbackEmailStatus;
  emailError?: string;
  emailSentAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MyUserFeedbackList {
  items: UserFeedbackRecord[];
  total: number;
}

export interface OpsUserFeedbackList {
  items: UserFeedbackRecord[];
  total: number;
  counts: Record<UserFeedbackStatus | "all", number>;
}

export interface SubmitUserFeedbackInput {
  category: UserFeedbackCategory;
  content: string;
  contact?: string;
  pagePath?: string;
  attachments?: Array<{ name: string; dataUrl: string }>;
}

function apiRoot(): string {
  return webApiBase.endsWith("/api") ? webApiBase : `${webApiBase}/api`;
}

export function userFeedbackAttachmentUrl(feedbackId: string, attachmentId: string): string {
  return `${apiRoot()}/user-feedback/${encodeURIComponent(feedbackId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export function userFeedbackCategoryLabel(category: string): string {
  return USER_FEEDBACK_CATEGORIES.find((item) => item.value === category)?.label ?? category;
}

export function userFeedbackStatusLabel(status: string): string {
  return USER_FEEDBACK_STATUS_LABELS[status as UserFeedbackStatus] ?? status;
}

async function requestJson<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetchWithWebAuth(`${apiRoot()}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => null) as {
    data?: T;
    error?: string | { code?: string; message?: string };
    code?: string;
    requestId?: string;
  } | null;
  if (!response.ok || !payload || !("data" in payload)) {
    const nested = payload?.error && typeof payload.error === "object" ? payload.error : null;
    const message = typeof payload?.error === "string" ? payload.error : nested?.message ?? "反馈服务暂时不可用，请稍后再试。";
    const code = payload?.code ?? nested?.code;
    throw new WebApiError(message, {
      status: response.status,
      code,
      requestId: payload?.requestId,
      retryAfterSeconds: webRetryAfterSeconds(response.headers),
    });
  }
  return payload.data as T;
}

export function submitUserFeedback(input: SubmitUserFeedbackInput): Promise<UserFeedbackRecord> {
  return requestJson<UserFeedbackRecord>("/user-feedback", "POST", input);
}

export function listMyUserFeedback(limit = 50): Promise<MyUserFeedbackList> {
  return requestJson<MyUserFeedbackList>(`/user-feedback/mine?limit=${encodeURIComponent(String(limit))}`);
}

export function listOpsUserFeedback({
  status,
  category,
  q,
  limit = 50,
}: {
  status?: UserFeedbackStatus | "all";
  category?: UserFeedbackCategory | "all";
  q?: string;
  limit?: number;
} = {}): Promise<OpsUserFeedbackList> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (status && status !== "all") query.set("status", status);
  if (category && category !== "all") query.set("category", category);
  if (q && q.trim()) query.set("q", q.trim());
  return requestJson<OpsUserFeedbackList>(`/ops/user-feedback?${query.toString()}`);
}

export function updateOpsUserFeedback(
  id: string,
  patch: { status?: UserFeedbackStatus; operatorNote?: string },
): Promise<UserFeedbackRecord> {
  return requestJson<UserFeedbackRecord>(`/ops/user-feedback/${encodeURIComponent(id)}`, "PATCH", patch);
}

export function resendOpsUserFeedbackEmail(id: string): Promise<UserFeedbackRecord> {
  return requestJson<UserFeedbackRecord>(`/ops/user-feedback/${encodeURIComponent(id)}/resend-email`, "POST");
}
