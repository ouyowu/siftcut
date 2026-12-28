/**
 * Camera log and HDR transfer functions, from the manufacturers' published formulas.
 *
 * `decode` maps a signal value to scene-linear light (18% grey = 0.18); `encode` is its inverse.
 * `signal` says which scale the formula is written on:
 *   cv  — 10-bit code value / 1023 (most log white papers)
 *   ire — legal-range normalised: code 64 → 0, 940 → 1 (Canon Log, HLG, PQ)
 * LUT building converts the RGB that ffmpeg / Resolve hand to a LUT into that scale (see lut.ts).
 *
 * Every curve is checked in tests for continuity at its breakpoints, encode/decode round trips, and,
 * where the manufacturer states it, the code value of 18% grey.
 */

export type CurveId =
  | "slog3"
  | "vlog"
  | "logc3"
  | "logc4"
  | "clog3"
  | "flog"
  | "flog2"
  | "nlog"
  | "applelog"
  | "dlog"
  | "dlog2"
  | "log3g10"
  | "bmdfilm5"
  | "hlg"
  | "pq";

export interface TransferCurve {
  id: CurveId;
  signal: "cv" | "ire";
  decode(v: number): number;
  encode(x: number): number;
  /** Published signal value of 18% grey, where the manufacturer states one (on the `signal` scale). */
  midGray?: number;
  source: string;
}

const log10 = Math.log10;
const pow10 = (x: number) => 10 ** x;

// Sony S-Log3 (Sony "Technical Summary for S-Gamut3.Cine/S-Log3 and S-Gamut3/S-Log3").
const slog3: TransferCurve = {
  id: "slog3",
  signal: "cv",
  midGray: 420 / 1023,
  source: "Sony S-Log3 technical summary",
  encode: (x) => (x >= 0.01125 ? (420 + log10((x + 0.01) / (0.18 + 0.01)) * 261.5) / 1023 : (x * (171.2102946929 - 95) / 0.01125 + 95) / 1023),
  decode: (v) => (v >= 171.2102946929 / 1023 ? pow10((v * 1023 - 420) / 261.5) * (0.18 + 0.01) - 0.01 : ((v * 1023 - 95) * 0.01125) / (171.2102946929 - 95)),
};

// Panasonic V-Log (Panasonic "V-Log/V-Gamut Reference manual").
const VL = { b: 0.00873, c: 0.241514, d: 0.598206 };
const vlog: TransferCurve = {
  id: "vlog",
  signal: "cv",
  midGray: 433 / 1023,
  source: "Panasonic V-Log/V-Gamut reference manual",
  encode: (x) => (x < 0.01 ? 5.6 * x + 0.125 : VL.c * log10(x + VL.b) + VL.d),
  decode: (v) => (v < 0.181 ? (v - 0.125) / 5.6 : pow10((v - VL.d) / VL.c) - VL.b),
};

// ARRI LogC3, EI 800 (ARRI "ALEXA Log C Curve – Usage in VFX").
const LC3 = { cut: 0.010591, a: 5.555556, b: 0.052272, c: 0.24719, d: 0.385537, e: 5.367655, f: 0.092809 };
const logc3: TransferCurve = {
  id: "logc3",
  signal: "cv",
  midGray: 400 / 1023,
  source: "ARRI Log C3 (EI 800)",
  encode: (x) => (x > LC3.cut ? LC3.c * log10(LC3.a * x + LC3.b) + LC3.d : LC3.e * x + LC3.f),
  decode: (v) => (v > LC3.e * LC3.cut + LC3.f ? (pow10((v - LC3.d) / LC3.c) - LC3.b) / LC3.a : (v - LC3.f) / LC3.e),
};

// ARRI LogC4 (ARRI "LogC4 Logarithmic Color Space Specification").
const L4a = (2 ** 18 - 16) / 117.45;
const L4b = (1023 - 95) / 1023;
const L4c = 95 / 1023;
const L4s = (7 * Math.LN2 * 2 ** (7 - (14 * L4c) / L4b)) / (L4a * L4b);
const L4t = (2 ** (14 * (-L4c / L4b) + 6) - 64) / L4a;
const logc4: TransferCurve = {
  id: "logc4",
  signal: "cv",
  source: "ARRI LogC4 specification",
  encode: (x) => (x >= L4t ? ((Math.log2(L4a * x + 64) - 6) / 14) * L4b + L4c : (x - L4t) / L4s),
  decode: (v) => (v >= 0 ? (2 ** ((14 * (v - L4c)) / L4b + 6) - 64) / L4a : v * L4s + L4t),
};

