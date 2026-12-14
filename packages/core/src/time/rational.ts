/**
 * Exact rational time. Never do final timeline math in floating-point seconds:
 * 29.97fps is 30000/1001, and float drift is how timelines go out of sync.
 */
export interface Rational {
  readonly num: bigint;
  readonly den: bigint; // always > 0
}

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export function rat(num: bigint | number, den: bigint | number = 1n): Rational {
  let n = BigInt(num);
  let d = BigInt(den);
  if (d === 0n) throw new RangeError("Rational denominator cannot be zero");
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d) || 1n;
  return { num: n / g, den: d / g };
}

/** Parse "30000/1001", "30", "0/0" (returns null for 0/0 or garbage). */
export function parseRational(s: string): Rational | null {
  const m = /^\s*(-?\d+)\s*(?:\/\s*(\d+))?\s*$/.exec(s);
  if (!m) return null;
  const den = m[2] === undefined ? 1n : BigInt(m[2]);
  if (den === 0n) return null;
  return rat(BigInt(m[1]!), den);
}

export const add = (a: Rational, b: Rational) => rat(a.num * b.den + b.num * a.den, a.den * b.den);
export const sub = (a: Rational, b: Rational) => rat(a.num * b.den - b.num * a.den, a.den * b.den);
export const mul = (a: Rational, b: Rational) => rat(a.num * b.num, a.den * b.den);
export const div = (a: Rational, b: Rational) => {
  if (b.num === 0n) throw new RangeError("Division by zero");
  return rat(a.num * b.den, a.den * b.num);
};
export const cmp = (a: Rational, b: Rational): -1 | 0 | 1 => {
  const l = a.num * b.den;
  const r = b.num * a.den;
  return l < r ? -1 : l > r ? 1 : 0;
};
export const eq = (a: Rational, b: Rational) => cmp(a, b) === 0;
export const toNumber = (r: Rational) => Number(r.num) / Number(r.den);
export const toString = (r: Rational) => (r.den === 1n ? `${r.num}` : `${r.num}/${r.den}`);

/** Frame duration for a frame rate, e.g. 30000/1001 fps -> 1001/30000 s. */
export const frameDuration = (fps: Rational) => div(rat(1), fps);

/**
 * Snap seconds (rational) to a whole frame count at `fps`, rounding to nearest
 * (ties away from zero). Returns the frame count.
 */
export function secondsToFrames(seconds: Rational, fps: Rational): bigint {
  const x = mul(seconds, fps); // frames, possibly fractional
  const twice = 2n * x.num;
  const q = (twice + (twice >= 0n ? x.den : -x.den)) / (2n * x.den);
  return q;
}

export const framesToSeconds = (frames: bigint, fps: Rational) => mul(rat(frames), frameDuration(fps));

/** Convert float seconds (e.g. from ffprobe/whisper) to a rational at microsecond precision. */
export const fromSecondsFloat = (s: number) => rat(BigInt(Math.round(s * 1_000_000)), 1_000_000n);

/** FCPXML-style time string: "1001/30000s", "5s". */
export const toFcpxmlTime = (r: Rational) => (r.den === 1n ? `${r.num}s` : `${r.num}/${r.den}s`);
