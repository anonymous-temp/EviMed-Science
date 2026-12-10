/** Canvas coordinates, clockwise from +X. All lengths in the model are multiples of the base radius. */
export const RING_RADII = { core: 0.66, band: 0.96, field: 1.35, ruler: 1.365 } as const;
const GROUPS = ["paper", "official", "guideline", "label", "other"] as const;
const TAU = Math.PI * 2;
const START = -Math.PI / 2;

export interface RingSignal {
  id: string;
  title: string;
  group: string;
  /** Arrival order. The signal ID breaks ties, so re-ranking cannot shuffle the ring. */
  order: number;
  heat: number | null;
  reports: number;
  /** Oldest first. A missing observation keeps its slot. */
  trend: readonly (number | null)[];
}

export interface RingPoint { x: number; y: number }
export interface RingSector {
  signal: RingSignal;
  start: number;
  end: number;
  angle: number;
  tickRadius: number;
}
export interface RingNode extends RingPoint {
  id: string;
  signalId: string;
  angle: number;
  radius: number;
}
export interface RingLink {
  signalId: string;
  from: RingPoint;
  control: RingPoint;
  to: RingPoint;
}
export interface RingModel {
  sectors: RingSector[];
  nodes: RingNode[];
  links: RingLink[];
}

export function polar(radius: number, angle: number): RingPoint {
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
}

export function ringRadius(width: number, height: number) {
  return Math.max(0, Math.min(width, height) / 2 - 6) / RING_RADII.ruler;
}

function makeNode(id: string, signalId: string, radius: number, angle: number): RingNode {
  return { id, signalId, radius, angle, ...polar(radius, angle) };
}

/** Allocate the full circle to the populated source kinds, in a fixed order and proportional to their membership. */
export function buildRingModel(signals: readonly RingSignal[]): RingModel {
  const model: RingModel = { sectors: [], nodes: [], links: [] };
  if (!signals.length) return model;
  const groups = GROUPS.map((): RingSignal[] => []);
  let maxReports = 1;
  for (const signal of signals) {
    const group = GROUPS.findIndex(kind => kind === signal.group);
    groups[group < 0 ? GROUPS.length - 1 : group].push(signal);
    maxReports = Math.max(maxReports, signal.reports);
  }
  const groupGap = 0.055;
  const groupCount = groups.filter(members => members.length).length;
  const cellWidth = (TAU - groupCount * groupGap) / signals.length;
  const cellGap = Math.min(0.016, cellWidth * 0.1);
  let groupStart = START + groupGap / 2;
  for (const members of groups) {
    if (!members.length) continue;
    members.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    members.forEach((signal, ordinal) => {
      const cellStart = groupStart + ordinal * cellWidth;
      const start = cellStart + cellGap / 2;
      const end = cellStart + cellWidth - cellGap / 2;
      const angle = (start + end) / 2;
      const tickRadius = 1.02 + (RING_RADII.field - 1.02) * Math.max(0, signal.reports) / maxReports;
      model.sectors.push({ signal, start, end, angle, tickRadius });

      const root = makeNode(signal.id + ":event", signal.id, 0.54, angle);
      model.nodes.push(root);
      model.links.push({ signalId: signal.id, from: root, control: polar(0.60, angle + cellWidth * 0.14), to: polar(RING_RADII.core, angle) });
      const span = end - start;
      const last = Math.max(1, signal.trend.length - 1);
      signal.trend.forEach((value, i) => {
        if (value === null || !Number.isFinite(value)) return;
        const phase = signal.trend.length === 1 ? 0.5 : i / last;
        const sampleAngle = angle + (phase - 0.5) * span * 0.86;
        const sample = makeNode(signal.id + ":sample:" + i, signal.id, 0.18 + 0.23 * phase, sampleAngle);
        model.nodes.push(sample);
        model.links.push({ signalId: signal.id, from: sample, control: polar(0.33, sampleAngle - 0.55 * span), to: root });
      });
    });
    groupStart += cellWidth * members.length + groupGap;
  }
  return model;
}

/** Distance squared from a polar point to a radial line segment (after projection onto the segment). */
function spokeDistance(radius: number, angle: number, spokeAngle: number, inner: number, outer: number) {
  const along = radius * Math.cos(angle - spokeAngle);
  const across = radius * Math.sin(angle - spokeAngle);
  const nearest = Math.max(inner, Math.min(outer, along));
  return (along - nearest) ** 2 + across ** 2;
}

/** Pick the nearest actual node, wedge or radial tick. Tolerance is always in CSS pixels. */
export function hitTest(model: RingModel, x: number, y: number, cx: number, cy: number, radius: number, tolerance = 14): string | null {
  if (!(radius > 0)) return null;
  const dx = (x - cx) / radius;
  const dy = (y - cy) / radius;
  const r = Math.hypot(dx, dy);
  const margin = tolerance / radius;
  if (r > RING_RADII.field + margin) return null;
  let theta = Math.atan2(dy, dx);
  if (theta < START) theta += TAU;
  let best = Infinity;
  let id: string | null = null;
  const consider = (distance: number, candidate: string) => {
    if (distance <= margin * margin && distance < best) {
      best = distance;
      id = candidate;
    }
  };
  if (r <= RING_RADII.core + margin) {
    for (const node of model.nodes) consider((dx - node.x) ** 2 + (dy - node.y) ** 2, node.signalId);
  }
  if (r >= RING_RADII.core - margin) {
    for (const sector of model.sectors) {
      const inner = RING_RADII.core, outer = RING_RADII.band;
      const inWedge = theta >= sector.start && theta <= sector.end;
      const distance = inWedge ? Math.max(inner - r, r - outer, 0) ** 2
        : Math.min(spokeDistance(r, theta, sector.start, inner, outer), spokeDistance(r, theta, sector.end, inner, outer));
      consider(distance, sector.signal.id);
      consider(spokeDistance(r, theta, sector.angle, outer, sector.tickRadius), sector.signal.id);
    }
  }
  return id;
}
