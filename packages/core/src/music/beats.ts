import { disableOnnxTelemetry } from "../util/onnx.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";
import { run } from "../util/exec.ts";

/**
 * Beats in two steps. Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024; JKU Linz, MIT licence), its small0
 * checkpoint as ONNX (10 MB), says for every 20 ms how likely a beat is. Then the dynamic-programming tracker of
 * librosa 1.0 (`beat.beat_track`, Ellis 2007; ISC licence), ported below, picks the beats that agree with both those
 * likelihoods and one tempo, so a cut never lands between beats where the network hesitates.
 *
 * Replaces essentia.js's RhythmExtractor2013 (AGPL). On the 200 annotated GTZAN-Rhythm clips (Beat This! was not
 * trained on GTZAN) the beat count was within 10 % of the annotation for 165 clips, against 148 for Essentia and 136
 * for librosa on its own onset strength; at neither twice nor half the tempo for 7, against 10 and 21
 * (docs/research/beat-tracking.md).
 */
export const BEAT_RATE = 22050;
/** Frames per second of the network's input and output. */
export const BEAT_FPS = 50;
const N_FFT = 1024;
const HOP = BEAT_RATE / BEAT_FPS;
const N_MELS = 128;
/** The network's window, 30 s, and the frames at each edge of a window it is not trusted on. */
const CHUNK = 1500;
const BORDER = 6;

export const BEAT_MODEL = {
  file: "beat_this_small0.onnx",
  url: "https://huggingface.co/jenila-ai/beat-this-small0-onnx/resolve/a1e1e4a99a55e167f4a7dc2df254ae404c2729ec/beat_this_small0.onnx",
  sha256: "1dbbac9e2410debf083d4002f2c2b12b61a42b3cde9b0f6fb27cc9e1b61e7517",
};

/** The beat model's path in the models folder; downloaded (and checked) on first use. */
export async function ensureBeatModel(o: { modelsDir?: string; download?: boolean; log?: (s: string) => void } = {}): Promise<string> {
  if (!o.modelsDir && !process.env.SIFTCUT_MODELS_DIR) checkSiftcutHome();
  const dir = o.modelsDir ?? defaultModelsDir();
  const file = join(dir, BEAT_MODEL.file);
  if (existsSync(file)) return file;
  if (o.download === false) throw new Error(`Beat model not found in ${dir}`);
  await mkdir(dir, { recursive: true });
  // Its own name: two runs downloading at once (two terminals, parallel tests) must not share one partial file.
  const tmp = `${file}.${process.pid}.part`;
  o.log?.(`Downloading the beat model (10 MB) to ${dir} ...`);
  try {
    await run("curl", ["-fL", "--retry", "3", "--silent", "--show-error", "-o", tmp, BEAT_MODEL.url]);
    const sum = createHash("sha256").update(await readFile(tmp)).digest("hex");
    if (sum !== BEAT_MODEL.sha256) throw new Error(`checksum ${sum}, expected ${BEAT_MODEL.sha256}`);
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new Error(`Could not download the beat model: ${(e as Error).message}`);
  }
  return file;
}

const twiddles = new Map<number, [Float64Array, Float64Array]>();

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (!twiddles.has(n)) twiddles.set(n, [Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / n)), Float64Array.from({ length: n / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / n))]);
  const [cos, sin] = twiddles.get(n)!;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const [r, m] = [re[i]!, im[i]!];
      re[i] = re[j]!;
      im[i] = im[j]!;
      re[j] = r;
      im[j] = m;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = cos[k * step]!;
        const s = sin[k * step]!;
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * c - im[b]! * s;
        const ti = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

const hzToMel = (f: number) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
const melToHz = (m: number) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));

/** Triangular filters on the Slaney mel scale, peak 1 (no area normalisation), 30 Hz to 11 kHz: torchaudio's MelScale as Beat This! was trained. */
function melFilters(): { from: number; w: Float64Array }[] {
  const bins = N_FFT / 2 + 1;
  const [lo, hi] = [hzToMel(30), hzToMel(11000)];
  const mel = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (N_MELS + 1)));
  return Array.from({ length: N_MELS }, (_, m) => {
    const w = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
      const f = (k * BEAT_RATE) / N_FFT;
      w[k] = Math.max(0, Math.min((f - mel[m]!) / (mel[m + 1]! - mel[m]!), (mel[m + 2]! - f) / (mel[m + 2]! - mel[m + 1]!)));
    }
    const nonzero = [...w.keys()].filter((k) => w[k]! > 0);
    return { from: nonzero[0]!, w: w.slice(nonzero[0], nonzero.at(-1)! + 1) };
  });
}

