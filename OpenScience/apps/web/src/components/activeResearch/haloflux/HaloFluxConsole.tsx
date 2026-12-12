import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Maximize2, Minimize2, Waves } from "lucide-react";
import type { createHaloFlux } from "@/vendor/haloflux/stage.js";
import { createPanels } from "./haloFluxPanels";
import type { HfScene } from "./haloFluxScene";
import { createResearchHost, STEP_COLOR } from "./haloResearch";
import type { HaloFluxMusic } from "./useHaloFluxMusic";
import "./haloflux.css";

type Stage = ReturnType<typeof createHaloFlux>;
/** The drawn panels, or none: with no 课题 the console has no panels, and the stage is drawn all the same. */
type Panels = ReturnType<typeof createPanels> | null;
type Host = ReturnType<typeof createResearchHost>;

/** HALOFLUX's callout turns every 3.6 s, fading for 0.4 s (lab.html CHECKS). */
const CALLOUT_TURN_MS = 3600, CALLOUT_FADE_MS = 400;
/**
 * HALOFLUX assumes a graphics card. Where frames come slower than this (a blocklisted GPU, a virtual machine, a remote desktop), the
 * console steps down — first to one pixel per CSS pixel at 24 frames a second, then to a still redrawn on each change and every few
 * seconds while the round runs — so the page around it keeps answering.
 */
const SLOW_FRAME_MS = 40, VERY_SLOW_FRAME_MS = 250, SAMPLE_FRAMES = 8, SAMPLE_MS = 1500, REDUCED_FPS = 24, PANEL_FRAME_MS = 100, STILL_HEARTBEAT_MS = 2500;
const MODE_WORD = { think: "推理", call: "操作", wait: "等待" } as const;

/**
 * Anatomy: the research console. Full screen: the header (title, six counters), the stage and six instrument panels. In the page: the
 * stage and the panels. The stage is HALOFLUX's light ring drawing the round (`haloResearch`): one ring card per operation, the seven
 * step stations; its status line says what is under way, for how long, or how long the model has been silent.
 * The panels: 研究动态 (the operations in words), 成员调度 (each member's last operations), 课题进度 (the seven steps over the round),
 * 运行信号 (operations, time, failures), 核对 (plan, findings, re-runs, the report's numbers, reviews), 模型 (what the model is doing,
 * its calls, tokens and spend).
 * States: preview (no 课题: quiet stations, an empty ring, still, and the recipe where the panels stand), live (the pace of the work), idle (nothing running: one still
 * frame, dimmed), a rendering failure keeps every panel and offers a retry.
 * Motion: off under reduced motion or the toolbar's switch — the ring and panels are drawn once per change.
 * Responsive: three panels a row, two under 1000 px, a swipe row under 620 px; a portrait phone full screen draws the ring turned.
 * Verification: ResearchConsole.test.tsx, haloFluxScene.test.ts.
 */
