import { useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { Radar } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import type { ZoneDetail } from "@/lib/evidenceTopicClient";
import { ZONE_CORE_FUNCTIONS, ZONE_CORE_GROUPS, zoneCoreHref, type ZoneCoreFunctionKey } from "./zoneCoreFunctions";

type WingSide = "left" | "right";
type StationCoord = { side: WingSide; x: number; y: number; anchorX: number };

/**
 * Dual-wing optical constellation coordinates (percentage of stage):
 * Left wing = research & discovery; Right wing = policy, access & evidence delivery.
 * Preserves `ZONE_CORE_FUNCTIONS` DOM/keyboard order while routing clean cubic Bézier
 * conduits from the central hub directly into each station's icon anchor (zero text crossing).
 */
const STATION_COORDS: Readonly<Record<ZoneCoreFunctionKey, StationCoord>> = {
  pipeline: { side: "left", x: 30, y: 16, anchorX: 31 },
  product: { side: "left", x: 25, y: 38.5, anchorX: 26 },
  comparison: { side: "left", x: 25, y: 61.5, anchorX: 26 },
  congress: { side: "left", x: 30, y: 84, anchorX: 31 },
  directory: { side: "right", x: 70, y: 16, anchorX: 69 },
  access: { side: "right", x: 75, y: 38.5, anchorX: 74 },
  policy: { side: "right", x: 75, y: 61.5, anchorX: 74 },
  package: { side: "right", x: 70, y: 84, anchorX: 69 },
};

const modules = ZONE_CORE_FUNCTIONS.map((feature, index) => {
  const coord = STATION_COORDS[feature.key];
  const hubX = coord.side === "left" ? 43.5 : 56.5;
  const ctrl1X = coord.side === "left" ? 39 : 61;
  const ctrl2X = coord.side === "left" ? 36 : 64;
  // ViewBox 1000 x 440 maps 1% -> 10px in X, 4.4px in Y
  const sx = hubX * 10;
  const sy = 220;
  const ex = coord.anchorX * 10;
  const ey = coord.y * 4.4;
  const c1x = ctrl1X * 10;
  const c2x = ctrl2X * 10;
  const path = `M ${sx} ${sy} C ${c1x} ${sy} ${c2x} ${ey} ${ex} ${ey}`;
  const bearing = index * 45;
  return { feature, coord, path, bearing };
});

/** Canonical stage percentage coordinates for each module station, shared with the zoom transition. */
export function orbitStationPosition(key: ZoneCoreFunctionKey | undefined): { x: number; y: number } {
  const coord = key ? STATION_COORDS[key] : undefined;
  return coord ? { x: coord.anchorX, y: coord.y } : { x: 50, y: 50 };
}

/** A dual-wing optical constellation of eight native module links around the zone's own core. */
export function ZoneCoreNavigation({
  path,
  zone,
  heading = "核心功能",
  returningFrom,
  onSelect,
}: {
  path: string;
  zone: ZoneDetail;
  heading?: string;
  /** When returning from a module, pull the camera smoothly back out from that station's coordinates. */
  returningFrom?: ZoneCoreFunctionKey;
  /** When provided, left-clicking a station opens the module in-place instead of navigating to ?tab=functions. */
  onSelect?: (key: ZoneCoreFunctionKey) => void;
}) {
  const [hovered, setHovered] = useState<ZoneCoreFunctionKey | null>(null);
  const [focused, setFocused] = useState<ZoneCoreFunctionKey | null>(null);
  const active = hovered ?? focused;
  const highlighted = active ?? returningFrom ?? null;
  const origin = orbitStationPosition(returningFrom);
  const stageStyle = returningFrom
    ? ({ "--zoom-origin-x": `${origin.x}%`, "--zoom-origin-y": `${origin.y}%` } as CSSProperties)
    : undefined;

  return <nav aria-label="专区核心功能" className="zone-orbit relative" data-zone-core-navigation="top">
    <header className="zone-orbit-header">
      <h2 className="flex items-center gap-2 text-section font-semibold text-white">
        <Radar size={20} className="shrink-0 text-accent" aria-hidden="true" />{heading}
      </h2>
      <ul className="zone-orbit-legend" aria-label="模块分类">
        {Object.entries(ZONE_CORE_GROUPS).map(([group, item]) => <li key={group} data-group={group}>{item.label}</li>)}
      </ul>
    </header>
    <div
      className="zone-orbit-stage"
      data-returning={returningFrom ? "true" : undefined}
      data-has-lit={active ? "true" : undefined}
      style={stageStyle}
    >
      <div className="zone-orbit-aurora pointer-events-none" aria-hidden="true" />
      <svg className="zone-orbit-tracks" viewBox="0 0 1000 440" preserveAspectRatio="none" aria-hidden="true">
        <circle className="zone-orbit-perimeter" cx="500" cy="220" r="196" />
        <circle className="zone-orbit-inner-rail" cx="500" cy="220" r="128" />
        {modules.map(({ feature, path: d }) => (
          <path
            key={feature.key}
            d={d}
            data-group={feature.group}
            data-lit={highlighted === feature.key ? "true" : undefined}
            className="zone-orbit-spoke"
          />
        ))}
      </svg>
      <div className="zone-orbit-hub" data-orbit-center="">
        <svg className="zone-orbit-dial" viewBox="0 0 160 160" aria-hidden="true">
          <circle cx="80" cy="80" r="76" className="zone-orbit-ticks" />
          <circle cx="80" cy="80" r="66" className="zone-orbit-ring-hairline" />
          {modules.map(({ feature, bearing }) =>
            <circle key={feature.key} cx="80" cy="80" r="66" pathLength="360" strokeDasharray="34 326"
              transform={`rotate(${bearing - 107} 80 80)`} data-group={feature.group}
              data-lit={highlighted === feature.key ? "true" : undefined} className="zone-orbit-sector" />)}
        </svg>
        <Tooltip content={zone.title} kind="label" whenTruncated><strong className="zone-orbit-title">{zone.title}</strong></Tooltip>
        {(zone.counts.all > 0 || zone.countsAt) &&
          <span className="zone-orbit-count">动态 <b>{zone.counts.all.toLocaleString("zh-CN")}</b> 条</span>}
      </div>
      <ul data-zone-core-links="" className="zone-orbit-list">
        {modules.map(({ feature, coord }) => {
          const { key, icon: Icon, label } = feature;
          const wrapAt = "wrapAt" in feature ? feature.wrapAt : undefined;
          const isLit = highlighted === key;
          return <li
            key={key}
            data-side={coord.side}
            className="zone-orbit-station"
            style={{ "--station-x": `${coord.x}%`, "--station-y": `${coord.y}%` } as CSSProperties}
          >
            <Link
              to={zoneCoreHref(path, key)}
              aria-label={label}
              aria-description={feature.summary}
              data-orbit-node={key}
              data-group={feature.group}
              data-side={coord.side}
              data-lit={isLit ? "true" : undefined}
              className="zone-orbit-node"
              onClick={onSelect ? (event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                onSelect(key);
              } : undefined}
              onMouseEnter={() => setHovered(key)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setFocused(key)}
              onBlur={() => setFocused(null)}
            >
              <span className="zone-orbit-node-icon"><Icon size={16} aria-hidden="true" /></span>
              <span className="zone-orbit-node-copy">
                <span className="zone-orbit-node-title">{wrapAt ? <>{label.slice(0, wrapAt)}<wbr />{label.slice(wrapAt)}</> : label}</span>
                <span className="zone-orbit-node-summary">{feature.summary}</span>
              </span>
            </Link>
          </li>;
        })}
      </ul>
    </div>
  </nav>;
}