/** The network's input: log(1 + 1000 · mel magnitude) per 20 ms, from centred, reflect-padded, Hann-windowed frames. */
export function logMel(y: Float32Array): Float32Array[] {
  const frames = 1 + Math.floor(y.length / HOP);
  const window = Float64Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT));
  const filters = melFilters();
  const [re, im] = [new Float64Array(N_FFT), new Float64Array(N_FFT)];
  const mag = new Float64Array(N_FFT / 2 + 1);
  const at = (s: number) => y[s < 0 ? -s : s >= y.length ? 2 * (y.length - 1) - s : s] ?? 0;
  return Array.from({ length: frames }, (_, t) => {
    for (let i = 0; i < N_FFT; i++) {
      re[i] = at(t * HOP + i - N_FFT / 2) * window[i]!;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < mag.length; k++) mag[k] = Math.hypot(re[k]!, im[k]!) / Math.sqrt(N_FFT);
    return Float32Array.from(filters, ({ from, w }) => {
      let sum = 0;
      for (let k = 0; k < w.length; k++) sum += w[k]! * mag[from + k]!;
      return Math.log1p(1000 * sum);
    });
  });
}

/** Per 20 ms, the network's beat probability: 30 s windows, each frame from the first window that has it away from an edge. */
export async function beatActivation(y: Float32Array, modelPath: string): Promise<Float32Array> {
  const spect = logMel(y);
  const n = spect.length;
  // Loaded only here: native code the other commands (except `tag`) never need.
  disableOnnxTelemetry();
  const { InferenceSession, Tensor } = await import("onnxruntime-node");
  const session = await InferenceSession.create(modelPath);
  const out = new Float32Array(n);
  const filled = new Uint8Array(n);
  const starts: number[] = [];
  for (let s = -BORDER; s < n - BORDER; s += CHUNK - 2 * BORDER) starts.push(s);
  if (n > CHUNK - 2 * BORDER) starts[starts.length - 1] = n - (CHUNK - BORDER);
  for (const start of starts) {
    const x = new Float32Array(CHUNK * N_MELS);
    for (let i = 0; i < CHUNK; i++) if (start + i >= 0 && start + i < n) x.set(spect[start + i]!, i * N_MELS);
    const result = await session.run({ [session.inputNames[0]!]: new Tensor("float32", x, [1, CHUNK, N_MELS]) });
    const logits = result[session.outputNames[0]!]!.data as Float32Array;
    for (let i = BORDER; i < CHUNK - BORDER; i++) {
      const t = start + i;
      if (t < 0 || t >= n || filled[t]) continue;
      out[t] = 1 / (1 + Math.exp(-logits[i]!));
      filled[t] = 1;
    }
  }
  await session.release();
  return out;
}

export interface Beats {
  /** The tempo that set the beat spacing. */
  bpm: number;
  /** Seconds. */
  times: number[];
}

/** librosa.beat.beat_track(onset_envelope=activation, trim=False) at BEAT_FPS. */
export function trackBeats(activation: Float32Array | Float64Array, fps = BEAT_FPS): Beats {
  if (!activation.some((x) => x > 0)) return { bpm: 0, times: [] };
  const period = tempoPeriod(activation, fps);
  return { bpm: (60 * fps) / period, times: track(activation, period).map((f) => f / fps) };
}

/*! tempoPeriod and track are ported from librosa (beat.py, feature/rhythm.py):
 *
 * ISC License
 *
 * Copyright (c) 2013--2026, librosa development team.
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */

