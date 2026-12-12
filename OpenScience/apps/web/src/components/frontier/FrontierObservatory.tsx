import { useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router";
import type { FrontierHotEvent, FrontierHotWindow } from "@/lib/frontierClient";
import { rememberFrontierPosition, useFrontierOrigin } from "./frontierReadingState";
import { frontierRingSnapshot } from "./frontierRingSnapshot";
import { hotBoardStamp } from "./frontierText";
import {
  buildObservatoryModel,
  starMatchesWaveband,
  type ObservatoryStar,
  type ObservatoryWaveband,
} from "./observatory/observatoryModel";
import { ObservatoryViewport } from "./observatory/ObservatoryViewport";
import "./FrontierObservatory.css";

const periods = { current: "当前热点", week: "本周热点", month: "本月热点" };
const notices = { loading: "正在读取热点", error: "热点暂时无法读取", empty: "暂无热点数据", ready: "暂无热点数据" };

function rankBadgeText(event: FrontierHotEvent): string | null {
  if (event.rankChange === "new" || event.badge === "new") return "新";
  if (typeof event.rankChange === "number" && event.rankChange > 0) return `↑${event.rankChange}`;
  if (event.badge === "rising") return "升温";
  return null;
}

function LightCurve({ trend, group }: { trend: readonly number[]; group: ObservatoryStar["group"] }) {
  if (trend.length < 2) return null;
  const min = Math.min(...trend) * 0.86;
  const max = Math.max(...trend) * 1.06 || 1;
  const range = max - min || 1;
  const points = trend.map((v, idx) => {
    const x = 3 + (idx / (trend.length - 1)) * 86;
    const y = 28 - ((v - min) / range) * 23;
    return [x, y] as const;
  });
  const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L89,30 L3,30 Z`;
  const [lx, ly] = points[points.length - 1];
  return (
    <div className="fo-spark-wrap" aria-hidden="true">
      <span className="fo-spark-label">热度光变曲线</span>
      <svg viewBox="0 0 92 32" className="fo-spark" data-group={group}>
        <path d={area} className="fo-spark-area" />
        <path d={line} className="fo-spark-line" />
        <circle cx={lx} cy={ly} r="2.6" className="fo-spark-dot" />
      </svg>
    </div>
  );
}

export function FrontierObservatory({ view, events, sourceCount, onOpenHot, window, state, takenAt }: {
  view: "selected" | "hot";
  events: readonly FrontierHotEvent[];
  sourceCount?: number;
  onOpenHot: () => void;
  window: FrontierHotWindow;
  takenAt?: string | null;
  state: "loading" | "error" | "empty" | "ready";
}) {
  const origin = useFrontierOrigin();
  const [snapshot, setSnapshot] = useState(() => frontierRingSnapshot(events));
  if (snapshot.events !== events) setSnapshot(frontierRingSnapshot(events, snapshot));

  const [waveband, setWaveband] = useState<ObservatoryWaveband>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);

  const model = useMemo(() => {
    const orderById = new Map(snapshot.signals.map(s => [s.id, s.order]));
    return buildObservatoryModel(events, orderById);
  }, [events, snapshot.signals]);

  const visibleStars = useMemo(
    () => model.stars.filter(s => starMatchesWaveband(s, waveband)),
    [model.stars, waveband],
  );

  const activeStar = useMemo(() => {
    const targetId = hovered ?? focused ?? selectedId;
    if (targetId) {
      const hit = model.stars.find(s => s.id === targetId);
      if (hit) return hit;
    }
    return visibleStars[0] ?? model.stars[0] ?? null;
  }, [hovered, focused, selectedId, model.stars, visibleStars]);

  const leading = events.slice(0, 3);

  function stepNextStar() {
    if (!visibleStars.length) return;
    const idx = visibleStars.findIndex(s => s.id === activeStar?.id);
    const next = visibleStars[(idx + 1) % visibleStars.length];
    if (next) setSelectedId(next.id);
  }

  const activeEvent = activeStar?.event ?? null;
  const activeBadge = activeEvent ? rankBadgeText(activeEvent) : null;
  const activeSources = activeEvent ? (activeEvent.period?.institutions ?? activeEvent.sourceCount72h) : 0;
  const activeReports = activeEvent ? (activeEvent.period?.reports ?? activeEvent.reportCount) : 0;

  return (
    <section className="frontier-observatory" aria-label="前沿观测台">
      <div className="frontier-observatory-body">
        <ObservatoryViewport
          model={model}
          waveband={waveband}
          onWaveband={band => {
            setWaveband(band);
            const firstMatch = model.stars.find(s => starMatchesWaveband(s, band));
            if (firstMatch) setSelectedId(firstMatch.id);
          }}
          selectedId={activeStar?.id ?? null}
          matchedId={hovered ?? focused}
          pulse={snapshot.pulse}
          onSelect={id => setSelectedId(id)}
          onStepNext={stepNextStar}
        />

        <div className="frontier-observatory-content">
          <header className="fo-header">
            <div className="fo-header-title">
              <span className="fo-beacon" aria-hidden="true" />
              <h2>前沿观测台</h2>
            </div>
            <p className="fo-meta">
              {takenAt && <time dateTime={takenAt}>{hotBoardStamp(window, takenAt)}</time>}
              {sourceCount !== undefined && sourceCount > 0 && <span>{sourceCount} 个信息来源</span>}
            </p>
          </header>

          {activeStar && activeEvent && (
            <div className="fo-dossier" data-group={activeStar.group}>
              <div className="fo-dossier-top">
                <div className="fo-dossier-tags">
                  <span className="fo-dossier-rank">#{String(activeEvent.rank).padStart(2, "0")}</span>
                  <span className="fo-dossier-band" data-group={activeStar.group}>{activeStar.groupLabel}</span>
                  {activeBadge && <span className="fo-dossier-badge">{activeBadge}</span>}
                </div>
                {activeEvent.heat !== null && <span className="fo-dossier-heat">{activeEvent.heat} 热度</span>}
              </div>

              <p className="fo-dossier-title">{activeEvent.title}</p>
              {activeEvent.latest && <p className="fo-dossier-latest">{activeEvent.latest}</p>}

              <div className="fo-dossier-telemetry">
                <dl className="fo-metrics">
                  {activeSources > 0 && (
                    <div>
                      <dt>72h 机构</dt>
                      <dd>{activeSources} 家</dd>
                    </div>
                  )}
                  {activeReports > 0 && (
                    <div>
                      <dt>追踪报道</dt>
                      <dd>{activeReports} 篇</dd>
                    </div>
                  )}
                  <div>
                    <dt>态势</dt>
                    <dd>{activeEvent.status === "developing" ? "持续发酵" : "已趋稳定"}</dd>
                  </div>
                </dl>
                <LightCurve trend={activeStar.trend} group={activeStar.group} />
              </div>

              <div className="fo-dossier-foot">
                <span className="fo-dossier-az">{activeStar.azimuthLabel}</span>
                <Link
                  to={`/app/frontier/events/${encodeURIComponent(activeEvent.id)}`}
                  state={origin}
                  onClick={rememberFrontierPosition}
                  className="fo-dossier-link"
                >
                  深入观测
                  <ArrowUpRight size={16} aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}

          <div className="fo-list-heading">
            <h3>{periods[window]}</h3>
            {view === "selected" && (
              <button type="button" onClick={onOpenHot}>
                探索热榜 <ArrowUpRight size={16} aria-hidden="true" />
              </button>
            )}
          </div>

          {leading.length ? (
            <ol data-frontier-list="hot" aria-label="热点前三">
              {leading.map(event => (
                <li key={event.id}>
                  <Link
                    to={`/app/frontier/events/${encodeURIComponent(event.id)}`}
                    state={origin}
                    onClick={rememberFrontierPosition}
                    data-active={activeEvent?.id === event.id ? "true" : undefined}
                    onFocus={() => setFocused(event.id)}
                    onBlur={() => setFocused(null)}
                    onPointerEnter={() => setHovered(event.id)}
                    onPointerLeave={() => setHovered(null)}
                  >
                    <span className="fo-event-rank">{String(event.rank).padStart(2, "0")}</span>
                    <span className="fo-event-title">{event.title}</span>
                    {event.heat !== null && <span className="fo-event-heat">{event.heat} 热度</span>}
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <p className="fo-waiting">{notices[state]}</p>
          )}
        </div>
      </div>
    </section>
  );
}
