import type { Localized } from "../presets/schema.ts";

/**
 * Creative looks, applied to display-referred Rec.709 RGB (0–1) after the camera conversion.
 * They are deliberately moderate: a starting point for the colorist, not a finished grade.
 */
export interface LookParams {
  /** Contrast around a mid-grey pivot; 1 = unchanged. */
  contrast: number;
  /** 1 = unchanged, 0 = black and white. */
  saturation: number;
  /** Warm (+) / cool (−) white balance shift. */
  warmth: number;
  /** Lifts black to this level ("faded" film blacks). */
  blackLift: number;
  /** Highest output level (soft highlight ceiling). */
  whiteLevel: number;
  /** Colour pushed into shadows and highlights; RGB direction, luma is removed. */
  shadowTint: readonly [number, number, number];
  highlightTint: readonly [number, number, number];
  tintAmount: number;
}

export interface Look {
  id: string;
  name: Localized;
  summary: Localized;
  params: LookParams;
}

const NEUTRAL: LookParams = {
  contrast: 1,
  saturation: 1,
  warmth: 0,
  blackLift: 0,
  whiteLevel: 1,
  shadowTint: [0, 0, 0],
  highlightTint: [0, 0, 0],
  tintAmount: 0,
};

const look = (id: string, en: string, zh: string, sEn: string, sZh: string, params: Partial<LookParams>): Look => ({
  id,
  name: { en, zh },
  summary: { en: sEn, zh: sZh },
  params: { ...NEUTRAL, ...params },
});

export const LOOKS: readonly Look[] = [
  look("none", "None (accurate conversion only)", "无风格（只做准确还原）", "Camera colours converted to standard Rec.709, nothing added.", "只把 Log 还原成标准画面，不加风格。", {}),
  look("cinematic", "Cinematic (teal & orange)", "好莱坞电影感（青橙色调）", "Filmic contrast, teal shadows, warm highlights and skin, slightly lifted blacks.", "电影感反差，暗部偏青、亮部和肤色偏暖，黑位略微提起。", {
    contrast: 1.22,
    saturation: 0.92,
    warmth: 0.015,
    blackLift: 0.025,
    whiteLevel: 0.97,
    shadowTint: [-0.6, 0.15, 0.45],
    highlightTint: [0.55, 0.15, -0.7],
    tintAmount: 0.07,
  }),
  look("warm-film", "Warm film", "温暖胶片", "Soft contrast, warm tone, faded blacks and gentle highlights.", "柔和反差、暖色调、褪色的黑位和柔和的高光。", {
    contrast: 1.08,
    saturation: 0.95,
    warmth: 0.05,
    blackLift: 0.05,
    whiteLevel: 0.95,
    highlightTint: [0.4, 0.2, -0.6],
    tintAmount: 0.03,
  }),
  look("clean", "Clean & bright", "干净通透", "A touch more contrast and colour, neutral white balance.", "略增反差和饱和度，白平衡保持中性。", { contrast: 1.1, saturation: 1.08 }),
  look("vivid-travel", "Vivid travel", "鲜艳旅拍", "Rich colour and punchy contrast for landscapes and travel.", "色彩浓郁、反差有力，适合风景和旅拍。", { contrast: 1.14, saturation: 1.22, warmth: 0.02 }),
  look("moody-cool", "Moody cool", "冷调情绪", "Cool, muted colour with deeper shadows.", "冷色、低饱和，暗部更深。", {
    contrast: 1.16,
    saturation: 0.78,
    warmth: -0.05,
    blackLift: 0.015,
    shadowTint: [-0.5, 0, 0.5],
    tintAmount: 0.04,
  }),
  look("bleach-bypass", "Bleach bypass", "漂白效果（硬朗）", "Low saturation, hard contrast: gritty, war-film feel.", "低饱和、高反差，粗粝的战争片质感。", { contrast: 1.38, saturation: 0.55, whiteLevel: 0.98 }),
];

export function getLook(id: string): Look {
  const l = LOOKS.find((x) => x.id === id);
  if (!l) throw new Error(`unknown look "${id}" (known: ${LOOKS.map((x) => x.id).join(", ")})`);
  return l;
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const PIVOT = 0.42;

/** Power contrast around a pivot: monotonic, fixes 0, 1 and the pivot. */
function contrast(x: number, c: number): number {
  if (c === 1) return x;
  const v = clamp01(x);
  return v < PIVOT ? PIVOT * (v / PIVOT) ** c : 1 - (1 - PIVOT) * ((1 - v) / (1 - PIVOT)) ** c;
}

function zeroLuma(t: readonly [number, number, number]): [number, number, number] {
  const y = luma(t[0], t[1], t[2]);
  return [t[0] - y, t[1] - y, t[2] - y];
}

export function applyLook(rgb: readonly [number, number, number], p: LookParams): [number, number, number] {
  let [r, g, b] = rgb;
  if (p.warmth) {
    const y0 = luma(r, g, b);
    r *= 1 + p.warmth;
    b *= 1 - p.warmth;
    const k = y0 > 0 ? y0 / Math.max(1e-6, luma(r, g, b)) : 1;
    r *= k;
    g *= k;
    b *= k;
  }
  [r, g, b] = [contrast(r, p.contrast), contrast(g, p.contrast), contrast(b, p.contrast)];
  if (p.saturation !== 1) {
    const y = luma(r, g, b);
    [r, g, b] = [y + p.saturation * (r - y), y + p.saturation * (g - y), y + p.saturation * (b - y)];
  }
  if (p.tintAmount) {
    const y = clamp01(luma(r, g, b));
    const ws = (1 - smooth(0, 0.55, y)) * p.tintAmount;
    const wh = smooth(0.45, 1, y) * p.tintAmount;
    const s = zeroLuma(p.shadowTint);
    const h = zeroLuma(p.highlightTint);
    r += ws * s[0] + wh * h[0];
    g += ws * s[1] + wh * h[1];
    b += ws * s[2] + wh * h[2];
  }
  const span = p.whiteLevel - p.blackLift;
  return [clamp01(p.blackLift + span * clamp01(r)), clamp01(p.blackLift + span * clamp01(g)), clamp01(p.blackLift + span * clamp01(b))];
}
