/**
 * NRDL five-stage pipeline distribution, 5 portfolio KPIs, 6-factor traceable access scorecard,
 * and manual stage override audit trail for ① 管线总览.
 */

import type { ZoneTrialRecord } from "@/lib/evidenceZoneWorkspaceClient";

export type AccessPipelineStage =
  | "pre-launch"
  | "missed-window"
  | "in-window"
  | "negotiated-active"
  | "routine-nrdl";

export const ACCESS_PIPELINE_STAGES: ReadonlyArray<{
  key: AccessPipelineStage;
  label: string;
  shortLabel: string;
  tone: string;
}> = [
  { key: "pre-launch", label: "未上市在研", shortLabel: "未上市在研", tone: "var(--info)" },
  { key: "missed-window", label: "非医保已过申报期", shortLabel: "已过申报期", tone: "var(--warn)" },
  { key: "in-window", label: "非医保在申报期", shortLabel: "在申报期", tone: "var(--accent)" },
  { key: "negotiated-active", label: "谈判目录协议期", shortLabel: "谈判协议期", tone: "var(--favorite)" },
  { key: "routine-nrdl", label: "常规医保", shortLabel: "常规医保", tone: "var(--ok)" },
];

export interface ScoreFactor {
  key: string;
  label: string;
  weight: number; // percentage 0..100
  score: number; // 0..100
  basis: string; // traceable source field summary
}

export interface PipelineAssetRow {
  id: string;
  name: string;
  inferredStage: AccessPipelineStage;
  stage: AccessPipelineStage;
  overrideNote?: { from: AccessPipelineStage; to: AccessPipelineStage; at: string };
  trialCount: number;
  maxPhase: string;
  hasResults: boolean;
  sponsors: string[];
  factors: ScoreFactor[];
  totalScore: number;
}

export interface StageOverrideRecord {
  stage: AccessPipelineStage;
  from: AccessPipelineStage;
  at: string;
}

export function loadStageOverrides(zoneId: string): Record<string, StageOverrideRecord> {
  try {
    const raw = window.localStorage.getItem(`evimed:pipeline-stage-overrides:${zoneId}`);
    return raw ? (JSON.parse(raw) as Record<string, StageOverrideRecord>) : {};
  } catch {
    return {};
  }
}

export function saveStageOverrides(zoneId: string, overrides: Record<string, StageOverrideRecord>) {
  try {
    window.localStorage.setItem(`evimed:pipeline-stage-overrides:${zoneId}`, JSON.stringify(overrides));
  } catch {
    // Ignore storage errors.
  }
}

function phaseRank(phase: string | null): number {
  if (!phase) return 0;
  const upper = phase.toUpperCase();
  if (upper.includes("PHASE4") || upper.includes("IV")) return 4;
  if (upper.includes("PHASE3") || upper.includes("III")) return 3;
  if (upper.includes("PHASE2") || upper.includes("II")) return 2;
  if (upper.includes("PHASE1") || upper.includes("I")) return 1;
  return 0;
}

function phaseDisplay(rank: number): string {
  return rank === 4 ? "IV 期" : rank === 3 ? "III 期" : rank === 2 ? "II 期" : rank === 1 ? "I 期" : "未明确";
}

function inferStageFromTrials(maxRank: number, hasResults: boolean, completedCount: number): AccessPipelineStage {
  if (maxRank >= 4) return "routine-nrdl";
  if (maxRank === 3 && hasResults) return "negotiated-active";
  if (maxRank === 3 && completedCount > 0) return "in-window";
  if (maxRank === 2 && completedCount > 0) return "missed-window";
  return "pre-launch";
}

/**
 * Derive traceable NRDL pipeline assets from the zone's real ClinicalTrials.gov records.
 * Every 6-factor score explicitly cites the underlying trial fields (phase, status, results, sponsors).
 */
