import { CURVES, type CurveId } from "./curves.ts";
import { apply, inv, toRec709 } from "./gamuts.ts";

/**
 * HLG / PQ → Rec.709, separate from camera log (display.ts). Two methods; constants come from ITU reports:
 *
 * - `scene-light` (HLG straight from the camera): Report ITU-R BT.2408's scene-light conversion, inverse HLG
 *   OETF then the BT.709 OETF, as an SDR camera would have recorded the scene. Gain from its §5.1.4.1 example
 *   (75% HLG = 100% SDR). BT.2408 names no knee for this, so highlights use the roll-off spline of its Annex 5,
 *   on the SDR signal of the largest channel (Annex 5's maxRGB option), which keeps hue and stays in gamut.
 *   Annex 5 defines the spline for PQ; using it on the SDR signal is our adaptation. BT.2408 prefers
 *   display light for general SDR output and recommends scene light for matching SDR cameras.
 * - `bt2446a` (graded HDR, and PQ): display light (HLG with its OOTF), then Report ITU-R BT.2446-1 Method A
 *   (tables 2 and 3). Darker midtones. Assumes a 1 000 cd/m² master, so PQ light above that is clipped.
 *
 * BT.2020 → BT.709 is the plain matrix with clipping.
 */

type RGB = [number, number, number];
/** Also stored in the manifest: rename a method when its maths changes, so `scan` re-measures clips made with it. */
export type HdrMethod = "scene-light" | "bt2446a";
export type HdrCurve = Extract<CurveId, "hlg" | "pq">;

const L_HDR = 1000;
const L_SDR = 100;
/** BT.2100 HLG system gamma at 1 000 cd/m². */
const HLG_GAMMA = 1.2;
/** CURVES.pq is scaled so that 203 cd/m² = 1. */
const PQ_UNIT_NITS = 203;

const [KR, KG, KB] = [0.2627, 0.678, 0.0593];
const luma = (c: RGB) => KR * c[0] + KG * c[1] + KB * c[2];
const map = (c: RGB, f: (x: number) => number): RGB => [f(c[0]), f(c[1]), f(c[2])];
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const to24 = (x: number) => clamp01(x) ** (1 / 2.4);
const from24 = (x: number) => clamp01(x) ** 2.4;

const TO_709 = toRec709("rec2020");
const FROM_709 = inv(TO_709);

/** HDR signal (0–1, BT.2020) → display light in cd/m² on a 1 000 cd/m² display. */
export function hdrToNits(curve: HdrCurve, signal: RGB): RGB {
  if (curve === "pq") return map(signal, (v) => CURVES.pq.decode(v) * PQ_UNIT_NITS);
  const scene = map(signal, (v) => CURVES.hlg.decode(Math.max(0, v)) / CURVES.hlg.decode(1));
  const ootf = L_HDR * luma(scene) ** (HLG_GAMMA - 1);
  return map(scene, (x) => x * ootf);
}

function nitsToHdr(curve: HdrCurve, nits: RGB): RGB {
  if (curve === "pq") return map(nits, (x) => CURVES.pq.encode(x / PQ_UNIT_NITS));
  const y = luma(nits) / L_HDR;
  const inverseOotf = y > 0 ? y ** ((1 - HLG_GAMMA) / HLG_GAMMA) / L_HDR : 0;
  return map(nits, (x) => CURVES.hlg.encode(x * inverseOotf * CURVES.hlg.decode(1)));
}

const rho = (peak: number) => 1 + 32 * (peak / 10000) ** (1 / 2.4);
const RHO_HDR = rho(L_HDR);
const RHO_SDR = rho(L_SDR);

/** Method A luma curve (table 2, steps 1–3): HDR luma Y′ → SDR luma Y′. */
function toneMap(y: number): number {
  const p = Math.log(1 + (RHO_HDR - 1) * y) / Math.log(RHO_HDR);
  const c = p <= 0.7399 ? 1.077 * p : p < 0.9909 ? -1.151 * p * p + 2.7811 * p - 0.6302 : 0.5 * p + 0.5;
  return (RHO_SDR ** c - 1) / (RHO_SDR - 1);
}

