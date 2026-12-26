import { readFile, writeFile } from "node:fs/promises";
import { CURVES } from "./curves.ts";
import { makeDisplayTransform, type DisplayOptions } from "./display.ts";
import { apply, inv, toRec709 } from "./gamuts.ts";
import { hdrToRec709, hlgSceneToRec709, rec709ToHdr, rec709ToHlgScene, type HdrCurve } from "./hdr.ts";
import { applyLook as applyLookBase, getLook, type LookParams } from "./looks.ts";
import { getProfile, type InputProfile } from "./profiles.ts";

/** A 3D LUT: `size`³ RGB triples, red varying fastest (the .cube order). */
export interface Lut3D {
  size: number;
  data: Float32Array;
  title?: string;
}

/**
 * How the source file stores levels. Most cameras record "legal" (video) range; ffmpeg and Resolve
 * both expand it to 0–1 before a LUT sees it, so the LUT must know where the camera's code values went.
 */
export type SignalRange = "legal" | "full";

type RGB = [number, number, number];

/** RGB as a LUT receives it (0–1) → value on the curve's own scale. */
function toCurveScale(v: number, signal: "cv" | "ire", range: SignalRange): number {
  if (signal === "cv") return range === "legal" ? (v * 876 + 64) / 1023 : v;
  return range === "legal" ? v : (v * 1023 - 64) / 876;
}

function fromCurveScale(c: number, signal: "cv" | "ire", range: SignalRange): number {
  if (signal === "cv") return range === "legal" ? (c * 1023 - 64) / 876 : c;
  return range === "legal" ? c : (c * 876 + 64) / 1023;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function buildFrom(size: number, f: (rgb: RGB) => RGB, title?: string): Lut3D {
  if (!Number.isInteger(size) || size < 2 || size > 129) throw new Error(`LUT size must be 2–129, got ${size}`);
  const data = new Float32Array(size ** 3 * 3);
  const n = size - 1;
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const out = f([r / n, g / n, b / n]);
        data[i++] = clamp01(out[0]);
        data[i++] = clamp01(out[1]);
        data[i++] = clamp01(out[2]);
      }
  return { size, data, title };
}

/** Camera signal → scene-linear Rec.709, or null for profiles without a formula. */
export function sceneLinearFn(profile: InputProfile, range: SignalRange): ((rgb: RGB) => RGB) | null {
  if (profile.support !== "formula" || !profile.curve || !profile.gamut) return null;
  const curve = CURVES[profile.curve];
  const m = toRec709(profile.gamut);
  return (rgb) => apply(m, [curve.decode(toCurveScale(rgb[0], curve.signal, range)), curve.decode(toCurveScale(rgb[1], curve.signal, range)), curve.decode(toCurveScale(rgb[2], curve.signal, range))]);
}

/** HLG and PQ profiles take their own path (hdr.ts), both ways; camera log goes through display.ts. */
function hdrFns(p: InputProfile): { decode: (rgb: RGB) => RGB; encode: (rgb: RGB) => RGB } | null {
  if (!p.hdr) return null;
  if (p.hdr === "scene-light") return { decode: hlgSceneToRec709, encode: rec709ToHlgScene };
  const curve = p.curve as HdrCurve;
  return { decode: (rgb) => hdrToRec709(curve, rgb), encode: (rgb) => rec709ToHdr(curve, rgb) };
}

export interface BuildLutOptions {
  profileId: string;
  lookId?: string;
  range?: SignalRange;
  size?: number;
  /** Log profiles only; HLG / PQ use the fixed methods in hdr.ts. */
  display?: DisplayOptions;
  /** Required for `official-lut` profiles: the manufacturer's camera → Rec.709 LUT. */
  officialLut?: Lut3D;
  /** Override the look's parameters (e.g. a strength slider). */
  look?: LookParams;
  /**
   * A shot's balance (`siftcut color balance`): red, green and blue gains in linear light, applied after the conversion
   * to Rec.709 and before the look. On Rec.709's 2.4 display gamma that is a slope of gain^(1/2.4) on each channel.
   */
  balance?: readonly [number, number, number];
}

/** One LUT that converts a camera's footage to Rec.709 and applies a look. */
export function buildLut(o: BuildLutOptions): Lut3D {
  const profile = getProfile(o.profileId);
  const look = o.look ?? getLook(o.lookId ?? "none").params;
  const range = o.range ?? "legal";
  const size = o.size ?? 33;
  const title = `SiftCut ${profile.id} ${range} -> Rec709${o.balance ? " + balance" : ""}${o.lookId && o.lookId !== "none" ? ` + ${o.lookId}` : ""}`;
  const slope = (o.balance ?? [1, 1, 1]).map((g) => g ** (1 / 2.4));
  const balanced = (rgb: RGB): RGB => (o.balance ? (rgb.map((v, i) => Math.min(1, Math.max(0, v) * slope[i]!)) as RGB) : rgb);
  const applyLook = (rgb: RGB, params: LookParams) => applyLookBase(balanced(rgb), params);

  if (profile.support === "none") return buildFrom(size, (rgb) => applyLook(rgb, look), title);
  if (profile.support === "official-lut") {
    if (!o.officialLut) throw new Error(`${profile.id} has no published formula: pass the manufacturer's LUT (${profile.officialLutHint?.en ?? "from their website"})`);
    const official = o.officialLut;
    return buildFrom(size, (rgb) => applyLook(sampleLut(official, rgb), look), title);
  }
  const hdr = hdrFns(profile);
  if (hdr) return buildFrom(size, (rgb) => applyLook(hdr.decode(rgb.map((v) => toCurveScale(v, "ire", range)) as RGB), look), title);
  const toLinear = sceneLinearFn(profile, range)!;
  const display = makeDisplayTransform(o.display);
  return buildFrom(
    size,
    (rgb) => {
      const lin = toLinear(rgb);
      return applyLook([display.forward(lin[0]), display.forward(lin[1]), display.forward(lin[2])], look);
    },
    title,
  );
}

