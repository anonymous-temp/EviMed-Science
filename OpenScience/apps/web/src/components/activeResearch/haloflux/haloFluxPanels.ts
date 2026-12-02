import { RESEARCH_STEPS } from "@evimed/domain";
import type { HfScene } from "./haloFluxScene";

/**
 * Two of HALOFLUX's drawn instrument panels (lab.html: VALIDATION / SAMPLE BUFFER and METHOD / REFERENCE INDEX), with the same drawing
 * code and palette, plotting the round instead of upstream's random waves: 运行信号 is the operations, the time they took and the
 * failures over the round; 课题进度 is each of the research's seven steps over the round, with what the notebook holds for it.
 * The other six of upstream's panels drew no fact of the round and are not drawn (2026-12-02).
 * Adapted from https://github.com/Ryder191/haloflux (MIT, RYDER CODE / Ms MAIKEBAIs CAT).
 */

type Panel = HTMLCanvasElement & { x: CanvasRenderingContext2D; w: number; h: number };
export interface PanelCanvases { val: HTMLCanvasElement; idx: HTMLCanvasElement }
type PanelData = Pick<HfScene, "points" | "window" | "live" | "stepNow" | "stepCounts">;

const FONT = '"JetBrains Mono",Consolas,monospace';
const SANS = '"PingFang SC","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif';
const LIVE_SPAN = 10 * 60_000;

function fit(c: HTMLCanvasElement, dpr: number): Panel | null {
  const r = c.getBoundingClientRect();
  const x = c.getContext("2d");
  if (!x) return null;
  c.width = Math.max(1, Math.round(r.width * dpr)); c.height = Math.max(1, Math.round(r.height * dpr));
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  return Object.assign(c, { x, w: r.width, h: r.height });
}

export function createPanels(canvases: PanelCanvases) {
  let val: Panel | null = null, idx: Panel | null = null;
  let data: PanelData = { points: [], window: null, live: false, stepNow: -1, stepCounts: RESEARCH_STEPS.map(() => "—") };
  let traces: number[][] | null = null, traceKey = "";

  /* --- 运行信号 / SIGNALS: lab.html drawVal; operations, time taken and failures over the round --- */
  function computeTraces(n: number) {
    const { points, window, live } = data;
    if (!window || n < 2) return null;
    const to = window.to, from = Math.min(to - 60_000, live ? Math.max(window.from, to - LIVE_SPAN) : window.from);
    const step = (to - from) / n;
    const count = new Array(n).fill(0), took = new Array(n).fill(0), tookN = new Array(n).fill(0), failed = new Array(n).fill(0);
    for (const op of points) {
      const i = Math.floor((op.at - from) / step);
      if (i < 0 || i >= n) continue;
      count[i]++;
      if (op.ms !== null) { took[i] += op.ms; tookN[i]++; }
      if (op.state === "error") failed[i]++;
    }
    const smooth = (values: number[]) => {
      const radius = Math.max(1, Math.round(n / 48));
      return values.map((_, i) => { let s = 0, c = 0; for (let k = -radius; k <= radius; k++) { const v = values[i + k]; if (v !== undefined) { s += v; c++; } } return s / c; });
    };
    const scale = (values: number[]) => { const mx = Math.max(...values, 1e-9); return values.map(v => (v / mx) * 1.6 - 0.8); };
    let spike = 0;
    const spikes = failed.map((f, i) => { spike = f ? 1 : spike * 0.82; return spike * (i % 2 ? 0.9 : -0.9); });
    return [scale(smooth(count)), scale(smooth(took.map((t, i) => (tookN[i] ? t / tookN[i] : 0)))), spikes];
  }
  function drawVal() {
    if (!val) return;
    const x = val.x, w = val.w, h = val.h;
    x.clearRect(0, 0, w, h);
    const lw = 58, n = Math.max(2, Math.floor((w - lw) / 2)), names = ["操作 OPS", "耗时 TIME", "出错 ERR"];
    const key = `${n}:${data.points.length}:${data.points.at(-1)?.state ?? ""}:${data.window?.from}:${data.live ? Math.floor((data.window?.to ?? 0) / 2000) : data.window?.to}`;
    if (key !== traceKey) { traces = computeTraces(n); traceKey = key; }
    x.font = `800 8px ${FONT}`; x.textBaseline = "middle";
    const rh = h / 3;
    for (let k = 0; k < 3; k++) {
      const yc = rh * k + rh / 2, series = traces?.[k];
      x.fillStyle = "#9a9ea7"; x.fillText(names[k], 0, yc);
      x.strokeStyle = "#1f2227"; x.lineWidth = 1; x.beginPath(); x.moveTo(lw, yc); x.lineTo(w, yc); x.stroke();
      if (!series) continue;
      const hot = k === 2 && series.slice(-Math.ceil(n / 10)).some(v => Math.abs(v) > 0.2);
      x.strokeStyle = hot ? "#f0a6c6" : "#e6e8ec"; x.lineWidth = 1.1;
      x.beginPath();
      series.forEach((v, i) => { const px = lw + i * 2, py = yc - v * rh * 0.45; if (i) x.lineTo(px, py); else x.moveTo(px, py); });
      x.stroke();
    }
    if (traces && data.live) {
      const cxr = lw + (traces[0].length - 1) * 2;
      x.strokeStyle = "rgba(240,166,198,.6)"; x.beginPath(); x.moveTo(cxr, 0); x.lineTo(cxr, h); x.stroke();
    }
  }

  /* --- 课题进度 / PROGRESS: lab.html drawIdx; each step (row) over the round (columns), the notebook's count at the end --- */
  function drawIdx() {
    if (!idx) return;
    const x = idx.x, w = idx.w, h = idx.h;
    x.clearRect(0, 0, w, h);
    x.textBaseline = "middle";
    const lx = 34, rx = 34, rows = RESEARCH_STEPS.length, cols = 28, cw = (w - lx - rx) / cols, ch = h / rows;
    const grid = Array.from({ length: rows }, () => new Array(cols).fill(0));
    const { window } = data;
    if (window) for (const op of data.points) {
      if (op.step < 0) continue;
      const i = Math.min(cols - 1, Math.max(0, Math.floor(((op.at - window.from) / (window.to - window.from)) * cols)));
      grid[op.step][i]++;
    }
    const mx = Math.max(1, ...grid.flat());
    for (let j = 0; j < rows; j++) {
      x.font = `600 10px ${SANS}`;
      x.fillStyle = j === data.stepNow ? "#98e0cf" : "#9a9ea7"; x.fillText(RESEARCH_STEPS[j].label, 0, j * ch + ch / 2);
      for (let i = 0; i < cols; i++) {
        const c = grid[j][i], v = c ? 0.45 + 0.55 * (c / mx) : 0;
        x.fillStyle = v > 0.86 ? "#f0a6c6" : v > 0.7 ? "rgba(240,166,198,.45)" : v > 0.4 ? "#4a4e56" : "#1c1e23";
        x.fillRect(lx + i * cw, j * ch + 1, cw - 1, ch - 2);
      }
      x.font = `600 8px ${FONT}`;
      x.fillStyle = j === data.stepNow ? "#98e0cf" : "#9a9ea7";
      x.fillText(data.stepCounts[j] ?? "—", w - rx + 4, j * ch + ch / 2);
    }
  }

  return {
    resize(dpr: number) {
      val = fit(canvases.val, dpr); idx = fit(canvases.idx, dpr);
      traceKey = "";
    },
    setData(next: PanelData) { data = next; },
    draw() { drawVal(); drawIdx(); },
  };
}
