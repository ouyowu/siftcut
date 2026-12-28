/**
 * Camera RGB gamuts by their CIE xy primaries (all D65 white), and 3×3 matrices into Rec.709.
 * Matrices are derived from the primaries, not copied, so a typo in a primary shows up in tests
 * (white must map to white, Rec.709 to itself).
 */

export type GamutId =
  | "rec709"
  | "rec2020"
  | "sgamut3"
  | "sgamut3cine"
  | "vgamut"
  | "awg3"
  | "awg4"
  | "cinemagamut"
  | "dgamut"
  | "dgamut2"
  | "rwg"
  | "bmdwg5";

type XY = readonly [number, number];
export interface Gamut {
  id: GamutId;
  r: XY;
  g: XY;
  b: XY;
  white: XY;
  source: string;
}

const D65: XY = [0.3127, 0.329];
const g = (id: GamutId, r: XY, gr: XY, b: XY, source: string): Gamut => ({ id, r, g: gr, b, white: D65, source });

export const GAMUTS: Record<GamutId, Gamut> = {
  rec709: g("rec709", [0.64, 0.33], [0.3, 0.6], [0.15, 0.06], "ITU-R BT.709"),
  rec2020: g("rec2020", [0.708, 0.292], [0.17, 0.797], [0.131, 0.046], "ITU-R BT.2020 (also F-Gamut, N-Log, Apple Log, HLG, PQ)"),
  sgamut3: g("sgamut3", [0.73, 0.28], [0.14, 0.855], [0.1, -0.05], "Sony S-Gamut3"),
  sgamut3cine: g("sgamut3cine", [0.766, 0.275], [0.225, 0.8], [0.089, -0.087], "Sony S-Gamut3.Cine"),
  vgamut: g("vgamut", [0.73, 0.28], [0.165, 0.84], [0.1, -0.03], "Panasonic V-Gamut"),
  awg3: g("awg3", [0.684, 0.313], [0.221, 0.848], [0.0861, -0.102], "ARRI Wide Gamut 3"),
  awg4: g("awg4", [0.7347, 0.2653], [0.1424, 0.8576], [0.0991, -0.0308], "ARRI Wide Gamut 4"),
  cinemagamut: g("cinemagamut", [0.74, 0.27], [0.17, 1.14], [0.08, -0.1], "Canon Cinema Gamut"),
  dgamut: g("dgamut", [0.71, 0.31], [0.21, 0.88], [0.09, -0.08], "DJI D-Gamut"),
  dgamut2: g("dgamut2", [0.7347, 0.2653], [0.16, 0.84], [0.09, -0.08], "DJI D-Gamut 2"),
  rwg: g("rwg", [0.780308, 0.304253], [0.121595, 1.493994], [0.095612, -0.084589], "REDWideGamutRGB"),
  bmdwg5: g("bmdwg5", [0.7177215, 0.3171181], [0.228041, 0.861569], [0.1005841, -0.0820452], "Blackmagic Wide Gamut Gen5"),
};

export type Mat3 = [number, number, number, number, number, number, number, number, number];

const xyz = ([x, y]: XY): [number, number, number] => [x / y, 1, (1 - x - y) / y];

export function mul(a: Mat3, b: Mat3): Mat3 {
  const o = new Array<number>(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j]! += a[i * 3 + k]! * b[k * 3 + j]!;
  return o;
}

export function inv(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g2, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g2);
  const C = d * h - e * g2;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error("singular matrix");
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g2, -(a * f - c * d), C, -(a * h - b * g2), a * e - b * d].map((v) => v / det) as Mat3;
}

export const apply = (m: Mat3, [r, gg, b]: readonly [number, number, number]): [number, number, number] => [
  m[0] * r + m[1] * gg + m[2] * b,
  m[3] * r + m[4] * gg + m[5] * b,
  m[6] * r + m[7] * gg + m[8] * b,
];

/** RGB → XYZ for a gamut (standard derivation from primaries and white point). */
export function rgbToXyz(gm: Gamut): Mat3 {
  const [R, G, B] = [xyz(gm.r), xyz(gm.g), xyz(gm.b)];
  const P: Mat3 = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]];
  const W = xyz(gm.white);
  const S = apply(inv(P), W);
  return [P[0] * S[0], P[1] * S[1], P[2] * S[2], P[3] * S[0], P[4] * S[1], P[5] * S[2], P[6] * S[0], P[7] * S[1], P[8] * S[2]];
}

/** Linear camera RGB → linear Rec.709 RGB. All gamuts here share D65, so no chromatic adaptation is needed. */
export const toRec709 = (id: GamutId): Mat3 => mul(inv(rgbToXyz(GAMUTS.rec709)), rgbToXyz(GAMUTS[id]));
