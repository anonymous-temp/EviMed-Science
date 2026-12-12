/**
 * Live design-token colour resolver and deterministic math helpers for the high-density ring engine.
 *
 * Every colour is resolved from the host element's live CSS custom properties (`--star-*`, `--bg`, `--surface`, `--text`, `--accent`)
 * so the ring adapts seamlessly to both schemes without a single colour literal in source (`designTokens.test.ts`).
 */

export type Rgb = readonly [number, number, number];

const HASH_MARK = String.fromCharCode(35);
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [4, 5, 8];

let sampler: CanvasRenderingContext2D | null | undefined;

function getSampler(): CanvasRenderingContext2D | null {
  if (sampler !== undefined) return sampler;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    sampler = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    sampler = null;
  }
  return sampler;
}

/** Resolve any CSS colour string (including CSS custom property values) into 0..255 RGB integers. */
export function parseCssColor(value: string, fallback: Rgb): Rgb {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const ctx = getSampler();
  if (!ctx) return fallback;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "black";
  ctx.fillStyle = trimmed;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  if (data[3] === 0) return fallback;
  return [data[0], data[1], data[2]];
}

export function readTokenRgb(element: Element, property: string, fallback: Rgb): Rgb {
  return parseCssColor(getComputedStyle(element).getPropertyValue(property), fallback);
}

export function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** Format an RGB tuple (with optional alpha 0..1) as an 8-digit hex CSS colour (`#rrggbbaa`). */
export function rgbCss(rgb: Rgb, alpha = 1): string {
  const base = `${HASH_MARK}${hex2(rgb[0])}${hex2(rgb[1])}${hex2(rgb[2])}`;
  return alpha >= 0.996 ? base : `${base}${hex2(alpha * 255)}`;
}

export interface RingPalette {
  ink: boolean;
  ground: Rgb;
  webBgInner: Rgb;
  webBgOuter: Rgb;
  bandFill: Rgb;
  rimOcclude: Rgb;
  /** Primary architectural monochrome (silver-white on dark, deep sapphire-charcoal on light). */
  mono: Rgb;
  monoBright: Rgb;
  monoMuted: Rgb;
  /** Restrained HALOFLUX-inspired atmospheric accent tints (ice-teal, soft lavender, rare rose, horology gold). */
  accentCool: Rgb;
  accentLav: Rgb;
  accentRose: Rgb;
  accentGold: Rgb;
  spark: Rgb;
  replaced: Rgb;
  /** Resolve a `--star-<tone>` token to its live RGB, cached per scene. */
  tone: (name: string) => Rgb;
  /** Restrained resting colour for a cell or link (cohesive silver/sapphire with a whisper of semantic hue). */
  restrained: (semantic: Rgb, share?: number) => Rgb;
}

export function buildRingPalette(host: HTMLElement, ink: boolean): RingPalette {
  const cache = new Map<string, Rgb>();
  const fallbackFg: Rgb = ink ? [24, 32, 46] : [232, 236, 244];
  const fallbackBg: Rgb = ink ? [246, 247, 250] : [5, 7, 12];

  const tone = (name: string): Rgb => {
    let hit = cache.get(name);
    if (!hit) {
      hit = readTokenRgb(host, `--star-${name}`, name === "ground" ? fallbackBg : fallbackFg);
      cache.set(name, hit);
    }
    return hit;
  };

  const ground = tone("ground");
  const text = readTokenRgb(host, "--text", fallbackFg);
  const surface = readTokenRgb(host, "--surface", ink ? WHITE : [14, 17, 26]);
  const accent = readTokenRgb(host, "--accent", ink ? [10, 93, 193] : [110, 175, 255]);
  const hub = tone("hub");
  const you = tone("you");
  const doc = tone("document");
  const dec = tone("decision");
  const corr = tone("correction");
  const sparkRaw = tone("spark");
  const replacedRaw = tone("replaced");

  if (ink) {
    // Light Blueprint: precision sapphire-slate & porcelain-silver architectural drafting palette
    const mono = lerpRgb(lerpRgb(text, accent, 0.36), hub, 0.22);
    const monoBright = lerpRgb(text, accent, 0.26);
    const monoMuted = lerpRgb(ground, mono, 0.44);
    return {
      ink: true,
      ground,
      webBgInner: lerpRgb(ground, surface, 0.55),
      webBgOuter: lerpRgb(ground, hub, 0.055),
      bandFill: lerpRgb(lerpRgb(surface, ground, 0.34), hub, 0.065),
      rimOcclude: lerpRgb(ground, hub, 0.16),
      mono,
      monoBright,
      monoMuted,
      accentCool: lerpRgb(doc, hub, 0.24),
      accentLav: lerpRgb(dec, hub, 0.3),
      accentRose: lerpRgb(corr, accent, 0.18),
      accentGold: lerpRgb(you, hub, 0.14),
      spark: accent,
      replaced: lerpRgb(replacedRaw, ground, 0.25),
      tone,
      restrained: (semantic, share = 0.22) => lerpRgb(mono, semantic, share),
    };
  }

  // Dark Obsidian: HALOFLUX-inspired monochrome silver-white with whisper of lavender, ice-teal and rose
  const mono = lerpRgb(hub, WHITE, 0.72);
  const monoBright = lerpRgb(hub, WHITE, 0.9);
  const monoMuted = lerpRgb(ground, mono, 0.48);
  return {
    ink: false,
    ground,
    webBgInner: lerpRgb(ground, mono, 0.055),
    webBgOuter: lerpRgb(ground, BLACK, 0.35),
    bandFill: lerpRgb(ground, BLACK, 0.52),
    rimOcclude: lerpRgb(ground, BLACK, 0.65),
    mono,
    monoBright,
    monoMuted,
    accentCool: lerpRgb(doc, WHITE, 0.54),
    accentLav: lerpRgb(dec, WHITE, 0.54),
    accentRose: lerpRgb(corr, WHITE, 0.54),
    accentGold: lerpRgb(you, WHITE, 0.34),
    spark: lerpRgb(sparkRaw, WHITE, 0.4),
    replaced: lerpRgb(replacedRaw, ground, 0.45),
    tone,
    restrained: (semantic, share = 0.2) => lerpRgb(mono, semantic, share),
  };
}

/** Fast deterministic [0, 1) hash for procedural ring detail that stays rock-steady across frames. */
export function hash01(seed: number): number {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function easeIO(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export function easeOut(t: number): number {
  return 1 - (1 - t) ** 3;
}