// Canon Log 3 (Canon white paper). Written on IRE and on reflectance (scene linear = reflectance × 0.9).
const clog3: TransferCurve = {
  id: "clog3",
  signal: "ire",
  source: "Canon Log 3 white paper",
  encode: (lin) => {
    const x = lin / 0.9;
    if (x < -0.014) return -0.42889912 * log10(-x * 14.98325 + 1) + 0.07623209;
    if (x <= 0.014) return 2.3069815 * x + 0.073059361;
    return 0.42889912 * log10(x * 14.98325 + 1) + 0.069886632;
  },
  decode: (v) => {
    let x: number;
    if (v < 0.04076162) x = -(pow10((0.07623209 - v) / 0.42889912) - 1) / 14.98325;
    else if (v <= 0.105357102) x = (v - 0.073059361) / 2.3069815;
    else x = (pow10((v - 0.069886632) / 0.42889912) - 1) / 14.98325;
    return x * 0.9;
  },
};

// Fujifilm F-Log and F-Log2 (Fujifilm "F-Log Data Sheet", "F-Log2 Data Sheet").
function fujiLog(id: "flog" | "flog2", k: { a: number; b: number; c: number; d: number; e: number; f: number; cut1: number; cut2: number }, mid: number, source: string): TransferCurve {
  return {
    id,
    signal: "cv",
    midGray: mid,
    source,
    encode: (x) => (x >= k.cut1 ? k.c * log10(k.a * x + k.b) + k.d : k.e * x + k.f),
    decode: (v) => (v >= k.cut2 ? (pow10((v - k.d) / k.c) - k.b) / k.a : (v - k.f) / k.e),
  };
}
const flog = fujiLog("flog", { a: 0.555556, b: 0.009468, c: 0.344676, d: 0.790453, e: 8.735631, f: 0.092864, cut1: 0.00089, cut2: 0.100537775223865 }, 0.4593, "Fujifilm F-Log data sheet");
const flog2 = fujiLog("flog2", { a: 5.555556, b: 0.064829, c: 0.245281, d: 0.384316, e: 8.799461, f: 0.092864, cut1: 0.000889, cut2: 0.100686685370811 }, 0.391, "Fujifilm F-Log2 data sheet");

// Nikon N-Log (Nikon "N-Log Specification Document").
const nlog: TransferCurve = {
  id: "nlog",
  signal: "cv",
  source: "Nikon N-Log specification",
  encode: (x) => (x < 0.328 ? (650 * Math.cbrt(x + 0.0075)) / 1023 : (150 * Math.log(Math.max(x, 1e-12)) + 619) / 1023),
  decode: (v) => (v * 1023 < 452 ? (v * 1023 / 650) ** 3 - 0.0075 : Math.exp((v * 1023 - 619) / 150)),
};

// Apple Log (Apple "Apple Log Profile" white paper).
const AL = { R0: -0.05641088, Rt: 0.01, c: 47.28711236, b: 0.00964052, g: 0.08550479, beta: 0.69336945 };
const ALPt = AL.c * (AL.Rt - AL.R0) ** 2;
const applelog: TransferCurve = {
  id: "applelog",
  signal: "ire",
  source: "Apple Log Profile white paper",
  encode: (x) => (x >= AL.Rt ? AL.g * Math.log2(x + AL.b) + AL.beta : x >= AL.R0 ? AL.c * (x - AL.R0) ** 2 : 0),
  decode: (v) => (v >= ALPt ? 2 ** ((v - AL.beta) / AL.g) - AL.b : v >= 0 ? Math.sqrt(v / AL.c) + AL.R0 : AL.R0),
};

// DJI D-Log (DJI "White Paper on D-Log and D-Gamut").
const dlog: TransferCurve = {
  id: "dlog",
  signal: "cv",
  source: "DJI D-Log / D-Gamut white paper",
  encode: (x) => (x <= 0.0078 ? 6.025 * x + 0.0929 : log10(x * 0.9892 + 0.0108) * 0.256663 + 0.584555),
  decode: (v) => (v <= 0.14 ? (v - 0.0929) / 6.025 : (pow10(3.89616 * v - 2.27752) - 0.0108) / 0.9892),
};

// DJI D-Log 2 (DJI's own ACES input transform for D-Log 2 / D-Gamut 2, 2026-05). Written on the RGB Resolve hands over,
// so legal range normalised; DJI's D-Log 2 to Rec.709 LUT puts 18% grey at the same place.
const DL2 = { h: 475, a: 16.285770761945304, k1: 0.059439938321493, b1: 0.304985337243402, k2: 2.96093524549225, b2: 0.148314799066323, low: 0.028961695254132, grey: 0.18 };
const DL2s = DL2.h / (2 ** DL2.a - 1);
const dlog2: TransferCurve = {
  id: "dlog2",
  signal: "ire",
  midGray: DL2.b1,
  source: "DJI ACES input transform for D-Log 2 / D-Gamut 2",
  encode: (x) => (x >= DL2.grey ? Math.log2(x / DL2s + 1) / DL2.a : x >= DL2.low ? DL2.k1 * Math.log2(x / DL2.grey) + DL2.b1 : DL2.k2 * (x - DL2.low) + DL2.b2),
  decode: (v) => (v >= DL2.b1 ? DL2s * (2 ** (DL2.a * v) - 1) : v >= DL2.b2 ? 2 ** ((v - DL2.b1) / DL2.k1) * DL2.grey : (v - DL2.b2) / DL2.k2 + DL2.low),
};

