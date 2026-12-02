import { RESEARCH_STEPS } from "@evimed/domain";

/**
 * The research drawn on HALOFLUX's stage (the stage's `host`, see scripts/dev/vendor-haloflux.mjs). Owner, 2026-12-02: keep the light
 * ring's look and make it the real progress. So every mark here is a fact of the round:
 *
 *  - **The ring's cards are the operations.** One card per operation the team ran — its step, its number, what it did in words, who
 *    did it, how long it took, ✓ / ✕ / under way — the newest at the anchor near the top and the earlier ones below it. The ring
 *    turns one notch when an operation starts, and only then; a card that settles flashes. An empty slot is an empty slot.
 *  - **The eight stations are the research's steps** (证据 → 结题) along the inside of the ring: done, the one the notebook stands at
 *    (it pulses with each operation), still to come; each with what the notebook holds for it and who is working there now. A line
 *    joins the current station to the newest card.
 *
 * The rest of the stage — the web, the beams, the comets — is upstream's art; with a host it has no beat of its own (each beat is an
 * operation), no camera and no comet between beats, and its pace is the round's (`setEnergy`): still when nothing runs.
 */

export interface HostStep { label: string; code: string; state: "done" | "current" | "waiting"; note: string; working: string[] }
export interface HostOp {
  key: string;
  /** The operation's number in the round, from 1. */
  n: number;
  step: number;
  label: string;
  detail: string;
  who: string;
  state: "running" | "done" | "error";
  ms: number | null;
}
interface Slot { a: number; da: number; hpx: number; c: HTMLCanvasElement | null; flash: number; k: number; op: HostOp | null }
interface Geometry { R: number; RO: number; thV: number; thS: number; T: number; ringRot: number; env: number; W: number; H: number; rot: boolean }

/** Each step's colour, from HALOFLUX's dispatch palette (lab.html ROLE_COL): teal gathers, pink builds, silver and white check and close. */
export const STEP_COLOR = ["#98e0cf", "#e6e8ec", "#98e0cf", "#f0a6c6", "#d7dae0", "#f0a6c6", "#cfd2d8", "#f4f5f7"];
const WHITE = "#f4f5f7", TEXT = "rgba(207,210,216,.92)", DIM = "rgba(154,158,167,.95)", TEAL = "#98e0cf", PINK = "#f0a6c6", LINE = "#3a3e46";
const MONO = '"JetBrains Mono",Consolas,monospace';
const SANS = '"PingFang SC","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif';
/** A card is 40 px along the ring with a 6 px gap. */
const CARD = 40, GAP = 6;

