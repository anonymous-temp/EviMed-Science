import { WebApiError } from "./apiClient";
import { productRequest } from "./productClient";
import { safeWebHref } from "./readPages";

export type ZoneTrialMode = "pipeline" | "comparison";
type RegistryDate = { date: string; type: string | null };
interface ZoneReportedOutcome {
  title: string; timeFrame: string | null; statistic: string | null; unit: string | null;
  dispersion: string | null; population: string | null;
  values: Array<{ path: string; group: string; strata: string[]; value: string; spread: string | null; lower: string | null; upper: string | null;
    groupTotals: Array<{ value: string; unit: string | null }> }>;
}
export interface ZoneTrialRecord {
  id: string; title: string; url: string;
  phase: string | null; status: string | null; studyType: string | null;
  conditions: string[] | null; interventions: string[] | null;
  enrollment: { count: number | null; type: string | null } | null;
  population: { sex: string | null; minimumAge: string | null; maximumAge: string | null; eligibilityCriteria: string | null } | null;
  outcomes: Array<{ role: string; measure: string | null; timeFrame: string | null; description: string | null }> | null;
  arms: Array<{ label: string | null; type: string | null; description: string | null; interventions: string[] | null }> | null;
  lastUpdated: string | null; resultsAvailable: boolean | null;
  leadSponsor?: string | null;
  milestones?: { firstPosted: RegistryDate | null; start: RegistryDate | null; completion: RegistryDate | null };
  reportedResults?: { outcomes: ZoneReportedOutcome[]; count: number } | null;
  source: { id: string; url: string; retrievedAt: string; recordHash: string | null };
}
export interface ZoneTrialWorkspace {
  status: "ready" | "empty" | "unavailable" | "needs-query";
  query: string | null; queriedAt: string; registry: "clinicaltrials.gov";
  totalMatches: number | null; truncated: boolean; records: ZoneTrialRecord[];
  phaseCounts: Array<{ label: string; count: number }>;
  statusCounts: Array<{ label: string; count: number }>;
  limitations: string[];
}

export interface ZoneProductFact {
  id: string;
  articleId: string | null;
  title: string;
  source: string;
  date: string | null;
  dateKind: "event" | "published" | "effective" | null;
  url: string | null;
  scopeUrl?: string | null;
  detail: string | null;
  region: string | null;
  agency?: string | null;
  quote: string | null;
  eventLabel: string | null;
  recommendationScope: "product" | "indication" | null;
  reimbursementStatus: "effective" | "announced" | null;
}

export interface ZoneProductProfile {
  id: string;
  product: string;
  indication: string;
  research: ZoneProductFact[];
  approvals: ZoneProductFact[];
  guidelines: ZoneProductFact[];
  reimbursement: ZoneProductFact[];
}

export interface ZoneProductWorkspace {
  profiles: ZoneProductProfile[];
  coverage: { itemsReviewed: number; unassigned: number; truncated: boolean; supplementalTruncated: boolean };
  sources?: Record<"approvals" | "guidelines" | "reimbursement", ZoneProductSourceStatus>;
}

export type ZoneProductSourceStatus = "available" | "unavailable" | "unsupported";
export type ZoneProductSearch = { product: string; indication: string };