export function HaloFluxConsole({ scene, mode, motion, music, onExit, exitRef, titleId, footer, motionWanted, onToggleMotion, onExpand, expandRef }: {
  scene: HfScene; mode: "inline" | "full"; motion: boolean; music: HaloFluxMusic;
  onExit?: () => void; exitRef?: Ref<HTMLButtonElement>; titleId?: string;
  /** The corner's own controls: the motion switch (absent under reduced motion) and, in the page, 全屏观测. */
  motionWanted?: boolean; onToggleMotion?: () => void; onExpand?: () => void; expandRef?: Ref<HTMLButtonElement>;
  /** Under the panels: the recipe and the ways to begin, when there is no 课题. */
  footer?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const stageCanvas = useRef<HTMLCanvasElement>(null);
  const callout = useRef<HTMLDivElement>(null);
  const val = useRef<HTMLCanvasElement>(null), idx = useRef<HTMLCanvasElement>(null);
  const host = useRef<Host | null>(null);
  host.current ??= createResearchHost();
  const engine = useRef<{ stage: Stage; panels: Panels; redraw: () => void } | null>(null);
  const latest = useRef(scene); latest.current = scene;
  // Nothing running: nothing moves. The stage is drawn once (and again when the round changes).
  const moving = useRef(motion && !scene.idle); moving.current = motion && !scene.idle;
  const [failed, setFailed] = useState(false);
  const applied = useRef<HfScene | null>(null);

  // One loop for the stage and the two drawn panels, paused when the console is off screen or the tab is hidden.
  useEffect(() => {
    const element = root.current, canvas = stageCanvas.current;
    if (failed || !element || !canvas || !host.current) return;
    const canvases = val.current && idx.current ? { val: val.current, idx: idx.current } : null;
    const research = host.current;
    let closed = false, visible = true, pending = 0, last = 0, sized = false, resizeTimer = 0, heartbeat = 0;
    let quality = 0, drawn = 0, lastPanel = 0, lastStill = 0, stillTimer = 0, sampleFrom = 0, sizeKey = "", resized = false;
    const intervals: number[] = [];
    const lite = window.matchMedia?.("(pointer: coarse)").matches || window.innerWidth < 760;
    const fail = () => { if (closed) return; closed = true; cancelAnimationFrame(pending); setFailed(true); };
    const size = () => {
      const current = engine.current;
      if (!current || canvas.clientWidth < 20 || canvas.clientHeight < 20) return false;
      // The stage dominates the cost at Retina resolution; the smaller
      // instruments need only one device pixel per CSS pixel.
      const dpr = quality > 0 ? 1 : Math.min(window.devicePixelRatio || 1, lite ? 1 : 1.5);
      const dimensions = [canvas, ...Object.values(canvases ?? {})].flatMap(item => {
        const rect = item.getBoundingClientRect();
        return [rect.width, rect.height];
      });
      const nextKey = [dpr, ...dimensions].join(":");
      resized = nextKey !== sizeKey;
      if (resized) {
        current.stage.resize(dpr); current.panels?.resize(1); sizeKey = nextKey; lastPanel = 0;
      }
      sized = true;
      return true;
    };
    const frame = (now: number) => {
      pending = 0;
      const current = engine.current;
      if (closed || !current || !sized || document.hidden || !visible || !moving.current || quality > 1) { last = 0; return; }
      if (quality === 1 && now - drawn < 1000 / REDUCED_FPS) { pending = requestAnimationFrame(frame); return; }
      try {
        if (last) {
          if (!intervals.length) sampleFrom = now;
          intervals.push(now - last);
          if (intervals.length >= SAMPLE_FRAMES || (intervals.length >= 3 && now - sampleFrom > SAMPLE_MS)) {
            const median = [...intervals].sort((a, b) => a - b)[intervals.length >> 1];
            intervals.length = 0;
            const next = median > VERY_SLOW_FRAME_MS ? 2 : median > (quality ? 1000 / REDUCED_FPS + SLOW_FRAME_MS : SLOW_FRAME_MS) ? quality + 1 : quality;
            if (next !== quality) {
              quality = next;
              if (quality === 1) size();
              if (quality > 1) { last = 0; still(); return; }
            }
          }
        }
        const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
        last = now; drawn = now;
        current.stage.draw(dt);
        // The instruments have no pointer interaction and can update at ten
        // frames per second without slowing the stage.
        if (!lastPanel || now - lastPanel >= PANEL_FRAME_MS) {
          current.panels?.draw();
          lastPanel = now;
        }
      } catch { fail(); return; }
      pending = requestAnimationFrame(frame);
    };
    /** Motion off, nothing running, or a machine too slow for it: a still, redrawn when the round changes. */
    const still = () => {
      const current = engine.current;
      if (closed || !current || !sized || document.hidden || !visible) return;
      // At most one still a second: a running round changes every second.
      const wait = lastStill + 1000 - performance.now();
      if (wait > 0) { if (!stillTimer) stillTimer = window.setTimeout(() => { stillTimer = 0; still(); }, wait); return; }
      window.clearTimeout(heartbeat); heartbeat = 0;
      try { const step = moving.current ? 0.25 : 0; current.stage.draw(step); current.panels?.draw(); } catch { fail(); return; }
      lastStill = performance.now();
      if (moving.current && latest.current.live) heartbeat = window.setTimeout(() => { heartbeat = 0; if (visible && !document.hidden) still(); }, STILL_HEARTBEAT_MS);
    };
    const schedule = () => {
      if (quality > 1 || !moving.current) { still(); return; }
      if (!pending && !closed && moving.current && visible && !document.hidden && sized) pending = requestAnimationFrame(frame);
    };
    const redraw = () => { lastPanel = 0; if (moving.current && quality < 2) schedule(); else still(); };
    // A resize clears the stage: settle and draw it immediately when still.
    const settle = () => {
      const current = engine.current;
      if (!current || moving.current || !resized) return;
      for (let i = 0; i < 8; i++) current.stage.draw(0.15);
      lastStill = 0;
    };
    const resize = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => { try { if (size()) { settle(); redraw(); } } catch { fail(); } }, sized ? 120 : 0);
    });
    const viewport = typeof IntersectionObserver === "function" ? new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; schedule(); }) : null;
    document.addEventListener("visibilitychange", schedule);
    canvas.addEventListener("contextlost", fail);
    void import("@/vendor/haloflux/stage.js").then(({ createHaloFlux }) => {
      if (closed) return;
      try {
        const stage = createHaloFlux(canvas, { lite, callout: callout.current, host: research.host });
        const panels = canvases ? createPanels(canvases) : null;
        engine.current = { stage, panels, redraw };
        apply(engine.current, research, latest.current, null);
        applied.current = latest.current;
        // Settle the art once, so a still is never a blank ring.
        if (size()) { settle(); redraw(); }
        resize.observe(element); viewport?.observe(element);
      } catch { fail(); }
    }).catch(fail);
    return () => {
      closed = true; cancelAnimationFrame(pending); window.clearTimeout(resizeTimer); window.clearTimeout(heartbeat); window.clearTimeout(stillTimer); engine.current = null;
      resize.disconnect(); viewport?.disconnect();
      document.removeEventListener("visibilitychange", schedule);
      canvas.removeEventListener("contextlost", fail);
    };
  }, [failed, scene.preview]);

  // The round's changes reach the stage: its pace, its cards and stations, its panels, and a beat for each operation.
  useEffect(() => {
    const current = engine.current;
    if (!current || !host.current) return;
    try { const changed = apply(current, host.current, scene, applied.current); applied.current = scene; if (changed) current.redraw(); } catch { setFailed(true); }
  }, [scene]);
  useEffect(() => { engine.current?.redraw(); }, [motion, scene.idle]);

  const callouts = scene.callouts;
  const turn = useCalloutTurn(callouts.map(item => item.id).join("|"), callouts.length, motion && !scene.idle);
  const shown = callouts[turn.index % Math.max(1, callouts.length)];

  return <div ref={root} className="hf" data-mode={mode} data-theme="dark" data-idle={scene.idle || undefined} role="group" aria-label="研究光环">
    {mode === "full" && <header className="hf-head">
      <div className="hf-brand"><h1 id={titleId}>{scene.title}</h1><p>{scene.subtitle}</p></div>
      {scene.kpis.map(kpi => <div key={kpi.key} className="hf-kpi">
        <div className="k">{kpi.label}</div>
        <div className={kpi.accent ? "v pink" : "v"}>{kpi.value}{kpi.sub && <small>{kpi.sub}</small>}</div>
        <div className="seg" aria-hidden="true"><i style={{ width: `${Math.round((kpi.ratio ?? 0) * 100)}%` }} /></div>
      </div>)}
    </header>}
    <div className="hf-stage">
      {failed ? <div className="hf-fallback"><p role="status">研究光环暂时无法显示</p>
        <button type="button" className="hf-btn" onClick={() => setFailed(false)}>重新加载光环</button></div>
        : <canvas ref={stageCanvas} aria-hidden="true" />}
      <div ref={callout} className="hf-ov hf-chk" hidden={!shown || failed} data-fade={turn.fading} aria-hidden="true">
        {shown && <><b>{shown.kicker}</b><span>{shown.value}</span></>}
      </div>
      {/* With no 课题 there is nothing to watch: the corner holds no control. */}
      {!scene.preview && <div className="hf-ov hf-top">
        {onToggleMotion && <button type="button" className="hf-btn hf-motion" aria-pressed={motionWanted} onClick={onToggleMotion}><Waves size={16} aria-hidden="true" />动效</button>}
        <div className="hf-music" data-on={music.on}>
          <button type="button" className="hf-btn" aria-pressed={music.on} onClick={music.toggle}>
            <i className="eq" aria-hidden="true"><b /><b /><b /></i>{music.unavailable ? "音乐暂不可用" : music.on ? "BGM ON" : "BGM OFF"}
          </button>
          {music.on && <input type="range" min={0} max={100} step={1} value={music.volume} aria-label="音乐音量" onChange={e => music.setVolume(e.currentTarget.valueAsNumber)} />}
        </div>
        {onExpand && <button type="button" ref={expandRef} className="hf-btn" onClick={onExpand}><Maximize2 size={16} aria-hidden="true" />全屏观测</button>}
        {onExit && <button type="button" ref={exitRef} className="hf-btn" onClick={onExit}><Minimize2 size={16} aria-hidden="true" />退出全屏</button>}
      </div>}
      <div className="hf-ov hf-status" role="status"><div className="big">{scene.status.big}</div>{scene.status.small && <div className="sm">{scene.status.small}</div>}</div>
    </div>
    {/* With no 课题 the instruments have nothing to read: the recipe stands under the ring instead of six empty panels. */}
    {scene.preview && footer}
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- on a phone the gauges scroll sideways, and a region that scrolls must be reachable by the keyboard. */}
    {!scene.preview && <div className="hf-panels" role="group" aria-label="研究仪表" tabIndex={0}>
      <div className="hf-p"><h3>研究动态 / ACTIVITY</h3>
        {scene.feed.length > 0 && <ol className="hf-feed" aria-label="研究动态">{scene.feed.map(line => <li key={line.id} data-state={line.state}>
          <span className="hf-n">{line.n}</span><span className="hf-vb" style={{ color: STEP_COLOR[line.step] }}>{line.code}</span>
          <span className="hf-tx">{line.text}</span><span className="hf-who">{line.who}{line.state === "running" ? " …" : line.state === "error" ? " ✕" : ""}</span>
        </li>)}</ol>}
      </div>
      <div className="hf-p"><h3>成员调度 / TEAM</h3>
        {scene.team.length > 0 && <ul className="hf-agents" aria-label="成员调度">{scene.team.map(member => <li key={member.id} className="hf-ag">
          <span className="rl">{member.label}</span>
          <span className="cells" aria-hidden="true">{member.cells.map((color, i) => <i key={i} style={{ background: color }} />)}</span>
          <span className="st" data-working={member.working}>{member.state}</span>
        </li>)}</ul>}
      </div>
      <div className="hf-p"><h3>课题进度 / PROGRESS</h3><canvas ref={idx} aria-hidden="true" />
        <p className="sr-only">{scene.steps.map(step => `${step.label}：${step.state === "done" ? "已完成" : step.state === "current" ? "进行中" : "未开始"}${step.note ? `，${step.note}` : ""}`).join("；")}</p>
      </div>
      <div className="hf-p"><h3>运行信号 / SIGNALS</h3><canvas ref={val} aria-hidden="true" /></div>
      <div className="hf-p"><h3>核对 / CHECKS</h3>
        {scene.checks.length > 0 && <dl className="hf-checks">{scene.checks.map(check => <div key={check.key} data-tone={check.tone}>
          <dt>{check.label}</dt><dd>{check.value}</dd>
          <span className="seg" aria-hidden="true"><i style={{ width: `${Math.round((check.ratio ?? 0) * 100)}%` }} /></span>
        </div>)}</dl>}
      </div>
      <div className="hf-p"><h3>模型 / MODEL</h3>
        {scene.model.rows.length > 0 && <>
          <div className="hf-btns" aria-hidden="true">
            {(["think", "call", "wait"] as const).map(key => <span key={key} data-on={scene.model.mode === key}>{MODE_WORD[key]}</span>)}
          </div>
          {scene.model.line && <p className="hf-line">{scene.model.line}</p>}
          <dl className="hf-rows">{scene.model.rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
        </>}
      </div>
    </div>}
    {!scene.preview && footer}
  </div>;
}

