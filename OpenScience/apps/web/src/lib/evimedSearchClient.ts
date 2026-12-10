import { fetchWithWebAuth, WebApiError, webApiBase, webErrorMessage, webRetryAfterSeconds } from "@/lib/apiClient";
import { productRequest } from "@/lib/productClient";
import { assertSessionGeneration, sessionGeneration } from "@/lib/sessionLifecycle";
import type { SourceRecord } from "@/lib/sourceClient";

export const EVIMED_SEARCH_CATEGORIES = [
  { value: "literature", label: "搜文献" },
  { value: "guidelines", label: "查指南" },
  { value: "drugs", label: "找药品" },
  { value: "trials", label: "临床试验" },
] as const;

export type EvimedSearchCategory = typeof EVIMED_SEARCH_CATEGORIES[number]["value"];
export type EvimedCollectionCategory = Exclude<EvimedSearchCategory, "trials">;

export interface EvimedSearchFilters {
  words?: string;
  articleType?: string[];
  keyWords?: string[];
  p?: string[];
  ic?: string[];
  jcrPartition?: string[];
  journalPartition?: string[];
  smallJcr?: number;
  bidJcr?: number;
  zdzs?: string[];
  keywords?: string[];
  sType?: string[];
  firstLevelDepartment?: string[];
  secondLevelDepartment?: string[];
  studyType?: string[];
  testPhase?: string[];
  recruitmentStatus?: string[];
  associatedArticles?: string[];
  clinicalSourceDb?: string;
  minSampleSize?: number;
  maxSampleSize?: number;
  language?: "zh" | "en" | "";
  startYear?: number;
  endYear?: number;
  source?: string;
  sort?: "comprehensive" | "relevance" | "newest" | "oldest" | "impact-high" | "impact-low";
}

export interface EvimedSearchItem {
  id: string;
  title: string;
  subtitle: string;
  summary: string;
  source: string;
  publishedAt: string;
  authors: string[];
  url: string | null;
  doi: string | null;
  detailRef: string | null;
  actionRef?: string | null;
  collected?: boolean | null;
  /** Labels follow the provider fields that supplied each value, including legacy fallbacks. */
  fieldLabels?: Partial<Record<"source" | "subtitle" | "publishedAt" | "summary", string>>;
  tags: string[];
}

export interface EvimedSearchResult {
  category: EvimedSearchCategory;
  query: string;
  page: number;
  pageSize: number;
  total: number;
  items: EvimedSearchItem[];
}

export interface EvimedSearchFacetOption {
  value: string;
  label: string;
  count?: number;
  parent?: string;
}

export interface EvimedSearchFacets {
  timeline: { year: number; count: number }[];
  groups: { key: keyof EvimedSearchFilters; label: string; options: EvimedSearchFacetOption[] }[];
  unavailable: string[];
}

export interface EvimedSearchDetail {
  id?: string;
  actionRef?: string | null;
  collected?: boolean | null;
  title: string;
  subtitle: string;
  source: string;
  url: string | null;
  doi: string | null;
  sections: { title: string; text: string }[];
  metadata: { label: string; value: string }[];
}

export function evimedSearchCategory(value: string | undefined): EvimedSearchCategory {
  return EVIMED_SEARCH_CATEGORIES.find((entry) => entry.value === value)?.value ?? "literature";
}

export function searchEvimed(category: EvimedSearchCategory, request: {
  query: string;
  page: number;
  pageSize: number;
  filters: EvimedSearchFilters;
}, signal?: AbortSignal): Promise<EvimedSearchResult> {
  return signal === undefined ? productRequest(`/evimed-search/${category}/search`, "POST", request)
    : productRequest(`/evimed-search/${category}/search`, "POST", request, { signal });
}

export function readEvimedCollections(category: EvimedCollectionCategory, request: {
  page: number;
  pageSize: number;
}, signal?: AbortSignal): Promise<EvimedSearchResult> {
  return signal === undefined ? productRequest(`/evimed-search/${category}/collections`, "POST", request)
    : productRequest(`/evimed-search/${category}/collections`, "POST", request, { signal });
}

/** Save the signed record's current readable content through the account's existing knowledge intake. */
export function addEvimedCollectionToLibrary(category: EvimedCollectionCategory, detailRef: string, signal?: AbortSignal) {
  return productRequest<{ source: SourceRecord; reused: boolean; changed: boolean }>(`/evimed-search/${category}/library`, "POST", { detailRef }, { signal });
}

export function readEvimedSearchFacets(category: EvimedSearchCategory, request: {
  query: string;
  filters: EvimedSearchFilters;
}, signal?: AbortSignal): Promise<EvimedSearchFacets> {
  return signal === undefined ? productRequest(`/evimed-search/${category}/facets`, "POST", request)
    : productRequest(`/evimed-search/${category}/facets`, "POST", request, { signal });
}