const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const texts = (value: unknown): string[] | null => Array.isArray(value) && value.every(item => typeof item === "string") ? value : null;
const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
function invalid(): never { throw new WebApiError("The trial workspace response was unavailable.", { status: 502 }); }
function registryUrl(value: unknown): string {
  try {
    const url = new URL(String(value));
    if (url.protocol === "https:" && url.hostname === "clinicaltrials.gov" && !url.username && !url.password) return url.href;
  } catch { /* Invalid source addresses never become executable links. */ }
  return invalid();
}
function registryDate(value: unknown): RegistryDate | null {
  const row = object(value);
  const date = text(row?.date);
  return date ? { date, type: text(row?.type) } : null;
}
function reportedResults(value: unknown): ZoneTrialRecord["reportedResults"] {
  if (value == null) return null;
  const result = object(value);
  const total = count(result?.count);
  if (!result || total === null || !Array.isArray(result.outcomes)) return invalid();
  const outcomes = result.outcomes.map(entry => {
    const row = object(entry);
    const title = text(row?.title);
    if (!row || !title || !Array.isArray(row.values) || !row.values.length) return invalid();
    const values = row.values.map(entry => {
      const item = object(entry);
      const path = text(item?.path), group = text(item?.group), value = text(item?.value), strata = texts(item?.strata);
      if (!item || !path || !group || !value || !strata) return invalid();
      const groupTotals = Array.isArray(item.groupTotals) ? item.groupTotals.map(entry => {
        const denom = object(entry);
        const amount = text(denom?.value);
        if (!amount) return invalid();
        return { value: amount, unit: text(denom?.unit) };
      }) : [];
      return { path, group, value, strata, groupTotals, spread: text(item.spread), lower: text(item.lower), upper: text(item.upper) };
    });
    return { title, values, timeFrame: text(row.timeFrame), statistic: text(row.statistic), unit: text(row.unit),
      dispersion: text(row.dispersion), population: text(row.population) };
  });
  return { outcomes, count: total };
}
function trialRecord(value: unknown): ZoneTrialRecord {
  const row = object(value);
  const source = object(row?.source);
  if (!row || !text(row.id) || !text(row.title) || !source || !text(source.id) || !text(source.retrievedAt)) return invalid();
  const enrollment = object(row.enrollment);
  const population = object(row.population);
  const milestones = object(row.milestones);
  return {
    id: String(row.id), title: String(row.title), url: registryUrl(row.url),
    phase: text(row.phase), status: text(row.status), studyType: text(row.studyType),
    conditions: texts(row.conditions), interventions: texts(row.interventions),
    enrollment: enrollment ? { count: count(enrollment.count), type: text(enrollment.type) } : null,
    population: population ? { sex: text(population.sex), minimumAge: text(population.minimumAge), maximumAge: text(population.maximumAge), eligibilityCriteria: text(population.eligibilityCriteria) } : null,
    outcomes: Array.isArray(row.outcomes) ? row.outcomes.map(value => {
      const item = object(value); if (!item || !text(item.role)) return invalid();
      return { role: String(item.role), measure: text(item.measure), timeFrame: text(item.timeFrame), description: text(item.description) };
    }) : null,
    arms: Array.isArray(row.arms) ? row.arms.map(value => {
      const item = object(value); if (!item) return invalid();
      return { label: text(item.label), type: text(item.type), description: text(item.description), interventions: texts(item.interventions) };
    }) : null,
    lastUpdated: text(row.lastUpdated), resultsAvailable: typeof row.resultsAvailable === "boolean" ? row.resultsAvailable : null,
    leadSponsor: text(row.leadSponsor),
    milestones: { firstPosted: registryDate(milestones?.firstPosted), start: registryDate(milestones?.start), completion: registryDate(milestones?.completion) },
    reportedResults: reportedResults(row.reportedResults),
    source: { id: String(source.id), url: registryUrl(source.url), retrievedAt: String(source.retrievedAt), recordHash: text(source.recordHash) },
  };
}
function summary(value: unknown): Array<{ label: string; count: number }> {
  if (!Array.isArray(value)) return invalid();
  return value.map(entry => {
    const item = object(entry); const number = count(item?.count);
    if (!item || !text(item.label) || number === null) return invalid();
    return { label: String(item.label), count: number };
  });
}

