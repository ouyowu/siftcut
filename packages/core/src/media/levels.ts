import type { Interval } from "./analyze.ts";

/**
 * Audio level analysis on the 16 kHz mono WAV that `scan` already extracts.
 * Replaces a fixed silencedetect threshold: the silence threshold follows each
 * clip's own noise floor, so quietly recorded clips still get their pauses found
 * and noisy ones are not read as all speech.
 */

export const LEVEL_WINDOW_SEC = 0.02;
/** The noise floor is this percentile of window levels; natural speech has well over 10% pauses. */
const NOISE_FLOOR_PERCENTILE = 0.1;
/** The "loud" level of a clip (speech, music) for the audio quality score. */
const LOUD_PERCENTILE = 0.95;
/** Signal-to-floor distance that counts as perfectly clean audio (quality 1). */
const CLEAN_SNR_DB = 40;

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const round1 = (x: number) => Math.round(x * 10) / 10;

/** RMS level per window in dBFS (digital silence ≈ -120). */
export function windowLevelsDb(samples: Float32Array, sampleRate: number, windowSec = LEVEL_WINDOW_SEC): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate * windowSec));
  const n = Math.floor(samples.length / hop);
  const db = new Float32Array(n);
  for (let w = 0; w < n; w++) {
    let sum = 0;
    for (let i = w * hop; i < (w + 1) * hop; i++) sum += samples[i]! * samples[i]!;
    db[w] = 10 * Math.log10(sum / hop + 1e-12);
  }
  return db;
}

function percentile(db: Float32Array, p: number): number {
  if (db.length === 0) return -120;
  const sorted = Float32Array.from(db).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

export interface SilenceThresholdSettings {
  /** A fixed dBFS threshold, or "auto" = noise floor + margin, clamped to [min, max]. */
  silenceThresholdDb: number | "auto";
  silenceMarginDb: number;
  silenceThresholdMinDb: number;
  silenceThresholdMaxDb: number;
  minSilenceSec: number;
}

export interface AudioLevels {
  /** 10th percentile of 20 ms RMS levels. */
  noiseFloorDb: number;
  /** 95th percentile of 20 ms RMS levels. */
  loudDb: number;
  /** The threshold actually used for this clip. */
  silenceThresholdDb: number;
  silences: Interval[];
  /** 0–1: distance between loud parts and the noise floor (40 dB or more = 1). */
  quality: number;
}

export function analyzeLevels(samples: Float32Array, sampleRate: number, durationSec: number, s: SilenceThresholdSettings): AudioLevels {
  const db = windowLevelsDb(samples, sampleRate);
  const noiseFloorDb = percentile(db, NOISE_FLOOR_PERCENTILE);
  const loudDb = percentile(db, LOUD_PERCENTILE);
  const threshold =
    s.silenceThresholdDb === "auto"
      ? Math.min(s.silenceThresholdMaxDb, Math.max(s.silenceThresholdMinDb, noiseFloorDb + s.silenceMarginDb))
      : s.silenceThresholdDb;
  return {
    noiseFloorDb: round1(noiseFloorDb),
    loudDb: round1(loudDb),
    silenceThresholdDb: round1(threshold),
    silences: findSilences(db, LEVEL_WINDOW_SEC, threshold, s.minSilenceSec, durationSec),
    quality: round3(Math.min(1, Math.max(0, (loudDb - noiseFloorDb) / CLEAN_SNR_DB))),
  };
}

/** Runs of windows below `thresholdDb` lasting at least `minSec`. A run reaching the last window ends at `durationSec`. */
export function findSilences(db: Float32Array, windowSec: number, thresholdDb: number, minSec: number, durationSec: number): Interval[] {
  const out: Interval[] = [];
  let start = -1;
  for (let w = 0; w <= db.length; w++) {
    const quiet = w < db.length && db[w]! < thresholdDb;
    if (quiet && start < 0) start = w;
    if (!quiet && start >= 0) {
      const end = w === db.length && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : w * windowSec;
      if (end - start * windowSec >= minSec) out.push({ start: round3(start * windowSec), end: round3(end) });
      start = -1;
    }
  }
  return out;
}
