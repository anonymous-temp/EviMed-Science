import type { FrontierHotEvent, FrontierPrimaryKind } from "@/lib/frontierClient";

export type ObservatoryWaveband = "all" | "paper" | "official" | "guideline" | "label";

export interface ObservatoryStar {
  readonly event: FrontierHotEvent;
  readonly id: string;
  readonly rank: number;
  readonly group: FrontierPrimaryKind | "other";
  readonly groupLabel: string;
  readonly order: number;
  readonly sx: number;
  readonly sy: number;
  readonly radius: number;
  readonly raLabel: string;
  readonly decLabel: string;
  readonly azimuthLabel: string;
  readonly isNova: boolean;
  readonly satelliteCount: number;
  readonly trend: readonly number[];
}

export interface ObservatoryLink {
  readonly fromId: string;
  readonly toId: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

export interface ObservatoryModel {
  readonly stars: readonly ObservatoryStar[];
  readonly links: readonly ObservatoryLink[];
}

export const WAVEBAND_LABELS: Readonly<Record<ObservatoryWaveband, string>> = {
  all: "全天域",
  paper: "顶刊论文",
  official: "监管审批",
  guideline: "临床指南",
  label: "安全警示",
};

export const GROUP_LABELS: Readonly<Record<FrontierPrimaryKind | "other", string>> = {
  paper: "顶刊论文",
  official: "监管审批",
  guideline: "临床指南",
  label: "安全警示",
  other: "前沿综合",
};

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

const GROUP_SECTOR: Readonly<Record<FrontierPrimaryKind | "other", number>> = {
  paper: -Math.PI * 0.68,
  official: -Math.PI * 0.18,
  guideline: Math.PI * 0.76,
  label: Math.PI * 0.34,
  other: Math.PI * 0.08,
};

function formatCelestial(sx: number, sy: number) {
  const raTotal = (((14 + sx * 5.2) % 24) + 24) % 24;
  const raH = Math.floor(raTotal);
  const raM = Math.floor((raTotal - raH) * 60);
  const dec = Math.round(-sy * 54 + 14);
  const az = Math.round((((Math.atan2(sy, sx) * 180) / Math.PI + 450) % 360));
  const alt = Math.max(18, Math.min(86, Math.round(82 - Math.hypot(sx, sy) * 62)));
  return {
    raLabel: `${String(raH).padStart(2, "0")}h${String(raM).padStart(2, "0")}m`,
    decLabel: `${dec >= 0 ? "+" : ""}${dec}°`,
    azimuthLabel: `方位 ${String(az).padStart(3, "0")}° · 仰角 ${alt}°`,
  };
}

/**
 * Project up to 14 supplied hot events onto a deterministic celestial dome.
 * Coordinates stay anchored to first-seen order and stable id so reranking never scatters stars.
 */
export function buildObservatoryModel(
  events: readonly FrontierHotEvent[],
  orderById?: ReadonlyMap<string, number>,
): ObservatoryModel {
  const capped = events.slice(0, 14);
  if (!capped.length) return { stars: [], links: [] };

  const maxHeat = Math.max(1, ...capped.map(e => e.heat ?? e.reportCount * 4));
  const ordered = capped
    .map((event, index) => ({
      event,
      order: orderById?.get(event.id) ?? index,
      seed: hashString(event.id),
    }))
    .sort((a, b) => a.order - b.order || a.event.id.localeCompare(b.event.id));

  const groupIndex = new Map<string, number>();
  const rawPositions = ordered.map(({ event, seed }, idx) => {
    const group: FrontierPrimaryKind | "other" = event.primary ?? "other";
    const slot = groupIndex.get(group) ?? 0;
    groupIndex.set(group, slot + 1);

    const sectorAngle = GROUP_SECTOR[group];
    const spread = (slot % 2 === 0 ? 1 : -1) * Math.ceil(slot / 2) * 0.62 + (seed - 0.5) * 0.28;
    const angle = sectorAngle + spread;
    const ring = 0.22 + ((idx * 0.6180339887) % 1) * 0.26;
    return {
      x: Math.max(-0.56, Math.min(0.42, Math.cos(angle) * ring * 1.28)),
      y: Math.max(-0.34, Math.min(0.34, Math.sin(angle) * ring * 0.96)),
    };
  });

  // Deterministic elliptical repulsion keeps stars and their horizontal callout labels cleanly separated.
  const minDx = 0.34;
  const minDy = 0.19;
  for (let pass = 0; pass < 24; pass++) {
    for (let i = 0; i < rawPositions.length; i++) {
      for (let j = i + 1; j < rawPositions.length; j++) {
        const a = rawPositions[i];
        const b = rawPositions[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
          dx = 0.01 * (j - i);
          dy = 0.01;
        }
        const nx = dx / minDx;
        const ny = dy / minDy;
        const dist = Math.hypot(nx, ny);
        if (dist < 1) {
          const push = (1 - dist) * 0.42;
          const ux = nx / dist;
          const uy = ny / dist;
          a.x = Math.max(-0.58, Math.min(0.44, a.x - ux * minDx * push));
          a.y = Math.max(-0.35, Math.min(0.35, a.y - uy * minDy * push));
          b.x = Math.max(-0.58, Math.min(0.44, b.x + ux * minDx * push));
          b.y = Math.max(-0.35, Math.min(0.35, b.y + uy * minDy * push));
        }
      }
    }
  }

  const stars: ObservatoryStar[] = ordered.map(({ event, order }, idx) => {
    const group: FrontierPrimaryKind | "other" = event.primary ?? "other";
    const sx = Number(rawPositions[idx].x.toFixed(4));
    const sy = Number(rawPositions[idx].y.toFixed(4));

    const energy = (event.heat ?? event.reportCount * 4) / maxHeat;
    const radius = 3.2 + Math.min(1, Math.max(0, energy)) * 4.4;
    const coords = formatCelestial(sx, sy);
    const reports = event.period?.reports ?? event.reportCount;
    const sources = event.period?.institutions ?? event.sourceCount72h;
    const isNova = event.rankChange === "new" || (typeof event.rankChange === "number" && event.rankChange >= 2) || event.rank === 1;
    const trend = (event.trend ?? [])
      .map(pt => pt.heat)
      .filter((v): v is number => v !== null && Number.isFinite(v));

    return {
      event,
      id: event.id,
      rank: event.rank,
      group,
      groupLabel: GROUP_LABELS[group],
      order,
      sx,
      sy,
      radius,
      ...coords,
      isNova,
      satelliteCount: Math.min(8, Math.max(0, sources > 0 ? sources : reports > 1 ? Math.min(6, reports) : 0)),
      trend,
    };
  });

  stars.sort((a, b) => a.rank - b.rank || a.order - b.order);

  const links: ObservatoryLink[] = [];
  const seen = new Set<string>();
  const addLink = (a: ObservatoryStar, b: ObservatoryStar) => {
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
    if (seen.has(key) || a.id === b.id) return;
    seen.add(key);
    links.push({ fromId: a.id, toId: b.id, fromX: a.sx, fromY: a.sy, toX: b.sx, toY: b.sy });
  };

  for (let i = 0; i < stars.length; i++) {
    const current = stars[i];
    const sameGroup = stars.find((other, j) => j > i && other.group === current.group);
    if (sameGroup) addLink(current, sameGroup);
    if (i + 1 < Math.min(4, stars.length)) addLink(current, stars[i + 1]);
  }

  return { stars, links };
}

export function starMatchesWaveband(star: ObservatoryStar, waveband: ObservatoryWaveband): boolean {
  return waveband === "all" || star.group === waveband;
}