/** A title-scoped registry query with an optional refinement. */
export async function fetchZoneTrialWorkspace(zoneId: string, mode: ZoneTrialMode, query: string, signal?: AbortSignal): Promise<ZoneTrialWorkspace> {
  const q = query.trim();
  signal?.throwIfAborted();
  const value = object(await productRequest<unknown>(`/frontier/zones/${encodeURIComponent(zoneId)}/workspace?${new URLSearchParams({ function: mode, q })}`, "GET", undefined, { signal }));
  signal?.throwIfAborted();
  if (!value || !["ready", "empty", "unavailable", "needs-query"].includes(String(value.status)) || value.registry !== "clinicaltrials.gov"
    || !text(value.queriedAt) || !Array.isArray(value.records) || typeof value.truncated !== "boolean" || !texts(value.limitations)) return invalid();
  return {
    status: value.status as ZoneTrialWorkspace["status"], query: text(value.query), queriedAt: String(value.queriedAt), registry: "clinicaltrials.gov",
    totalMatches: count(value.totalMatches), truncated: value.truncated, records: value.records.map(trialRecord),
    phaseCounts: summary(value.phaseCounts), statusCounts: summary(value.statusCounts), limitations: texts(value.limitations)!,
  };
}

function invalidProduct(): never {
  throw new WebApiError("The product workspace response was unavailable.", { status: 502 });
}

function productFacts(value: unknown): ZoneProductFact[] {
  if (!Array.isArray(value)) return invalidProduct();
  return value.map(entry => {
    const row = object(entry);
    const id = text(row?.id);
    const title = text(row?.title);
    const source = text(row?.source);
    if (!row || !id || !title || !source) return invalidProduct();
    const dateKind = row.dateKind === "event" || row.dateKind === "published" || row.dateKind === "effective" ? row.dateKind : null;
    return {
      id, articleId: row.articleId === undefined ? id : text(row.articleId), title, source,
      date: text(row.date), dateKind, url: safeWebHref(text(row.url)),
      scopeUrl: safeWebHref(text(row.scopeUrl)),
      detail: text(row.detail), region: text(row.region), agency: text(row.agency), quote: text(row.quote),
      eventLabel: text(row.eventLabel),
      recommendationScope: row.recommendationScope === "product" || row.recommendationScope === "indication" ? row.recommendationScope : null,
      reimbursementStatus: row.status === "effective" || row.status === "announced" ? row.status : null,
    };
  });
}

function productSourceStatus(value: unknown): ZoneProductSourceStatus {
  return value === "available" || value === "unsupported" ? value : "unavailable";
}

/** Read the zone's stored profiles, or search the configured sources for one specific pair. */
export async function fetchZoneProductWorkspace(zoneId: string, signal?: AbortSignal, selection?: ZoneProductSearch): Promise<ZoneProductWorkspace> {
  const params = new URLSearchParams({ function: "product", ...selection });
  const value = object(await productRequest<unknown>(`/frontier/zones/${encodeURIComponent(zoneId)}/workspace?${params}`, "GET", undefined, { signal }));
  const coverage = object(value?.coverage);
  const itemsReviewed = count(coverage?.itemsReviewed);
  const unassigned = count(coverage?.unassigned);
  if (!value || !coverage || !Array.isArray(value.profiles) || itemsReviewed === null || unassigned === null || typeof coverage.truncated !== "boolean") return invalidProduct();
  const sources = object(value.sources);
  return {
    profiles: value.profiles.map(entry => {
      const row = object(entry);
      const id = text(row?.id);
      const product = text(row?.product);
      const indication = text(row?.indication);
      if (!row || !id || !product || !indication) return invalidProduct();
      return {
        id, product, indication,
        research: productFacts(row.research), approvals: productFacts(row.approvals),
        guidelines: productFacts(row.guidelines), reimbursement: productFacts(row.reimbursement),
      };
    }),
    coverage: { itemsReviewed, unassigned, truncated: coverage.truncated, supplementalTruncated: coverage.supplementalTruncated === true },
    ...(sources && { sources: { approvals: productSourceStatus(sources.approvals),
      guidelines: productSourceStatus(sources.guidelines), reimbursement: productSourceStatus(sources.reimbursement) } }),
  };
}
