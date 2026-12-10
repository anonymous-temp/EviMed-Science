import { useEffect, useMemo, useState } from "react";
import { BarChart, GaugeChart, LineChart, PieChart, RadarChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent, DatasetComponent, AriaComponent, RadarComponent } from "echarts/components";
import { LabelLayout, LegacyGridContainLabel } from "echarts/features";
import { canPaintChart, echarts, useEChart } from "@/components/charts/echartsBase";
import { zoneRecord, zoneRows, zoneText, type ZoneRecord } from "@/lib/evimedEvidenceZoneClient";

echarts.use([BarChart, GaugeChart, LineChart, PieChart, RadarChart, ScatterChart, GridComponent, RadarComponent, LegendComponent, TitleComponent, TooltipComponent, DatasetComponent, AriaComponent, LabelLayout, LegacyGridContainLabel]);

/** Clone supplied chart data without executing callbacks or changing the upstream object. */
export function evidenceChartOption(value: ZoneRecord): ZoneRecord | null {
  try {
    const source = structuredClone(value);
    delete source.graphic; delete source.toolbox;
    const cleanTitle = (item: unknown) => { const title = { ...zoneRecord(item) }; delete title.link; delete title.sublink; return title; };
    return { ...source, title: Array.isArray(source.title) ? source.title.map(cleanTitle) : cleanTitle(source.title), tooltip: source.tooltip === false ? false : { ...zoneRecord(source.tooltip), renderMode: "richText" }, aria: { enabled: true } };
  } catch { return null; }
}
const datumText = (value: unknown) => { try { return typeof value === "object" && value !== null ? [zoneText(zoneRecord(value).name), JSON.stringify(zoneRecord(value).value ?? value)].filter(Boolean).join(" ") : String(value); } catch { return "该项数据无法显示"; } };

/**
 * Component: EvidenceZoneDataChart; owner: H; rules: DS21, DS22.
 * Anatomy: supplied scientific chart with a readable data alternative.
 * Variants: upstream bar, line, scatter, pie, gauge and radar series, including legacy contained grid labels.
 * States: chart rendering or readable data when a canvas is unavailable or malformed chart data cannot render.
 * Hit area: native details disclosure for the underlying values.
 * Keyboard: chart data remain readable without pointer interaction.
 * Long content: data wrap within a bounded reading column.
 * Theme: shared chart lifecycle applies theme and motion preferences.
 * Responsive: shared ResizeObserver follows the reader width.
 * Verification: real SVG rendering of gauge/radar and lifecycle failure isolation tests; canvas acceptance remains manual.
 */
export function EvidenceZoneDataChart({ value }: { value: ZoneRecord }) {
  const option = useMemo(() => evidenceChartOption(value), [value]);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [option]);
  const host = useEChart(failed ? null : option, { onError: () => setFailed(true) });
  const series = Array.isArray(value.series) ? zoneRows(value.series) : [zoneRecord(value.series)];
  const label = zoneText(zoneRecord(Array.isArray(value.title) ? value.title[0] : value.title).text) || "证据数据图";
  const rows = series.map((row, index) => ({ name: zoneText(row.name) || `数据 ${index + 1}`, data: Array.isArray(row.data) ? row.data : [] }));
  return <figure className="my-4 min-w-0">
    {canPaintChart() && <div ref={host} hidden={failed || !option} role="img" aria-label={label} className="h-64 w-full" />}
    {(failed || !option) && <figcaption className="text-ui text-text">图表暂时无法显示，可查看下方数据。</figcaption>}
    <details open={!canPaintChart() || failed || !option} className="text-ui text-text-2">
      <summary className="cursor-pointer py-2">{label} · 查看数据</summary>
      {rows.map((row, index) => <p key={index} className="my-2 break-words"><strong className="font-semibold">{row.name}：</strong>{row.data.map(datumText).join("；")}</p>)}
    </details>
  </figure>;
}
