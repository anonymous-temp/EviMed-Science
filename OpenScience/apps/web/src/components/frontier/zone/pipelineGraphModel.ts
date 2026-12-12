import { LAYOUT_HEIGHT, LAYOUT_WIDTH, unitHash } from "@/components/charts/map/layout";
import type { ZoneTrialRecord } from "@/lib/evidenceZoneWorkspaceClient";
import type { MapEdge, MapNode } from "@/lib/memoryMapClient";

export type PipelineNodeKind = "zone" | "phase" | "trial" | "intervention" | "sponsor";

export type PipelineStatusTone = "live" | "done" | "pending" | "stop" | "neutral";

export const PIPELINE_PHASE_RANK: Readonly<Record<string, number>> = {
  EARLY_PHASE1: 1,
  PHASE1: 2,
  "PHASE1 / PHASE2": 3,
  PHASE2: 4,
  "PHASE2 / PHASE3": 5,
  PHASE3: 6,
  PHASE4: 7,
  NA: 8,
  未明确: 9,
};

export function pipelinePhaseSortKey(raw: string): number {
  return PIPELINE_PHASE_RANK[raw] ?? 50;
}

export function pipelineStatusTone(status: string | null): PipelineStatusTone {
  if (!status) return "neutral";
  if (status === "RECRUITING" || status === "ENROLLING_BY_INVITATION") return "live";
  if (status === "COMPLETED" || status === "ACTIVE_NOT_RECRUITING") return "done";
  if (status === "NOT_YET_RECRUITING") return "pending";
  if (status === "SUSPENDED" || status === "TERMINATED" || status === "WITHDRAWN") return "stop";
  return "neutral";
}

export type PipelineNodeMeta =
  | { kind: "zone"; title: string; trialCount: number; phaseCount: number; interventionCount: number; sponsorCount: number }
  | { kind: "phase"; rawPhase: string; label: string; trials: ZoneTrialRecord[] }
  | { kind: "trial"; trial: ZoneTrialRecord; phaseRaw: string; phaseLabel: string; statusTone: PipelineStatusTone }
  | { kind: "intervention"; name: string; trials: ZoneTrialRecord[] }
  | { kind: "sponsor"; name: string; trials: ZoneTrialRecord[] };

export interface PipelineGraph {
  nodes: MapNode[];
  edges: MapEdge[];
  positions: Map<string, [number, number]>;
  byId: Map<string, MapNode>;
  metaById: Map<string, PipelineNodeMeta>;
  counts: { trials: number; phases: number; interventions: number; sponsors: number };
}

const MAX_INTERVENTIONS = 14;
const MAX_SPONSORS = 10;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const PLACEBO_NOISE = /^(placebo|saline|normal saline|sham|standard of care|usual care|no intervention|observation|control|安慰剂|生理盐水|常规治疗)$/i;

function normalizeKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanInterventionName(raw: string): string | null {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed || PLACEBO_NOISE.test(trimmed)) return null;
  return trimmed;
}

function enrollmentWeight(trial: ZoneTrialRecord): number {
  const n = trial.enrollment?.count;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return trial.resultsAvailable ? 0.65 : 0.4;
  return Math.min(1, Math.max(0.32, Math.log10(n + 10) / 3.6 + (trial.resultsAvailable ? 0.14 : 0)));
}

/**
 * Deterministic radial stage-gate constellation builder for the Evidence Zone Pipeline Overview.
 *
 * Layout grammar:
 * - Zone core sits at the exact center (`LAYOUT_WIDTH / 2`, `LAYOUT_HEIGHT / 2`).
 * - Clinical phase hubs sit on an ordered progression ellipse clockwise from top-left (`Early I -> IV`),
 *   so researchers immediately perceive clinical maturity progression around the zone.
 * - Each trial star orbits its clinical phase hub on a golden-angle sunflower spiral (heaviest / largest
 *   enrollment and results-available trials nearest the hub).
 * - Deduplicated intervention entities and lead sponsor beacons stand on the outer constellation ring near
 *   the mean bearing of their connected trials, with angular separation to avoid overlapping labels.
 */