export function buildAccessPipelineAssets(
  records: readonly ZoneTrialRecord[],
  overrides: Record<string, StageOverrideRecord>,
): PipelineAssetRow[] {
  const byDrug = new Map<string, ZoneTrialRecord[]>();
  for (const record of records) {
    const names = (record.interventions ?? []).map((item) => item.trim()).filter(Boolean);
    const keys = names.length ? names.slice(0, 2) : [record.id];
    for (const key of keys) {
      byDrug.set(key, [...(byDrug.get(key) ?? []), record]);
    }
  }

  const assets: PipelineAssetRow[] = [];
  for (const [name, list] of byDrug.entries()) {
    const maxRank = Math.max(0, ...list.map((r) => phaseRank(r.phase)));
    const hasResults = list.some((r) => r.resultsAvailable === true);
    const completedCount = list.filter((r) => r.status === "COMPLETED").length;
    const activeCount = list.filter((r) => r.status === "RECRUITING" || r.status === "ACTIVE_NOT_RECRUITING").length;
    const sponsors = [...new Set(list.map((r) => r.leadSponsor).filter((s): s is string => Boolean(s)))].slice(0, 3);
    const inferredStage = inferStageFromTrials(maxRank, hasResults, completedCount);
    const override = overrides[name];
    const stage = override?.stage ?? inferredStage;

    const factors: ScoreFactor[] = [
      {
        key: "evidence",
        label: "临床证据强度",
        weight: 25,
        score: Math.min(100, 35 + maxRank * 14 + (hasResults ? 15 : 0)),
        basis: `最高分期 ${phaseDisplay(maxRank)} · ${hasResults ? "已报告登记结果" : "结果待公布"}`,
      },
      {
        key: "maturity",
        label: "研发与上市成熟度",
        weight: 20,
        score: Math.min(100, 30 + completedCount * 20 + (maxRank >= 3 ? 25 : 0)),
        basis: `${list.length} 项登记 · 已完成 ${completedCount} 项`,
      },
      {
        key: "activity",
        label: "临床推进活跃度",
        weight: 15,
        score: Math.min(100, 40 + activeCount * 22 + list.length * 6),
        basis: `在研/招募中 ${activeCount} 项`,
      },
      {
        key: "competition",
        label: "同类竞争格局",
        weight: 15,
        score: Math.max(40, 88 - Math.min(40, byDrug.size * 3)),
        basis: `当前专区识别 ${byDrug.size} 个在研干预品种`,
      },
      {
        key: "sponsor",
        label: "申办方执行基础",
        weight: 15,
        score: sponsors.length > 0 ? Math.min(92, 62 + sponsors.length * 10) : 50,
        basis: sponsors.length ? sponsors.join(" / ") : "申办方未明确",
      },
      {
        key: "pathway",
        label: "准入窗口适配度",
        weight: 10,
        score: stage === "routine-nrdl" ? 95 : stage === "negotiated-active" ? 86 : stage === "in-window" ? 78 : stage === "missed-window" ? 58 : 48,
        basis: `当前阶段：${ACCESS_PIPELINE_STAGES.find((s) => s.key === stage)?.label ?? stage}`,
      },
    ];

    const totalScore = Math.round(factors.reduce((sum, f) => sum + (f.score * f.weight) / 100, 0));
    assets.push({
      id: name,
      name,
      inferredStage,
      stage,
      overrideNote: override ? { from: override.from, to: override.stage, at: override.at } : undefined,
      trialCount: list.length,
      maxPhase: phaseDisplay(maxRank),
      hasResults,
      sponsors,
      factors,
      totalScore,
    });
  }

  return assets.sort((a, b) => b.totalScore - a.totalScore || b.trialCount - a.trialCount || a.name.localeCompare(b.name, "zh"));
}

export function summarizePipelineKpis(assets: readonly PipelineAssetRow[]) {
  const total = assets.length;
  const advancing = assets.filter((a) => a.stage === "in-window" || a.stage === "missed-window").length;
  const inCatalog = assets.filter((a) => a.stage === "negotiated-active" || a.stage === "routine-nrdl").length;
  const highProb = assets.filter((a) => a.totalScore >= 70).length;
  const avgScore = total ? Math.round(assets.reduce((sum, a) => sum + a.totalScore, 0) / total) : 0;
  return { total, advancing, inCatalog, highProb, avgScore };
}