/** librosa.feature.tempo: the beat period in frames (an autocorrelation lag over 8 s windows) that scores best, given a log-normal prior around 120 BPM up to 320 BPM. */
export function tempoPeriod(env: Float32Array | Float64Array, fps: number): number {
  const size = Math.floor(8 * fps);
  const n = env.length;
  const half = size >> 1;
  // Centred windows; the ends ramp linearly to zero.
  const padded = new Float64Array(n + 2 * half);
  padded.set(env, half);
  for (let i = 0; i < half; i++) {
    padded[i] = (env[0]! * i) / half;
    padded[n + 2 * half - 1 - i] = (env[n - 1]! * i) / half;
  }
  const hann = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const mean = new Float64Array(size);
  const frame = new Float64Array(size);
  const ac = new Float64Array(size);
  for (let t = 0; t < n; t++) {
    for (let i = 0; i < size; i++) frame[i] = padded[t + i]! * hann[i]!;
    let peak = 0;
    for (let lag = 0; lag < size; lag++) {
      let sum = 0;
      for (let i = lag; i < size; i++) sum += frame[i]! * frame[i - lag]!;
      ac[lag] = sum;
      peak = Math.max(peak, Math.abs(sum));
    }
    if (peak > Number.MIN_VALUE) for (let lag = 0; lag < size; lag++) mean[lag]! += ac[lag]! / peak;
  }
  let [best, bestScore] = [1, -Infinity];
  for (let lag = 1; lag < size; lag++) {
    const bpm = (60 * fps) / lag;
    if (bpm >= 320) continue;
    const score = Math.log1p((1e6 * mean[lag]!) / n) - 0.5 * Math.log2(bpm / 120) ** 2;
    if (score > bestScore) [best, bestScore] = [lag, score];
  }
  return best;
}

/** Python's round(): halves to even. */
const roundHalfEven = (x: number) => {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r;
};

/** librosa's __beat_tracker: the frames, `period` apart give or take, that score best. */
function track(onsets: Float32Array | Float64Array, period: number): number[] {
  const n = onsets.length;
  const values = Array.from(onsets);
  const mean = values.reduce((s, x) => s + x, 0) / n;
  const std = Math.sqrt(values.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
  // Smoothed: a same-mode convolution with a Gaussian a beat wide (librosa leaves out frame 0).
  const window = Array.from({ length: 2 * period + 1 }, (_, k) => Math.exp(-0.5 * (((k - period) * 32) / period) ** 2));
  const K = window.length;
  const local = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let k = Math.max(0, i + (K >> 1) - n + 1); k < Math.min(i + (K >> 1), K); k++) local[i]! += (window[k]! * onsets[i + (K >> 1) - k]!) / (std + Number.EPSILON);
  }
  // The dynamic programme: each frame's best previous beat, half to two periods back.
  const threshold = 0.01 * Math.max(...local);
  const back = new Int32Array(n).fill(-1);
  const cum = new Float64Array(n);
  let first = true;
  for (let i = 0; i < n; i++) {
    let [best, at] = [-Infinity, -1];
    for (let loc = i - roundHalfEven(period / 2); loc > i - 2 * period - 1 && loc >= 0; loc--) {
      const score = cum[loc]! - 100 * (Math.log(i - loc) - Math.log(period)) ** 2;
      if (score > best) [best, at] = [score, loc];
    }
    cum[i] = at >= 0 ? local[i]! + best : local[i]!;
    if (first && local[i]! < threshold) back[i] = -1;
    else {
      back[i] = at;
      first = false;
    }
  }
  // The last beat: the last local maximum of the cumulative score at least half the median one.
  const isMax = (i: number) => cum[i]! > cum[Math.max(0, i - 1)]! && cum[i]! >= cum[Math.min(n - 1, i + 1)]!;
  const maxima = [...cum.keys()].filter(isMax).map((i) => cum[i]!).sort((a, b) => a - b);
  const median = maxima.length % 2 ? maxima[maxima.length >> 1]! : (maxima[maxima.length / 2 - 1]! + maxima[maxima.length / 2]!) / 2;
  let tail = n - 1;
  for (let i = n - 1; i >= 0; i--) {
    if (isMax(i) && cum[i]! >= 0.5 * median) {
      tail = i;
      break;
    }
  }
  const beats: number[] = [];
  for (let i = tail; i >= 0; i = back[i]!) beats.unshift(i);
  // librosa's trim=False still drops beats where the smoothed signal is nothing (silence before or after the song).
  const signal = [...local.keys()].filter((i) => local[i]! > 0);
  return beats.filter((b) => b >= signal[0]! && b <= signal.at(-1)!);
}
