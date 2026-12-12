import type { FrontierHotBoard, FrontierHotWindow } from "@/lib/frontierClient";
import "./frontierMasthead.css";

const WINDOW_LABELS: Readonly<Record<FrontierHotWindow, string>> = {
  current: "近 72 小时",
  week: "本周",
  month: "本月",
};

/** Data-driven editorial hero banner for the unfiltered hot and discovery views. */
export function FrontierMasthead({ view, board, window = "current" }: {
  view: "selected" | "hot";
  board?: FrontierHotBoard | null;
  window?: FrontierHotWindow;
}) {
  const hot = view === "hot";
  const events = board?.events ?? [];
  const top = events[0] ?? null;
  const topSources = top ? (top.sourceCount72h || top.period?.institutions || 0) : 0;
  const metrics = hot && events.length > 0 ? [
    { label: "在榜医学热点", value: events.length },
    ...(top?.heat !== null && top?.heat !== undefined ? [{ label: "榜首最高热度", value: top.heat }] : []),
    ...(topSources > 0 ? [{ label: "榜首报道机构", value: topSources }] : []),
  ] : [];
  return (
    <div className={`frontier-masthead${hot ? " frontier-masthead-hot" : ""}`}>
      <div className="frontier-masthead-copy">
        <span className="frontier-masthead-kicker">
          {hot ? `LIVE MEDICAL HEAT INDEX · ${WINDOW_LABELS[window]}` : "FRONTIER OBSERVATION"}
        </span>
        <p className="frontier-masthead-title">{hot ? "医学前沿热度雷达" : "发现值得关注的医学进展"}</p>
        <p className="frontier-masthead-description">
          {hot ? "聚合全球临床期刊、监管机构与权威医学媒体报道，快速识别正在改写临床实践的核心焦点。" : "汇集研究、临床与产业的新动态"}
        </p>
      </div>
      {metrics.length > 0 && (
        <dl className="frontier-masthead-metrics" aria-label="热榜实时概览">
          {metrics.map((metric) => (
            <div key={metric.label} className="frontier-masthead-kpi">
              <dd className="frontier-masthead-kpi-value">{metric.value}</dd>
              <dt className="frontier-masthead-kpi-label">{metric.label}</dt>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
