import { useId } from "react";
import type { FrontierTrendPoint } from "@/lib/frontierClient";
import { cn } from "@/lib/cn";
import { sparkline } from "./frontierText";

/** Convert each contiguous `M... L...` path segment into a closed area polygon reaching the baseline. */
function areaPolygons(path: string, height: number): string[] {
  if (!path) return [];
  return path.split("M").slice(1).flatMap((segment) => {
    const coords = segment.trim().split(/\s*L\s*/).map((pair) => pair.trim()).filter(Boolean);
    if (coords.length < 2) return [];
    const firstX = coords[0].split(/\s+/)[0];
    const lastX = coords[coords.length - 1].split(/\s+/)[0];
    const linePoints = coords.map((pair) => pair.replace(/\s+/, ",")).join(" ");
    return [`${linePoints} ${lastX},${height} ${firstX},${height}`];
  });
}

/**
 * Anatomy: A soft gradient area fill, heat line, isolated dots and a hollow mark on the last reading.
 * Variants: The hot board's preserved 24-hour readings and the event page's hourly series.
 * States: Two or more readings draw a trend; fewer show 「暂无走势」. Nulls break the line.
 * Hit area: Static decoration; the containing event row owns navigation.
 * Keyboard: No separate control or tab stop; the heat value is text beside the chart.
 * Long content: Actual timestamps set horizontal spacing, including collection outages.
 * Theme: Accent by default; the hot board supplies the labelled heat role in both themes.
 * Responsive: Caller-owned width and height; no animation or hover-only information.
 * Verification: Sparkline.test.tsx and frontierText.test.ts cover readings, timing and gaps.
 */
export function Sparkline({ points, width = 96, height = 28, className }: {
  points: readonly FrontierTrendPoint[] | null | undefined;
  width?: number;
  height?: number;
  className?: string;
}) {
  const gradientId = useId();
  const line = points ? sparkline(points, width, height) : null;
  if (!line) return <p className={cn("text-caption text-text-3", className)}>暂无走势</p>;
  const areas = areaPolygons(line.path, height);
  return (
    <svg
      aria-hidden="true"
      data-sparkline=""
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("block overflow-visible text-accent", className)}
    >
      {areas.length > 0 && (
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.22} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </linearGradient>
        </defs>
      )}
      {areas.map((polygon) => (
        <polygon key={polygon} points={polygon} fill={`url(#${gradientId})`} />
      ))}
      {line.path !== "" && <path d={line.path} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />}
      {line.dots.map((dot) => <circle key={`${dot.x}-${dot.y}`} cx={dot.x} cy={dot.y} r={1.5} fill="currentColor" />)}
      <circle cx={line.last.x} cy={line.last.y} r={2.5} className="fill-surface" stroke="currentColor" strokeWidth={1.75} />
    </svg>
  );
}