export function readEvimedSearchDetail(category: EvimedSearchCategory, detailRef: string, signal?: AbortSignal): Promise<EvimedSearchDetail> {
  return signal === undefined ? productRequest(`/evimed-search/${category}/detail`, "POST", { detailRef })
    : productRequest(`/evimed-search/${category}/detail`, "POST", { detailRef }, { signal });
}

export interface EvimedFullTextStatus {
  status: number;
  url: string | null;
  canRequest: boolean;
  canDownload: boolean;
}

export interface EvimedFullTextOffer extends EvimedFullTextStatus {
  offerRef: string;
  filename: string;
  daily: number;
  permanent: number;
  unlimited: boolean;
  kind: "owned" | "unlimited" | "free" | "beans";
  amount: number;
}

export interface EvimedSearchFile { filename: string; contentType: string; base64: string }
/** Observed decoded bytes and actual download stages; a missing denominator is intentionally indeterminate. */
export interface EvimedDownloadProgress {
  phase: "connecting" | "receiving" | "verifying" | "confirming";
  receivedBytes: number;
  totalBytes?: number;
}
export type EvimedCitationFormat = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type EvimedExportFormat = 1 | 2 | 3;

function searchAction<T>(category: EvimedSearchCategory, action: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return signal === undefined ? productRequest(`/evimed-search/${category}/${action}`, "POST", body)
    : productRequest(`/evimed-search/${category}/${action}`, "POST", body, { signal });
}

export const setEvimedSearchCollection = (category: EvimedSearchCategory, actionRef: string, collected: boolean, signal?: AbortSignal) =>
  searchAction<{ collected: boolean }>(category, "collection", { actionRef, collected }, signal);
export const readEvimedSearchCitations = (category: EvimedSearchCategory, actionRefs: string[], format: EvimedCitationFormat, signal?: AbortSignal) =>
  searchAction<{ quotes: { label: string; text: string }[] }>(category, "citations", { actionRefs, format }, signal);
export const exportEvimedSearchRecords = (category: EvimedSearchCategory, actionRefs: string[], format: EvimedExportFormat, signal?: AbortSignal) =>
  searchAction<EvimedSearchFile>(category, "export", { actionRefs, format }, signal);
export const readEvimedFullTextStatus = (category: EvimedSearchCategory, actionRef: string, signal?: AbortSignal) =>
  searchAction<EvimedFullTextStatus>(category, "fulltext-status", { actionRef }, signal);
export const requestEvimedFullText = (category: EvimedSearchCategory, actionRef: string, signal?: AbortSignal) =>
  searchAction<EvimedFullTextStatus>(category, "fulltext-request", { actionRef }, signal);
export const readEvimedFullTextOffer = (category: EvimedSearchCategory, actionRef: string, signal?: AbortSignal) =>
  searchAction<EvimedFullTextOffer>(category, "fulltext-offer", { actionRef }, signal);

