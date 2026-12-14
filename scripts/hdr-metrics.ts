/** Picture measurements shared by hdr-compare.ts and hdr-compare-film.ts. RGB values are 0–1. */
import { CURVES, hdrToNits, toRec709 } from "../packages/core/src/color/index.ts";
import { apply, inv } from "../packages/core/src/color/gamuts.ts";

export type RGB = [number, number, number];

const grey = (signal: number) => hdrToNits("hlg", [signal, signal, signal])[1];
/** Pixels at or above this display luminance (grey at 70% HLG) count as highlights. */
export const HIGHLIGHT_NITS = grey(0.7);
/** Below this ICtCp chroma the hue angle is mostly noise. */
export const MIN_CHROMA = 0.03;

/** Display luminance of an HLG signal, cd/m² (1 000 cd/m² display). */
export function hlgLuminance(signal: RGB): number {
  const n = hdrToNits("hlg", signal);
  return 0.2627 * n[0] + 0.678 * n[1] + 0.0593 * n[2];
}

export const luma709 = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** BT.2020 light in cd/m² → ICtCp (BT.2100, PQ), with Ct halved as in BT.2124's ΔE ITP. */
export function itp([r, g, b]: RGB): RGB {
  const pq = (nits: number) => CURVES.pq.encode(Math.max(0, nits) / 4096 / 203);
  const l = pq(1688 * r + 2146 * g + 262 * b);
  const m = pq(683 * r + 2951 * g + 462 * b);
  const s = pq(99 * r + 309 * g + 3688 * b);
  return [(l + m) / 2, (6610 * l - 13613 * m + 7003 * s) / 8192, (17933 * l - 17390 * m - 543 * s) / 4096];
}

const FROM_709 = inv(toRec709("rec2020"));
/** Rec.709 signal → ICtCp as shown on a 100 cd/m², gamma 2.4 display. */
export const sdrItp = (c: RGB) => itp(apply(FROM_709, [c[0] ** 2.4 * 100, c[1] ** 2.4 * 100, c[2] ** 2.4 * 100]));

export function hueDiff(a: RGB, b: RGB): number {
  const d = Math.abs(Math.atan2(a[2], a[1]) - Math.atan2(b[2], b[1]));
  return (Math.min(d, 2 * Math.PI - d) * 180) / Math.PI;
}

export interface FilmDifference {
  /** Luma minus the film's, 0–255: whole frame (medians), midtones (35–65% HLG), highlights. NaN without such pixels. */
  median: number;
  mid: number;
  high: number;
  /** Mean hue difference on coloured pixels, degrees. */
  hue: number;
  /** Mean ΔE ITP (BT.2124). */
  dE: number;
}

/** How far `img` is from the film frame. `nits` is the HDR source's luminance per pixel; `skip` leaves pixels out. */
export function compareToFilm(img: RGB[], film: RGB[], nits: number[], skip: (i: number) => boolean = () => false): FilmDifference {
  const sum = { mid: 0, midN: 0, high: 0, highN: 0, hue: 0, hueN: 0, dE: 0, n: 0 };
  const lumas: number[] = [];
  const filmLumas: number[] = [];
  img.forEach((c, i) => {
    if (skip(i)) return;
    const f = film[i]!;
    const d = (luma709(c) - luma709(f)) * 255;
    lumas.push(luma709(c) * 255);
    filmLumas.push(luma709(f) * 255);
    if (nits[i]! >= grey(0.35) && nits[i]! < grey(0.65)) {
      sum.mid += d;
      sum.midN++;
    }
    if (nits[i]! >= HIGHLIGHT_NITS) {
      sum.high += d;
      sum.highN++;
    }
    const [a, b] = [sdrItp(c), sdrItp(f)];
    sum.dE += 720 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    sum.n++;
    if (Math.hypot(b[1], b[2]) >= MIN_CHROMA) {
      sum.hue += hueDiff(a, b);
      sum.hueN++;
    }
  });
  const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]!;
  return { median: median(lumas) - median(filmLumas), mid: sum.mid / sum.midN, high: sum.high / sum.highN, hue: sum.hue / sum.hueN, dE: sum.dE / sum.n };
}