/** The inverse of the camera conversion (Rec.709 display → camera log). Used to make log test footage. */
export function buildEncodeLut(profileId: string, o: { range?: SignalRange; size?: number; display?: DisplayOptions } = {}): Lut3D {
  const profile = getProfile(profileId);
  if (profile.support !== "formula" || !profile.curve || !profile.gamut) throw new Error(`${profileId} has no formula to invert`);
  const curve = CURVES[profile.curve];
  const range = o.range ?? "legal";
  const hdr = hdrFns(profile);
  const title = `SiftCut Rec709 -> ${profile.id} ${range}`;
  if (hdr) return buildFrom(o.size ?? 33, (rgb) => hdr.encode(rgb).map((v) => fromCurveScale(v, "ire", range)) as RGB, title);
  const back = inv(toRec709(profile.gamut));
  const display = makeDisplayTransform(o.display);
  return buildFrom(o.size ?? 33, (rgb) => {
    const cam = apply(back, [display.inverse(rgb[0]), display.inverse(rgb[1]), display.inverse(rgb[2])]);
    return cam.map((x) => fromCurveScale(curve.encode(Math.max(x, -0.01)), curve.signal, range)) as RGB;
  }, title);
}

/** Trilinear lookup. */
export function sampleLut(lut: Lut3D, rgb: readonly [number, number, number]): RGB {
  const n = lut.size - 1;
  const pos = rgb.map((v) => clamp01(v) * n);
  const i0 = pos.map((p) => Math.min(Math.floor(p), n - 1));
  const f = pos.map((p, k) => p - i0[k]!);
  const at = (r: number, g: number, b: number, c: number) => lut.data[((b * lut.size + g) * lut.size + r) * 3 + c]!;
  const out: RGB = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let acc = 0;
    for (let dz = 0; dz < 2; dz++)
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const w = (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!);
          acc += w * at(i0[0]! + dx, i0[1]! + dy, i0[2]! + dz, c);
        }
    out[c] = acc;
  }
  return out;
}

export function formatCube(lut: Lut3D): string {
  const lines = [`TITLE "${(lut.title ?? "SiftCut").replace(/"/g, "'")}"`, `LUT_3D_SIZE ${lut.size}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"];
  for (let i = 0; i < lut.data.length; i += 3) lines.push(`${lut.data[i]!.toFixed(6)} ${lut.data[i + 1]!.toFixed(6)} ${lut.data[i + 2]!.toFixed(6)}`);
  return `${lines.join("\n")}\n`;
}

export function parseCube(text: string): Lut3D {
  let size = 0;
  let title: string | undefined;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "");
    else if (key === "LUT_3D_SIZE") size = Number(rest[0]);
    else if (key === "LUT_1D_SIZE") throw new Error("1D LUTs are not supported; use a 3D .cube");
    else if (key === "DOMAIN_MIN") min = rest.map(Number);
    else if (key === "DOMAIN_MAX") max = rest.map(Number);
    else if (/^[-+.\d]/.test(key!)) {
      const row = line.split("#", 1)[0]!.trim().split(/\s+/).map(Number);
      if (row.length !== 3 || !row.every((v) => Number.isFinite(Math.fround(v)))) throw new Error("Invalid .cube row. Expected three finite numbers.");
      values.push(...row);
    }
  }
  if (!size) throw new Error("not a 3D .cube file (no LUT_3D_SIZE)");
  if (!Number.isInteger(size) || size < 2) throw new Error("Invalid .cube grid size.");
  if (values.length !== size ** 3 * 3) throw new Error(`.cube has ${values.length / 3} entries, expected ${size ** 3}`);
  if (min.some((v) => v !== 0) || max.some((v) => v !== 1)) throw new Error("only DOMAIN 0–1 .cube files are supported");
  return { size, data: Float32Array.from(values), title };
}

export const readCube = async (path: string) => parseCube(await readFile(path, "utf8"));
export const writeCube = (path: string, lut: Lut3D) => writeFile(path, formatCube(lut));

export interface LutDifference {
  /** Mean absolute difference per channel, 0–1 (×100 ≈ percent of full scale). */
  mean: number;
  max: number;
  /** Mean difference on near-neutral inputs, where skin and greys live. */
  neutralMean: number;
}

/** Compare two LUTs on a 17³ grid (they may have different sizes). */
export function compareLuts(a: Lut3D, b: Lut3D, grid = 17): LutDifference {
  let sum = 0;
  let max = 0;
  let nSum = 0;
  let nCount = 0;
  let count = 0;
  const n = grid - 1;
  for (let bi = 0; bi <= n; bi++)
    for (let gi = 0; gi <= n; gi++)
      for (let ri = 0; ri <= n; ri++) {
        const rgb: RGB = [ri / n, gi / n, bi / n];
        const x = sampleLut(a, rgb);
        const y = sampleLut(b, rgb);
        const d = (Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2])) / 3;
        sum += d;
        count++;
        max = Math.max(max, Math.abs(x[0] - y[0]), Math.abs(x[1] - y[1]), Math.abs(x[2] - y[2]));
        if (Math.max(...rgb) - Math.min(...rgb) <= 0.15) {
          nSum += d;
          nCount++;
        }
      }
  return { mean: sum / count, max, neutralMean: nCount ? nSum / nCount : 0 };
}