// RED Log3G10, version 2 with the 0.01 offset (RED "White Paper on REDWideGamutRGB and Log3G10").
const R3 = { a: 0.224282, b: 155.975327, c: 0.01, g: 15.1927 };
const log3g10: TransferCurve = {
  id: "log3g10",
  signal: "cv",
  midGray: 1 / 3,
  source: "RED Log3G10 white paper",
  encode: (lin) => {
    const x = lin + R3.c;
    return x < 0 ? x * R3.g : R3.a * log10(x * R3.b + 1);
  },
  decode: (v) => (v < 0 ? v / R3.g : (pow10(v / R3.a) - 1) / R3.b) - R3.c,
};

// Blackmagic Film Generation 5 (Blackmagic "Blackmagic Generation 5 Color Science" white paper).
const BM = { A: 0.08692876065491224, B: 0.005494072432257808, C: 0.5300133392291939, D: 8.283605932402494, E: 0.09246575342465753, cut: 0.005 };
const BMlogCut = BM.D * BM.cut + BM.E;
const bmdfilm5: TransferCurve = {
  id: "bmdfilm5",
  signal: "cv",
  source: "Blackmagic Generation 5 color science white paper",
  encode: (x) => (x < BM.cut ? BM.D * x + BM.E : BM.A * Math.log(x + BM.B) + BM.C),
  decode: (v) => (v < BMlogCut ? (v - BM.E) / BM.D : Math.exp((v - BM.C) / BM.A) - BM.B),
};

// ITU-R BT.2100 HLG. Scene light is rescaled so HLG reference white (75% signal) lands at 1.0.
const H = { a: 0.17883277, b: 0.28466892, c: 0.55991073 };
const hlgOetfInv = (e: number) => (e <= 0.5 ? (e * e) / 3 : (Math.exp((e - H.c) / H.a) + H.b) / 12);
const hlgOetf = (x: number) => (x <= 1 / 12 ? Math.sqrt(3 * Math.max(0, x)) : H.a * Math.log(12 * x - H.b) + H.c);
const HLG_WHITE = hlgOetfInv(0.75);
const hlg: TransferCurve = {
  id: "hlg",
  signal: "ire",
  source: "ITU-R BT.2100 (HLG)",
  encode: (x) => hlgOetf(x * HLG_WHITE),
  decode: (v) => hlgOetfInv(v) / HLG_WHITE,
};

// SMPTE ST 2084 (PQ). 203 nits (BT.2408 graphics white) maps to 1.0.
const P = { m1: 2610 / 16384, m2: (2523 / 4096) * 128, c1: 3424 / 4096, c2: (2413 / 4096) * 32, c3: (2392 / 4096) * 32 };
const pq: TransferCurve = {
  id: "pq",
  signal: "ire",
  source: "SMPTE ST 2084 / ITU-R BT.2408",
  encode: (x) => {
    const y = Math.max(0, (x * 203) / 10000) ** P.m1;
    return ((P.c1 + P.c2 * y) / (1 + P.c3 * y)) ** P.m2;
  },
  decode: (v) => {
    const e = Math.max(0, v) ** (1 / P.m2);
    return ((Math.max(e - P.c1, 0) / (P.c2 - P.c3 * e)) ** (1 / P.m1) * 10000) / 203;
  },
};

export const CURVES: Record<CurveId, TransferCurve> = { slog3, vlog, logc3, logc4, clog3, flog, flog2, nlog, applelog, dlog, dlog2, log3g10, bmdfilm5, hlg, pq };

/** Breakpoints on the linear side, for continuity tests. */
export const CURVE_BREAKS: Partial<Record<CurveId, number[]>> = {
  slog3: [0.01125],
  vlog: [0.01],
  logc3: [LC3.cut],
  logc4: [L4t],
  clog3: [-0.014 * 0.9, 0.014 * 0.9],
  flog: [0.00089],
  flog2: [0.000889],
  nlog: [0.328],
  applelog: [AL.Rt],
  dlog: [0.0078],
  dlog2: [DL2.low, DL2.grey],
  bmdfilm5: [BM.cut],
  hlg: [1 / 12 / HLG_WHITE],
};