export function buildPipelineGraph({
  zoneTitle,
  records,
  formatLabel,
}: {
  zoneTitle?: string;
  records: readonly ZoneTrialRecord[];
  formatLabel: (value: string | null) => string;
}): PipelineGraph {
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const positions = new Map<string, [number, number]>();
  const metaById = new Map<string, PipelineNodeMeta>();

  const cx = LAYOUT_WIDTH / 2;
  const cy = LAYOUT_HEIGHT / 2;

  const phaseMap = new Map<string, ZoneTrialRecord[]>();
  const interventionMap = new Map<string, { display: string; trials: ZoneTrialRecord[] }>();
  const sponsorMap = new Map<string, { display: string; trials: ZoneTrialRecord[] }>();

  for (const trial of records) {
    const rawPhase = trial.phase ?? "未明确";
    const list = phaseMap.get(rawPhase);
    if (list) list.push(trial);
    else phaseMap.set(rawPhase, [trial]);

    const seenInterventions = new Set<string>();
    for (const rawInt of trial.interventions ?? []) {
      const cleaned = cleanInterventionName(rawInt);
      if (!cleaned) continue;
      const key = normalizeKey(cleaned);
      if (seenInterventions.has(key)) continue;
      seenInterventions.add(key);
      const entry = interventionMap.get(key);
      if (entry) entry.trials.push(trial);
      else interventionMap.set(key, { display: cleaned, trials: [trial] });
    }

    const rawSponsor = trial.leadSponsor?.trim();
    if (rawSponsor) {
      const key = normalizeKey(rawSponsor);
      const entry = sponsorMap.get(key);
      if (entry) entry.trials.push(trial);
      else sponsorMap.set(key, { display: rawSponsor, trials: [trial] });
    }
  }

  const phases = [...phaseMap.entries()].sort(
    ([leftPhase, leftTrials], [rightPhase, rightTrials]) =>
      pipelinePhaseSortKey(leftPhase) - pipelinePhaseSortKey(rightPhase) ||
      rightTrials.length - leftTrials.length ||
      leftPhase.localeCompare(rightPhase, "zh-CN"),
  );

  // Rank interventions & sponsors by connected trial count so the outer ring stays readable.
  const interventions = [...interventionMap.entries()]
    .sort(([, a], [, b]) => b.trials.length - a.trials.length || a.display.localeCompare(b.display, "en"))
    .slice(0, MAX_INTERVENTIONS);

  const sponsors = [...sponsorMap.entries()]
    .sort(([, a], [, b]) => b.trials.length - a.trials.length || a.display.localeCompare(b.display, "en"))
    .slice(0, MAX_SPONSORS);

  const zoneId = "you:zone";
  const zoneLabel = zoneTitle?.trim() || "本专区管线";
  nodes.push({
    id: zoneId,
    type: "you",
    label: zoneLabel,
    weight: 1,
    count: records.length,
  });
  positions.set(zoneId, [cx, cy]);
  metaById.set(zoneId, {
    kind: "zone",
    title: zoneLabel,
    trialCount: records.length,
    phaseCount: phases.length,
    interventionCount: interventions.length,
    sponsorCount: sponsors.length,
  });

  // Arrange phase hubs along an ordered clockwise ellipse around the zone core.
  const phaseWeights = phases.map(([, list]) => Math.sqrt(list.length + 2.2));
  const totalPhaseWeight = phaseWeights.reduce((sum, w) => sum + w, 0) || 1;
  let sweep = -Math.PI * 0.72;
  const rxPhase = LAYOUT_WIDTH * 0.255;
  const ryPhase = LAYOUT_HEIGHT * 0.235;

  const trialPos = new Map<string, [number, number]>();

  phases.forEach(([rawPhase, phaseTrials], idx) => {
    const share = (phaseWeights[idx]! / totalPhaseWeight) * Math.PI * 2;
    const angle = phases.length === 1 ? -Math.PI / 2 : sweep + share * 0.5;
    sweep += share;

    const px = cx + Math.cos(angle) * rxPhase;
    const py = cy + Math.sin(angle) * ryPhase;
    const phaseId = `phase:${rawPhase}`;
    const phaseLabel = formatLabel(rawPhase === "未明确" ? null : rawPhase);
    const displayLabel = rawPhase === "未明确" ? "分期未明确" : phaseLabel;

    nodes.push({
      id: phaseId,
      type: "project",
      label: displayLabel,
      count: phaseTrials.length,
      weight: Math.min(1, 0.45 + phaseTrials.length / Math.max(1, records.length)),
      group: "phase",
    });
    positions.set(phaseId, [px, py]);
    metaById.set(phaseId, { kind: "phase", rawPhase, label: displayLabel, trials: phaseTrials });
    edges.push({ id: `e:${zoneId}->${phaseId}`, from: zoneId, to: phaseId, type: "belongs-to" });

    // Place each trial around its phase hub on a deterministic golden-angle spiral.
    const sortedTrials = [...phaseTrials].sort(
      (a, b) =>
        enrollmentWeight(b) - enrollmentWeight(a) ||
        a.id.localeCompare(b.id),
    );
    const turn = angle + unitHash(phaseId, 3) * 0.6;
    const spacing = sortedTrials.length > 6 ? 40 : 48;

    sortedTrials.forEach((trial, order) => {
      const trialId = `trial:${trial.id}`;
      const r = spacing * Math.sqrt(order + 1.35);
      const theta = order * GOLDEN_ANGLE + turn;
      const tx = Math.max(48, Math.min(LAYOUT_WIDTH - 48, px + Math.cos(theta) * r));
      const ty = Math.max(48, Math.min(LAYOUT_HEIGHT - 48, py + Math.sin(theta) * r * 0.84));
      const tone = pipelineStatusTone(trial.status);
      const weight = enrollmentWeight(trial);

      nodes.push({
        id: trialId,
        type: "memory",
        subtype: trial.resultsAvailable === true ? "decision" : undefined,
        state: tone === "stop" ? "check" : "current",
        label: trial.id,
        description: trial.title,
        at: trial.milestones?.completion?.date ?? trial.lastUpdated ?? null,
        projectId: rawPhase,
        weight,
        group: `trial:${tone}`,
      });
      positions.set(trialId, [tx, ty]);
      trialPos.set(trialId, [tx, ty]);
      metaById.set(trialId, { kind: "trial", trial, phaseRaw: rawPhase, phaseLabel: displayLabel, statusTone: tone });
      edges.push({ id: `e:${phaseId}->${trialId}`, from: phaseId, to: trialId, type: "belongs-to" });
    });
  });

  // Helper to place outer ring satellites (interventions & sponsors) near their connected trials with collision separation.
  const placeOuterNodes = (
    items: Array<{ id: string; angle: number }>,
    rx: number,
    ry: number,
    minAngleGap: number,
  ) => {
    const sorted = [...items].sort((a, b) => a.angle - b.angle || a.id.localeCompare(b.id));
    const placed: Array<{ id: string; angle: number }> = [];
    for (const item of sorted) {
      let a = item.angle;
      for (const prev of placed) {
        if (Math.abs(a - prev.angle) < minAngleGap) {
          a = prev.angle + minAngleGap;
        }
      }
      placed.push({ id: item.id, angle: a });
      const x = Math.max(52, Math.min(LAYOUT_WIDTH - 52, cx + Math.cos(a) * rx));
      const y = Math.max(52, Math.min(LAYOUT_HEIGHT - 52, cy + Math.sin(a) * ry));
      positions.set(item.id, [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    }
  };

  const meanAngleFor = (trials: readonly ZoneTrialRecord[], seed: string): number => {
    let sx = 0;
    let sy = 0;
    for (const trial of trials) {
      const p = trialPos.get(`trial:${trial.id}`);
      if (!p) continue;
      sx += p[0] - cx;
      sy += p[1] - cy;
    }
    if (Math.hypot(sx, sy) < 1) return unitHash(seed, 11) * Math.PI * 2 - Math.PI;
    return Math.atan2(sy, sx);
  };

  const interventionAngles: Array<{ id: string; angle: number }> = [];
  for (const [key, entry] of interventions) {
    const id = `intervention:${key}`;
    nodes.push({
      id,
      type: "entity",
      label: entry.display,
      count: entry.trials.length,
      weight: Math.min(1, 0.4 + entry.trials.length * 0.14),
      group: "intervention",
    });
    metaById.set(id, { kind: "intervention", name: entry.display, trials: entry.trials });
    interventionAngles.push({ id, angle: meanAngleFor(entry.trials, id) });
    for (const trial of entry.trials) {
      edges.push({ id: `e:trial:${trial.id}->${id}`, from: `trial:${trial.id}`, to: id, type: "relates", label: "干预" });
    }
  }
  placeOuterNodes(interventionAngles, LAYOUT_WIDTH * 0.425, LAYOUT_HEIGHT * 0.395, 0.24);

  const sponsorAngles: Array<{ id: string; angle: number }> = [];
  for (const [key, entry] of sponsors) {
    const id = `sponsor:${key}`;
    nodes.push({
      id,
      type: "document",
      label: entry.display,
      count: entry.trials.length,
      weight: Math.min(1, 0.38 + entry.trials.length * 0.14),
      group: "sponsor",
    });
    metaById.set(id, { kind: "sponsor", name: entry.display, trials: entry.trials });
    sponsorAngles.push({ id, angle: meanAngleFor(entry.trials, id) + 0.12 });
    for (const trial of entry.trials) {
      edges.push({ id: `e:trial:${trial.id}->${id}`, from: `trial:${trial.id}`, to: id, type: "rests-on", label: "申办" });
    }
  }
  placeOuterNodes(sponsorAngles, LAYOUT_WIDTH * 0.455, LAYOUT_HEIGHT * 0.43, 0.28);

  const byId = new Map(nodes.map((node) => [node.id, node]));
  return {
    nodes,
    edges,
    positions,
    byId,
    metaById,
    counts: {
      trials: records.length,
      phases: phases.length,
      interventions: interventions.length,
      sponsors: sponsors.length,
    },
  };
}

/** Map pipeline constellation nodes to `ringPalette` semantic tones. */
export function pipelineNodeTone(node: MapNode): string | undefined {
  if (node.type === "you") return "you";
  if (node.group === "phase") return "hub";
  if (node.group === "intervention") return "entity";
  if (node.group === "sponsor") return "document";
  switch (node.group) {
    case "trial:live": return "method";
    case "trial:done": return "fact";
    case "trial:pending": return "about";
    case "trial:stop": return "correction";
    case "trial:neutral": return "replaced";
    default: return undefined;
  }
}
