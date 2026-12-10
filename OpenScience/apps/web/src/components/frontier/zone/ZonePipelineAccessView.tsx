import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { MenuSelect } from "@/components/ui/MenuSelect";
import { Tag } from "@/components/ui/Tag";
import type { ZoneTrialRecord } from "@/lib/evidenceZoneWorkspaceClient";
import {
  ACCESS_PIPELINE_STAGES,
  buildAccessPipelineAssets,
  loadStageOverrides,
  saveStageOverrides,
  summarizePipelineKpis,
  type AccessPipelineStage,
  type StageOverrideRecord,
} from "./nrdlPipelineModel";

/**
 * NRDL five-stage pipeline distribution, 5 portfolio KPIs, 6-factor traceable scorecard,
 * and audited manual stage override panel inside ① 管线总览.
 */
export function ZonePipelineAccessView({
  zoneId,
  records,
}: {
  zoneId: string;
  records: readonly ZoneTrialRecord[];
}) {
  const [stageFilter, setStageFilter] = useState<AccessPipelineStage | null>(null);
  const [overrides, setOverrides] = useState<Record<string, StageOverrideRecord>>(() => loadStageOverrides(zoneId));

  useEffect(() => {
    setOverrides(loadStageOverrides(zoneId));
  }, [zoneId]);

  const assets = useMemo(() => buildAccessPipelineAssets(records, overrides), [records, overrides]);
  const kpis = useMemo(() => summarizePipelineKpis(assets), [assets]);
  const visible = useMemo(
    () => (stageFilter ? assets.filter((item) => item.stage === stageFilter) : assets),
    [assets, stageFilter],
  );

  const setStage = (assetName: string, inferredStage: AccessPipelineStage, nextStage: AccessPipelineStage) => {
    setOverrides((current) => {
      const next = { ...current };
      if (nextStage === inferredStage) {
        delete next[assetName];
      } else {
        next[assetName] = { stage: nextStage, from: inferredStage, at: new Date().toLocaleString("zh-CN") };
      }
      saveStageOverrides(zoneId, next);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-2 [@container(min-width:44rem)]:grid-cols-5">
        {[
          { label: "在管品种总数", value: `${kpis.total}` },
          { label: "准入推进中", value: `${kpis.advancing}` },
          { label: "已进医保目录", value: `${kpis.inCatalog}` },
          { label: "高概率品种 (≥70)", value: `${kpis.highProb}` },
          { label: "组合平均评分", value: `${kpis.avgScore} 分` },
        ].map((kpi) => (
          <div key={kpi.label} className="rounded-card border border-faint bg-surface-2 px-3 py-2.5">
            <p className="text-caption text-text-3">{kpi.label}</p>
            <p className="mt-1 font-mono text-section font-semibold tabular-nums text-white">{kpi.value}</p>
          </div>
        ))}
      </div>

      <div role="group" aria-label="五类医保准入阶段分布" className="grid gap-2 [@container(min-width:44rem)]:grid-cols-5">
        {ACCESS_PIPELINE_STAGES.map((stage) => {
          const count = assets.filter((item) => item.stage === stage.key).length;
          const pressed = stageFilter === stage.key;
          return (
            <button
              key={stage.key}
              type="button"
              aria-pressed={pressed}
              onClick={() => setStageFilter(pressed ? null : stage.key)}
              className={`rounded-card border px-3 py-2 text-left transition-colors focus-visible:outline-focus ${
                pressed ? "border-accent bg-accent-soft" : "border-faint bg-surface-2 hover:border-border-control"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-semibold text-white">{stage.shortLabel}</span>
                <span className="font-mono text-caption font-semibold tabular-nums" style={{ color: stage.tone }}>{count}</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(count ? 12 : 0, Math.round((count / Math.max(1, assets.length)) * 100))}%`,
                    backgroundColor: stage.tone,
                  }}
                />
              </div>
            </button>
          );
        })}
      </div>

      <ul aria-label="准入管线六因子评分卡" className="space-y-3">
        {visible.map((asset) => {
          const stageMeta = ACCESS_PIPELINE_STAGES.find((s) => s.key === asset.stage);
          return (
            <li key={asset.id} className="zone-core-record-card rounded-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-ui font-semibold text-white">{asset.name}</h4>
                    <Tag tone={asset.totalScore >= 70 ? "accent" : "neutral"}>准入评分 {asset.totalScore}</Tag>
                    <Tag>{stageMeta?.label ?? asset.stage}</Tag>
                    <span className="text-caption text-text-3">最高 {asset.maxPhase} · {asset.trialCount} 项登记</span>
                  </div>
                  {asset.overrideNote && (
                    <p className="mt-1 text-caption text-accent">
                      人工修正留痕：{ACCESS_PIPELINE_STAGES.find((s) => s.key === asset.overrideNote?.from)?.shortLabel} → {stageMeta?.shortLabel}（{asset.overrideNote.at}）
                    </p>
                  )}
                </div>
                <div className="flex items-end gap-2">
                  <div className="w-40">
                    <MenuSelect
                      label="阶段人工修正"
                      value={asset.stage}
                      options={ACCESS_PIPELINE_STAGES.map((s) => ({ value: s.key, label: s.label }))}
                      onChange={(nextStage) => setStage(asset.name, asset.inferredStage, nextStage)}
                    />
                  </div>
                  {asset.overrideNote && (
                    <Button size="sm" variant="text" onClick={() => setStage(asset.name, asset.inferredStage, asset.inferredStage)}>
                      恢复推演
                    </Button>
                  )}
                </div>
              </div>

              <details className="mt-3">
                <summary className="cursor-pointer text-caption font-medium text-accent hover:underline">
                  查看 6 因子可追溯评分明细（非黑箱预测）
                </summary>
                <div className="mt-2.5 grid gap-2 [@container(min-width:40rem)]:grid-cols-3">
                  {asset.factors.map((factor) => (
                    <div key={factor.key} className="rounded-card border border-faint bg-surface-2 p-2.5">
                      <div className="flex items-center justify-between gap-2 text-caption">
                        <span className="font-semibold text-white">{factor.label}（{factor.weight}%）</span>
                        <span className="font-mono font-semibold tabular-nums text-accent">{factor.score}</span>
                      </div>
                      <p className="mt-1 text-caption text-text-3">{factor.basis}</p>
                    </div>
                  ))}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