/** x in [lo, hi] where the increasing function f reaches `target`. */
function bisect(f: (x: number) => number, target: number, lo: number, hi: number): number {
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** HDR signal (0–1, BT.2020) → Rec.709 display signal (0–1, gamma 2.4), Method A. */
export function hdrToRec709(curve: HdrCurve, signal: RGB): RGB {
  const hdr = map(hdrToNits(curve, signal), (x) => to24(x / L_HDR));
  const y = luma(hdr);
  if (y <= 0) return [0, 0, 0];
  const ySdr = toneMap(y);
  const scale = ySdr / (1.1 * y);
  const cb = (scale * (hdr[2] - y)) / 1.8814;
  const cr = (scale * (hdr[0] - y)) / 1.4746;
  const yOut = ySdr - Math.max(0.1 * cr, 0);
  const sdr: RGB = [yOut + 1.4746 * cr, yOut - 0.16455 * cb - 0.57135 * cr, yOut + 1.8814 * cb];
  return map(apply(TO_709, map(sdr, from24)), to24);
}

/** Inverse of `hdrToRec709` for colours it does not clip. Used to make HDR test footage. */
export function rec709ToHdr(curve: HdrCurve, rgb: RGB): RGB {
  const sdr = map(apply(FROM_709, map(rgb, from24)), to24);
  const yOut = luma(sdr);
  const cb = (sdr[2] - yOut) / 1.8814;
  const cr = (sdr[0] - yOut) / 1.4746;
  const ySdr = yOut + Math.max(0.1 * cr, 0);
  if (ySdr <= 0) return [0, 0, 0];
  const y = bisect(toneMap, ySdr, 0, 1);
  const scale = ySdr / (1.1 * y);
  const r = y + (1.4746 * cr) / scale;
  const b = y + (1.8814 * cb) / scale;
  const g = (y - KR * r - KB * b) / KG;
  return nitsToHdr(curve, map([r, g, b], (x) => from24(x) * L_HDR));
}

const oetf709 = (l: number) => (l < 0.018 ? 4.5 * l : 1.099 * l ** 0.45 - 0.099);
const inverseOetf709 = (v: number) => (v < 0.081 ? v / 4.5 : ((v + 0.099) / 1.099) ** (1 / 0.45));

/** BT.2408 §5.1.4.1: scene light of 75% HLG, which becomes 100% SDR before the knee. */
const SCENE_GAIN = CURVES.hlg.decode(0.75) / CURVES.hlg.decode(1);
/** SDR signal of the brightest HLG scene light, before the knee. */
const SCENE_PEAK = oetf709(1 / SCENE_GAIN);

/** BT.2408 Annex 5 roll-off (steps 2–4): unchanged below the knee, then a Hermite spline from `SCENE_PEAK` to 1. */
function knee(v: number): number {
  const maxLum = 1 / SCENE_PEAK;
  const start = 1.5 * maxLum - 0.5;
  const e = Math.min(1, v / SCENE_PEAK);
  if (e < start) return v;
  const t = (e - start) / (1 - start);
  return SCENE_PEAK * ((2 * t ** 3 - 3 * t ** 2 + 1) * start + (t ** 3 - 2 * t ** 2 + t) * (1 - start) + (-2 * t ** 3 + 3 * t ** 2) * maxLum);
}

/** HLG signal (0–1, BT.2020) → Rec.709 signal (0–1), scene light. */
export function hlgSceneToRec709(signal: RGB): RGB {
  const scene = map(signal, (v) => CURVES.hlg.decode(Math.max(0, v)) / CURVES.hlg.decode(1));
  const light = map(apply(TO_709, scene), (x) => Math.max(0, x / SCENE_GAIN));
  const max = Math.max(...light);
  if (max <= 0) return [0, 0, 0];
  const scale = inverseOetf709(knee(oetf709(max))) / max;
  return map(light, (x) => clamp01(oetf709(x * scale)));
}

/** Inverse of `hlgSceneToRec709` for colours it does not clip. Used to make HLG test footage. */
export function rec709ToHlgScene(rgb: RGB): RGB {
  const light = map(rgb, (v) => inverseOetf709(clamp01(v)));
  const max = Math.max(...light);
  if (max <= 0) return [0, 0, 0];
  const before = inverseOetf709(bisect(knee, oetf709(max), 0, SCENE_PEAK));
  const scene = apply(FROM_709, map(light, (x) => (x * before * SCENE_GAIN) / max));
  return map(scene, (x) => CURVES.hlg.encode(Math.max(0, x) * CURVES.hlg.decode(1)));
}
