/**
 * Cut-point alignment. Whisper word timestamps are typically 100–300 ms off,
 * so we never cut on them directly: we look at the audio energy around each
 * sentence boundary, find where speech really starts/ends, then add padding
 * without crossing into the neighbouring sentence.
 */

export const FRAME_SEC = 0.01;

export interface EnergyEnvelope {
  frameSec: number;
  db: Float32Array; // RMS level per frame, dBFS
  voiced: Uint8Array; // 1 where speech-level energy
  thresholdDb: number;
}

/**
 * Speech threshold: 15 dB above the noise floor and at least -45 dBFS, which suits normal recordings.
 * Quiet ones get a lower minimum (25 dB below their loud level), and when the floor is close to the speech
 * the threshold stays halfway between them; otherwise it would end up above the speech itself.
 */
export function energyEnvelope(samples: Float32Array, sampleRate: number, opts: { minThresholdDb?: number; aboveFloorDb?: number } = {}): EnergyEnvelope {
  const hop = Math.round(sampleRate * FRAME_SEC);
  const n = Math.floor(samples.length / hop);
  const db = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += samples[i]! * samples[i]!;
    db[f] = 10 * Math.log10(sum / hop + 1e-12);
  }
  const sorted = Array.from(db).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)] ?? -90;
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? floor;
  const thresholdDb = Math.max(Math.min(opts.minThresholdDb ?? -45, loud - 25), floor + Math.min(opts.aboveFloorDb ?? 15, (loud - floor) / 2));
  const voiced = new Uint8Array(n);
  for (let f = 0; f < n; f++) voiced[f] = db[f]! >= thresholdDb ? 1 : 0;
  // Close tiny gaps (< 60 ms) inside words, e.g. stop consonants.
  fillGaps(voiced, 6);
  return { frameSec: FRAME_SEC, db, voiced, thresholdDb };
}

function fillGaps(v: Uint8Array, maxGap: number) {
  let last = -1;
  for (let i = 0; i < v.length; i++) {
    if (!v[i]) continue;
    if (last >= 0 && i - last > 1 && i - last - 1 <= maxGap) v.fill(1, last + 1, i);
    last = i;
  }
}

const toFrame = (env: EnergyEnvelope, t: number) => Math.max(0, Math.min(env.voiced.length - 1, Math.round(t / env.frameSec)));
const toSec = (env: EnergyEnvelope, f: number) => Math.round(f * env.frameSec * 1000) / 1000;

/** Find the true speech onset near a rough start time. */
export function snapStart(env: EnergyEnvelope, t: number, back = 0.4, fwd = 0.35): number {
  let f = toFrame(env, t);
  const minF = toFrame(env, t - back);
  const maxF = toFrame(env, t + fwd);
  if (env.voiced[f]) {
    while (f > minF && env.voiced[f - 1]) f--;
    return toSec(env, f);
  }
  // Rough start lands in silence: speech is either just ahead or just behind.
  for (let d = 1; f + d <= maxF || f - d >= minF; d++) {
    if (f + d <= maxF && env.voiced[f + d]) return toSec(env, f + d);
    if (f - d >= minF && env.voiced[f - d]) {
      let g = f - d;
      while (g > minF && env.voiced[g - 1]) g--;
      return toSec(env, g);
    }
  }
  return t;
}

/** Find the true end of speech near a rough end time. */
export function snapEnd(env: EnergyEnvelope, t: number, fwd = 0.4, back = 0.35): number {
  let f = toFrame(env, t);
  const minF = toFrame(env, t - back);
  const maxF = toFrame(env, t + fwd);
  if (env.voiced[f]) {
    while (f < maxF && env.voiced[f + 1]) f++;
    return toSec(env, f + 1);
  }
  for (let d = 1; f - d >= minF || f + d <= maxF; d++) {
    if (f - d >= minF && env.voiced[f - d]) return toSec(env, f - d + 1);
    if (f + d <= maxF && env.voiced[f + d]) {
      let g = f + d;
      while (g < maxF && env.voiced[g + 1]) g++;
      return toSec(env, g + 1);
    }
  }
  return t;
}

/**
 * Two neighbours overlap when one of them was snapped to the other's speech across the silence between them. The
 * edge that lies at that silence is right, so the other one moves back to its far side.
 */
