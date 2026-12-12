import { productRequest } from "./productClient";
import { assertSessionGeneration, sessionGeneration } from "./sessionLifecycle";
import type { FrontierItem } from "./frontierClient";
import type { TopicCard } from "./evidenceTopicClient";

export interface ZonePackageSelection { purpose: string; scope: string; itemIds: string[]; cardIds: string[] }
export type ZonePackageMaterialSelection = Pick<ZonePackageSelection, "itemIds" | "cardIds">;
export interface ZonePackageMaterials {
  zone: { id: string; title: string; slug?: string | null };
  items: FrontierItem[];
  cards: TopicCard[];
  coverage: { dataCutoff?: string; window?: string; itemLimit?: number; itemTotal?: number | null; itemHasMore?: boolean | null; cardLimit?: number; cardHasMore?: boolean | null };
}
export interface ZonePackageHeader {
  id: string; version: string; zoneId: string; zoneTitle: string; purpose: string; scope: string;
  generatedAt: string; dataCutoff: string; itemCount: number; cardCount: number; truncated: boolean;
}
export interface ZonePackageSnapshot {
  schemaVersion: 1 | 2; id: string; version: string; generatedAt: string; dataCutoff: string;
  method?: { id: string; version: number };
  registrationSources?: Array<{ registryId: string; itemIds: string[] }>;
  zone: { id: string; title: string; slug: string | null; readerHref: string };
  purpose: string; scope: string;
  coverage: { basis: string; window: string; truncated: boolean;
    items: { available: number; selected: number; limit: number | null; total: number | null; hasMore: boolean | null };
    cards: { available: number; selected: number; limit: number | null; hasMore: boolean | null } };
  selection: { itemIds: string[]; cardIds: string[]; excludedItemIds: string[]; excludedCardIds: string[] };
  items: Array<{ id: string; title: string; summary: string; readerHref: string; source: { id: string; name: string; url: string | null };
    doi?: string | null; pmid?: string | null; registryIds?: string[] }>;
  cards: Array<{ key: string; provider: string; id: string; title: string; summary: string; readerHref: string | null; url: string | null }>;
}
export interface ZonePackageList { zoneId: string; versions: ZonePackageHeader[]; nextCursor: string | null }
export interface ZonePackageResult {
  package: ZonePackageSnapshot;
  exports: { markdown: string; json: string };
  versions: ZonePackageHeader[];
  nextCursor: string | null;
}
const path = (zoneId: string) => `/frontier/zones/${encodeURIComponent(zoneId)}`;
async function request<T>(url: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const generation = sessionGeneration();
  signal?.throwIfAborted();
  const result = await productRequest<T>(url, method, body, { signal });
  signal?.throwIfAborted();
  assertSessionGeneration(generation);
  return result;
}
export const fetchZonePackageMaterials = (zoneId: string, signal?: AbortSignal) => request<ZonePackageMaterials>(`${path(zoneId)}/package-materials`, "GET", undefined, signal);
export const fetchZonePackages = (zoneId: string, signal?: AbortSignal) => request<ZonePackageList>(`${path(zoneId)}/packages`, "GET", undefined, signal);
export const createZonePackage = (zoneId: string, selection: ZonePackageSelection, signal?: AbortSignal) => request<ZonePackageResult>(`${path(zoneId)}/packages`, "POST", selection, signal);
export const draftZonePackageField = (zoneId: string, selection: ZonePackageMaterialSelection, field: "purpose" | "scope", signal?: AbortSignal) =>
  request<{ value: string }>(`${path(zoneId)}/packages/draft`, "POST", { ...selection, field }, signal);
export const fetchZonePackage = (zoneId: string, packageId: string, signal?: AbortSignal) => request<ZonePackageResult>(`${path(zoneId)}/packages/${encodeURIComponent(packageId)}`, "GET", undefined, signal);
export const zonePackageCardKey = (card: Pick<TopicCard, "provider" | "id">) => `${card.provider}:${card.id}`;
