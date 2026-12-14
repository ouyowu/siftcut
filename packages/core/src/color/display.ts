/**
 * Scene-linear Rec.709 → display Rec.709 (BT.1886, gamma 2.4), with a filmic shoulder so highlights
 * roll off instead of clipping. The curve is the widely used ACES RRT+ODT fit (Narkowicz 2015);
 * exposure is calibrated so 18% grey lands at `midGrayOut` on the display signal.
 */

const aces = (x: number) => Math.min(1, Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)));
const toSignal = (l: number) => l ** (1 / 2.4);

export interface DisplayOptions {
  /** Display signal value for 18% grey (0.42 ≈ 42% IRE, a common target for Rec.709 delivery). */
  midGrayOut?: number;
  /** Extra exposure in stops on top of the calibration. */
  exposureStops?: number;
}

function bisect(f: (x: number) => number, target: number, lo: number, hi: number): number {
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface DisplayTransform {
  forward(sceneLinear: number): number;
  /** Inverse, for building test footage (display → scene linear). */
  inverse(signal: number): number;
  gain: number;
}

export function makeDisplayTransform(o: DisplayOptions = {}): DisplayTransform {
  const mid = o.midGrayOut ?? 0.42;
  const base = bisect((k) => toSignal(aces(0.18 * k)), mid, 1e-3, 100);
  const gain = base * 2 ** (o.exposureStops ?? 0);
  const forward = (x: number) => toSignal(aces(Math.max(0, x) * gain));
  // aces() reaches 1 at a finite input, so the inverse is bounded.
  const inverse = (v: number) => (v <= 0 ? 0 : bisect((x) => forward(x), Math.min(1, v), 0, 1e4));
  return { forward, inverse, gain };
}
