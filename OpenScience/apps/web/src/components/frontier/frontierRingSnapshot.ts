import type { FrontierHotEvent } from "@/lib/frontierClient";
import type { RingSignal } from "./ring/ringModel";

interface FrontierRingSnapshot {
  events: readonly FrontierHotEvent[];
  signals: RingSignal[];
  nextArrival: number;
  revision: number;
  pulse: { id: string; revision: number } | null;
}

/** Preserve first-seen order across rerankings when the source does not supply a firstAt. */
export function frontierRingSnapshot(events: readonly FrontierHotEvent[], previous?: FrontierRingSnapshot): FrontierRingSnapshot {
  let nextArrival = previous?.nextArrival ?? 0;
  const known = new Map(previous?.signals.map(signal => [signal.id, signal]));
  const revision = (previous?.revision ?? 0) + 1;
  let pulse: FrontierRingSnapshot["pulse"] = null;
  const signals = events.map(event => {
    const before = known.get(event.id);
    const firstAt = Date.parse(event.firstAt ?? "");
    // Unknown dates follow dated events in their observed arrival order.
    const order = Number.isFinite(firstAt) ? firstAt : before?.order ?? 1e15 + nextArrival++;
    const reports = event.period?.reports ?? event.reportCount;
    if (!pulse && known.size && (!before || reports > before.reports || event.heat !== before.heat)) {
      pulse = { id: event.id, revision };
    }
    return {
      id: event.id, title: event.title, group: event.primary ?? "other", order,
      heat: event.heat, reports, trend: event.trend?.map(point => point.heat) ?? [],
    };
  });
  return { events, signals, revision, pulse, nextArrival };
}