/** What the stage and the drawn panels show, short of the clock. */
function drawnKey(scene: HfScene | null) {
  if (!scene) return "";
  const last = scene.points.at(-1);
  return `${scene.points.length}:${last?.state}:${last?.at}:${scene.energy}:${scene.stepNow}:${scene.preview}:${scene.idle}`;
}

function apply(current: { stage: Stage; panels: Panels }, research: Host, scene: HfScene, previous: HfScene | null): boolean {
  current.stage.setEnergy(scene.energy);
  const moved = research.set({ ops: scene.ops, total: scene.total, steps: scene.steps, live: scene.live });
  current.panels?.setData({ points: scene.points, window: scene.window, live: scene.live, stepNow: scene.stepNow, stepCounts: scene.stepCounts });
  if (previous && scene.pulse && scene.pulse.key !== previous.pulse?.key) current.stage.pulse(scene.pulse.kind);
  return moved || drawnKey(scene) !== drawnKey(previous);
}

function useCalloutTurn(key: string, count: number, motion: boolean) {
  const [state, setState] = useState({ key, index: 0, fading: false });
  if (state.key !== key) setState({ key, index: 0, fading: false });
  useEffect(() => {
    if (!motion || count < 2) return undefined;
    let fade = 0;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setState(current => ({ ...current, fading: true }));
      fade = window.setTimeout(() => setState(current => ({ ...current, index: current.index + 1, fading: false })), CALLOUT_FADE_MS);
    }, CALLOUT_TURN_MS);
    return () => { window.clearInterval(timer); window.clearTimeout(fade); };
  }, [key, count, motion]);
  return state.key === key ? state : { key, index: 0, fading: false };
}