function separate(env: EnergyEnvelope, prev: { a: number; b: number }, next: { a: number; b: number }) {
  if (next.a >= prev.b) return;
  const [start, end] = [toFrame(env, next.a), toFrame(env, prev.b)];
  if (env.voiced[start] && start > 0 && !env.voiced[start - 1]) {
    const last = env.voiced.lastIndexOf(1, start - 1);
    if (toSec(env, last + 1) > prev.a) prev.b = toSec(env, last + 1);
  } else if (!env.voiced[end] && env.voiced[end - 1]) {
    const first = env.voiced.indexOf(1, end);
    if (first >= 0 && toSec(env, first) < next.b) next.a = toSec(env, first);
  }
}

export interface AlignedSpan {
  speechStart: number;
  speechEnd: number;
  cutIn: number;
  cutOut: number;
}

/**
 * Snap each span to speech, then pad by `padSec` without crossing the midpoint
 * of the gap to the neighbouring span or the clip bounds.
 */
export function alignSpans(env: EnergyEnvelope, spans: Array<{ start: number; end: number }>, opts: { padSec?: number; durationSec: number }): AlignedSpan[] {
  const pad = opts.padSec ?? 0.12;
  const snapped = spans.map((s) => {
    const a = snapStart(env, s.start);
    const b = snapEnd(env, s.end);
    return b > a ? { a, b } : { a: s.start, b: s.end };
  });
  for (let i = 1; i < snapped.length; i++) separate(env, snapped[i - 1]!, snapped[i]!);
  return snapped.map((s, i) => {
    const prev = snapped[i - 1];
    const next = snapped[i + 1];
    const lo = prev ? (prev.b + s.a) / 2 : 0;
    const hi = next ? (s.b + next.a) / 2 : opts.durationSec;
    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    return { speechStart: s.a, speechEnd: s.b, cutIn: r3(Math.max(lo, s.a - pad)), cutOut: r3(Math.min(hi, s.b + pad)) };
  });
}

export interface Pause {
  start: number; // first unvoiced instant
  end: number; // speech resumes
}

/** First and last voiced instants of the clip, or null if nothing is voiced. */
export function speechBounds(env: EnergyEnvelope): Pause | null {
  const first = env.voiced.indexOf(1);
  if (first < 0) return null;
  return { start: toSec(env, first), end: toSec(env, env.voiced.lastIndexOf(1) + 1) };
}

/** Unvoiced runs of at least `minSec` between speech (leading/trailing silence excluded). */
export function findPauses(env: EnergyEnvelope, minSec = 0.45): Pause[] {
  const need = Math.round(minSec / env.frameSec);
  const out: Pause[] = [];
  let runStart = -1;
  let seenVoice = false;
  for (let f = 0; f < env.voiced.length; f++) {
    if (!env.voiced[f]) {
      if (seenVoice && runStart < 0) runStart = f;
      continue;
    }
    if (runStart >= 0 && f - runStart >= need) out.push({ start: toSec(env, runStart), end: toSec(env, f) });
    runStart = -1;
    seenVoice = true;
  }
  return out;
}

/**
 * Decide which word boundary each audio pause belongs to. Real whisper output
 * stretches words over pauses (errors of 1s+ are common with small models) and
 * often ends lines with a comma, so a pause goes to exactly one boundary within
 * `reachSec` of it: a punctuated word wins, otherwise the nearest boundary.
 * Where a restart was found (repeats.ts), its own pause always wins.
 * Returns boundary index i (between words[i] and words[i+1]) -> pause.
 */
export function assignPauses(words: Array<{ text: string; start: number; end: number; restart?: boolean }>, pauses: Pause[], reachSec = 0.5): Map<number, Pause> {
  const out = new Map<number, Pause>();
  // In time order, each pause after the gap the one before it took: whisper's times can be so far off (whole seconds
  // on Chinese) that a later pause would otherwise land on an earlier gap and a sentence would end before it starts.
  let last = -1;
  for (const p of [...pauses].sort((a, b) => a.start - b.start)) {
    let best = -1;
    let bestKey = Infinity;
    for (let i = last + 1; i < words.length - 1; i++) {
      const b = (words[i]!.end + words[i + 1]!.start) / 2;
      const dist = b < p.start ? p.start - b : b > p.end ? b - p.end : 0;
      if (dist > reachSec || out.has(i)) continue;
      const restart = words[i + 1]!.restart;
      if (restart && dist > 0) continue;
      const key = restart ? -1 : (/[.?!,;:—–\-。？！，；：、]["')\]”’）」』]*$/.test(words[i]!.text) ? 0 : 10) + dist;
      if (key < bestKey) [best, bestKey] = [i, key];
    }
    if (best >= 0) {
      out.set(best, p);
      last = best;
    }
  }
  return out;
}