const pad = (n: number, width = 3) => String(Math.max(0, n)).padStart(width, "0");
const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s` : `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`);

/** Draws `text` at `x` in the context's own alignment, cut with an ellipsis to `width`. */
function fill(c: CanvasRenderingContext2D, text: string, x: number, y: number, width: number) {
  if (!text) return;
  if (c.measureText(text).width <= width) { c.fillText(text, x, y); return; }
  let low = 0, high = text.length;
  while (low < high) { const mid = (low + high + 1) >> 1; if (c.measureText(`${text.slice(0, mid)}…`).width <= width) low = mid; else high = mid - 1; }
  c.fillText(`${text.slice(0, low)}…`, x, y);
}

export function createResearchHost() {
  let slots: Slot[] = [];
  let pitch = 0.1;
  let anchor = -0.55;
  let ops: HostOp[] = [];
  let total = 0;
  let steps: HostStep[] = [];
  let live = false;

  const slotOf = (n: number) => (slots.length ? slots[((n - 1) % slots.length + slots.length) % slots.length] : null);

  /** Puts each operation on its slot; a slot whose operation or state changed is drawn again, and flashes when it settled. */
  function place(previous: Map<string, HostOp>) {
    const held = new Set<Slot>();
    for (const op of ops) {
      const slot = slotOf(op.n);
      if (!slot) continue;
      held.add(slot);
      const before = previous.get(op.key);
      if (slot.op?.key !== op.key || before?.state !== op.state || before?.label !== op.label || before?.detail !== op.detail || before?.ms !== op.ms) {
        slot.op = op; slot.c = null;
        if (before && before.state === "running" && op.state !== "running") slot.flash = Math.max(slot.flash, op.state === "error" ? 0.9 : 0.7);
        if (!before) slot.flash = Math.max(slot.flash, 0.5);
      }
    }
    for (const slot of slots) if (!held.has(slot) && slot.op) { slot.op = null; slot.c = null; }
  }

  const host = {
    slots(R: number, RO: number) {
      const mid = R + (RO - R) * 0.42;
      const count = Math.max(24, Math.floor((2 * Math.PI * mid) / (CARD + GAP)));
      pitch = (2 * Math.PI) / count;
      slots = Array.from({ length: count }, (_, k) => ({ a: -k * pitch, da: CARD / mid, hpx: CARD, c: null, flash: 0, k, op: null }));
      // A resize redraws the cards where they were, without flashing them as new.
      place(new Map(ops.map(op => [op.key, op])));
      return slots;
    },
    renderSlot(s: Slot, band: number, rim: number, scale: number) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.ceil(band * scale)); c.height = Math.max(1, Math.ceil((s.hpx + 2) * scale));
      const x = c.getContext("2d");
      if (!x) return c;
      x.scale(scale, scale); x.textBaseline = "top";
      const h = s.hpx, dz0 = rim + 6, dz1 = band * 0.76, oz0 = band * 0.8, oz1 = band - rim - 5;
      const op = s.op;
      if (!op) {
        // Nothing here yet: the slot's place on the ruler, nothing more.
        x.fillStyle = "rgba(207,210,216,.12)"; x.fillRect(oz0, h / 2, Math.max(2, (oz1 - oz0) * 0.3), 0.8);
        return c;
      }
      x.fillStyle = op.state === "error" ? PINK : op.state === "running" ? TEAL : "rgba(207,210,216,.5)";
      x.fillRect(dz0, 2, 1.8, h - 2);
      const tx = dz0 + 6, width = Math.max(10, dz1 - tx);
      x.font = `700 5.4px ${MONO}`; x.fillStyle = DIM;
      fill(x, `${STEP_CODES[op.step] ?? "STEP"} · #${pad(op.n)}`, tx, 3, width);
      x.font = `600 9px ${SANS}`; x.fillStyle = op.state === "error" ? PINK : WHITE;
      fill(x, op.label, tx, 11, width);
      x.font = `400 6.8px ${SANS}`; x.fillStyle = TEXT;
      fill(x, op.detail, tx, 22.5, width);
      x.font = `400 6px ${SANS}`; x.fillStyle = DIM;
      fill(x, `${op.who}${op.ms !== null && op.state !== "running" ? ` · ${seconds(op.ms)}` : ""}${op.state === "running" ? " · 进行中" : op.state === "error" ? " · 出错" : " · ✓"}`, tx, 32, width);
      // The ruler column: the operation's number and one tick per step up to its own, in the step's colour.
      x.font = `600 5px ${MONO}`; x.fillStyle = TEXT; x.fillText(pad(op.n), oz0, 3);
      x.fillStyle = STEP_COLOR[op.step] ?? TEXT;
      for (let i = 0; i <= op.step && oz0 + i * 3.4 < oz1; i++) x.fillRect(oz0 + i * 3.4, 12, 2.2, 1.4);
      return c;
    },
    ringTarget() {
      return anchor + Math.max(0, total - 1) * pitch;
    },
    calloutAngle() {
      return anchor;
    },
    overlay(c: CanvasRenderingContext2D, g: Geometry) {
      const mid = g.R + (g.RO - g.R) * 0.42;
      // The newest card sits near the top of what is shown, under the corner's controls, with room for the earlier ones below it.
      anchor = -Math.asin(Math.min(0.92, Math.max(0.1, (g.H / 2 - Math.min(88, g.H * 0.2)) / mid)));
      if (!steps.length) return;
      const rNode = g.R - 34, rTrack = g.R - 12;
      const span = Math.asin(Math.min(0.95, Math.max(0.1, (g.H / 2 - 34) / rNode)));
      const angle = (i: number) => -span + (2 * span * i) / Math.max(1, steps.length - 1);
      const current = steps.findIndex(step => step.state === "current");
      // Labels sit above one another, so use the closest vertical spacing, at the ends of the arc.
      const apart = rNode * (Math.sin(angle(1)) - Math.sin(angle(0)));
      const roomy = apart >= 40, named = apart >= 22;
      c.save();
      c.globalCompositeOperation = "source-over";
      c.lineCap = "round";
      // The track: done between done stations, under way into the current one, quiet ahead.
      for (let i = 0; i < steps.length - 1; i++) {
        const done = steps[i].state === "done" && (steps[i + 1].state !== "waiting");
        const into = steps[i].state === "done" && steps[i + 1].state === "current";
        c.beginPath(); c.arc(0, 0, rTrack, angle(i), angle(i + 1));
        c.strokeStyle = done ? "rgba(230,233,240,.75)" : "rgba(58,62,70,.9)";
        c.lineWidth = done ? 2 : 1.2;
        if (into && live) { c.setLineDash([6, 5]); c.lineDashOffset = -g.T * 18; c.strokeStyle = TEAL; }
        c.stroke(); c.setLineDash([]);
      }
      // From the current station to the newest card: the work at this step is the card the ring has just turned to.
      if (current >= 0 && ops.length) {
        const a = angle(current);
        c.beginPath(); c.moveTo(Math.cos(a) * (rNode + 8), Math.sin(a) * (rNode + 8));
        c.lineTo(Math.cos(anchor) * (g.R - 2), Math.sin(anchor) * (g.R - 2));
        c.strokeStyle = live ? "rgba(152,224,207,.55)" : "rgba(152,224,207,.25)"; c.lineWidth = 1; c.stroke();
        c.beginPath(); c.arc(Math.cos(anchor) * (g.R - 2), Math.sin(anchor) * (g.R - 2), 2.2, 0, Math.PI * 2); c.fillStyle = TEAL; c.fill();
      }
      steps.forEach((step, i) => {
        const a = angle(i), px = Math.cos(a) * rNode, py = Math.sin(a) * rNode;
        const on = step.state === "current";
        if (on) {
          const r = 10 + (live ? 6 * g.env + 1.5 * Math.sin(g.T * 3) : 0);
          c.beginPath(); c.arc(px, py, r, 0, Math.PI * 2);
          c.strokeStyle = `rgba(152,224,207,${live ? 0.35 + 0.5 * g.env : 0.3})`; c.lineWidth = 1.2; c.stroke();
        }
        c.beginPath();
        c.moveTo(px, py - 6); c.lineTo(px + 6, py); c.lineTo(px, py + 6); c.lineTo(px - 6, py); c.closePath();
        if (step.state === "done") { c.fillStyle = "#cfd2d8"; c.fill(); }
        else if (on) { c.fillStyle = TEAL; c.shadowColor = TEAL; c.shadowBlur = live ? 12 : 4; c.fill(); c.shadowBlur = 0; }
        else { c.fillStyle = "#08090b"; c.fill(); c.strokeStyle = LINE; c.lineWidth = 1.2; c.stroke(); }
        // A portrait phone draws the scene turned; its rail says the steps, the stations keep their marks.
        if (g.rot || (!named && !on)) return;
        const title = `${pad(i + 1, 2)} ${step.label}`;
        const note = !roomy ? "" : step.working.length ? `${step.working.join("、")} 正在工作` : step.note;
        c.font = `700 13px ${SANS}`;
        const tw = c.measureText(title).width;
        c.font = `400 11px ${SANS}`;
        const nw = note ? Math.min(150, c.measureText(note).width) : 0;
        const w = Math.max(tw, nw) + 14, right = px - 14, top = py - (note ? 17 : 9);
        c.fillStyle = "rgba(8,9,11,.78)"; c.fillRect(right - w, top, w, note ? 34 : 18);
        c.textAlign = "right"; c.textBaseline = "top";
        c.font = `700 13px ${SANS}`; c.fillStyle = on ? WHITE : step.state === "done" ? TEXT : DIM;
        c.fillText(title, right - 6, top + 2);
        if (note) {
          c.font = `400 11px ${SANS}`; c.fillStyle = on && step.working.length ? TEAL : DIM;
          fill(c, note, right - 6, top + 19, 150);
        }
        c.textAlign = "left";
      });
      c.restore();
    },
  };

  return {
    host,
    /** The round as it now stands; returns whether anything the stage draws changed. */
    set(next: { ops: HostOp[]; total: number; steps: HostStep[]; live: boolean }) {
      const previous = new Map(ops.map(op => [op.key, op]));
      const stepsChanged = JSON.stringify(next.steps) !== JSON.stringify(steps) || next.live !== live;
      ops = next.ops; total = next.total; steps = next.steps; live = next.live;
      place(previous);
      return stepsChanged || next.ops.some(op => { const before = previous.get(op.key); return !before || before.state !== op.state; });
    },
  };
}

const STEP_CODES = RESEARCH_STEPS.map(step => step.code);