/** Fetch the signed offer's file through the control plane before consuming the allowance. */
export async function downloadEvimedFullText(category: EvimedSearchCategory, offer: EvimedFullTextOffer, signal?: AbortSignal,
  onProgress?: (progress: EvimedDownloadProgress) => void): Promise<{ blob: Blob; filename: string }> {
  const unavailable = () => new WebApiError("The original file is unavailable.", { status: 409, code: "evimed_search_download_unavailable" });
  const tooLarge = () => new WebApiError("The original file exceeds the download size limit.", { status: 413, code: "evimed_search_download_too_large" });
  signal?.throwIfAborted();
  if (!offer.offerRef) throw unavailable();
  const owner = sessionGeneration();
  const root = webApiBase.endsWith("/api") ? webApiBase : `${webApiBase}/api`;
  const controller = new AbortController();
  const abortDownload = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abortDownload, { once: true });
  const timeout = setTimeout(() => controller.abort(new WebApiError("The original file download timed out.", { status: 504, code: "evimed_search_timeout" })), 120_000);
  let envelope: ArrayBuffer;
  let fileRef: string;
  let fileSha256: string;
  let receivedBytes = 0;
  let totalBytes: number | undefined;
  const report = (phase: EvimedDownloadProgress["phase"]) => onProgress?.({ phase, receivedBytes, ...(totalBytes === undefined ? {} : { totalBytes }) });
  try {
    report("connecting");
    controller.signal.throwIfAborted();
    const response = await fetchWithWebAuth(`${root}/evimed-search/${category}/fulltext-file`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offerRef: offer.offerRef }),
      redirect: "error", signal: controller.signal,
    });
    if (!response.ok) {
      const value = await response.json().catch(() => null) as { error?: string; code?: string; requestId?: string; details?: unknown } | null;
      assertSessionGeneration(owner);
      throw new WebApiError(value?.error ?? "The original file is unavailable.", { status: response.status, code: value?.code,
        requestId: value?.requestId, details: value?.details, retryAfterSeconds: webRetryAfterSeconds(response.headers) });
    }
    if (!response.body) throw unavailable();
    const limit = 50 * 1024 * 1024 + 28; // Includes the GCM nonce and authentication tag.
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body.cancel();
      throw tooLarge();
    }
    fileRef = response.headers.get("X-EviMed-File-Ref") ?? "";
    if (!fileRef || !crypto.subtle) {
      await response.body.cancel();
      throw unavailable();
    }
    // Fetch exposes decoded chunks. An encoded Content-Length measures different
    // bytes, and CORS can hide Content-Encoding while exposing Content-Length.
    // Without an observable unencoded length there is no percentage denominator.
    const lengthHeader = response.headers.get("content-length")?.trim() ?? "";
    const encoding = response.headers.get("content-encoding")?.trim().toLowerCase() ?? "";
    const declaredLength = /^\d+$/u.test(lengthHeader) ? Number(lengthHeader) : NaN;
    const lengthApplies = encoding === "identity" || (!encoding && response.type !== "cors");
    if (lengthApplies && Number.isSafeInteger(declaredLength) && declaredLength > 0) totalBytes = declaredLength;
    const reader = response.body.getReader();
    const chunks: ArrayBuffer[] = [];
    try {
      report("receiving");
      for (;;) {
        controller.signal.throwIfAborted();
        const { done, value } = await reader.read();
        controller.signal.throwIfAborted();
        if (done) break;
        receivedBytes += value.length;
        if (receivedBytes > limit) throw tooLarge();
        if (totalBytes !== undefined && receivedBytes > totalBytes) totalBytes = undefined;
        chunks.push(new Uint8Array(value).buffer);
        report("receiving");
      }
    } finally { await reader.cancel().catch(() => {}); }
    controller.signal.throwIfAborted();
    if (totalBytes !== undefined && receivedBytes !== totalBytes) totalBytes = undefined;
    report("verifying");
    controller.signal.throwIfAborted();
    if (receivedBytes <= 28) throw unavailable();
    envelope = await new Blob(chunks).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", envelope));
    fileSha256 = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    controller.signal.throwIfAborted();
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortDownload);
  }
  signal?.throwIfAborted();
  assertSessionGeneration(owner);
  report("confirming");
  signal?.throwIfAborted();
  assertSessionGeneration(owner);
  const approval = await searchAction<{ approved: boolean; fileKey?: string }>(category, "fulltext-confirm", {
    offerRef: offer.offerRef, fileRef, fileSha256,
  }, signal);
  signal?.throwIfAborted();
  assertSessionGeneration(owner);
  if (approval.approved !== true || !approval.fileKey) throw unavailable();
  let plain: ArrayBuffer;
  try {
    const rawKey = Uint8Array.from(atob(approval.fileKey), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(envelope, 0, 12) }, key, new Uint8Array(envelope, 12));
  } catch { throw unavailable(); }
  const blob = new Blob([plain], { type: "application/pdf" });
  if (!/^%PDF-\d\.\d\b/.test((await blob.slice(0, 1024).text()).trimStart())) throw unavailable();
  signal?.throwIfAborted();
  assertSessionGeneration(owner);
  return { blob, filename: offer.filename };
}

/** Links are source material, never script, credentials or HTML supplied by an upstream service. */
export function evimedSourceUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * What the person can do next: sign in again, search again from the home, retry the same request, or — where the deployment has no
 * medical search at all (`evimed_search_unavailable`, the page reached by its address) — go back to the conversation, because a retry
 * of a service that is not there never works.
 */
export interface EvimedSearchFailure { message: string; action: "login" | "search" | "retry" | "home" }

export function evimedSearchFailure(error: unknown): EvimedSearchFailure {
  const message = webErrorMessage(error, { fallback: "暂时无法读取检索结果，请重试。", codes: {
    evimed_search_download_cost_changed: "下载权益已变化，请确认新的消耗后重试。",
    evimed_search_download_confirmation_pending: "下载结果尚未确认，请稍后刷新原文状态；已获取后可直接下载。",
    evimed_search_profile_required: "请先在会员中心完善个人资料，再下载原文。",
    evimed_search_balance_insufficient: "下载次数或灵豆余额不足，可前往会员中心查看权益。",
    evimed_search_download_unavailable: "原文暂不可下载，请稍后刷新状态。",
    evimed_search_file_read_failed: "无法从文件源读取原文，请稍后重试。",
    evimed_search_download_too_large: "原文文件超过 50 MB，请在来源网站下载。",
    evimed_search_action_unavailable: "此内容暂不支持该操作。",
  } });
  if (error instanceof WebApiError) {
    if (["evimed_search_login_required", "evimed_search_credential_expired"].includes(error.code ?? "") || error.status === 401) {
      return { message, action: "login" };
    }
    if (error.code === "evimed_search_reference_invalid") {
      return { message, action: "search" };
    }
    if (error.code === "evimed_search_unavailable") {
      return { message, action: "home" };
    }
  }
  return { message, action: "retry" };
}
