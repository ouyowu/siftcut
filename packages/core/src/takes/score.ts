import { findPauses, type EnergyEnvelope } from "../transcribe/align.ts";
import { isFalseStart, normalizeText } from "../transcribe/retakes.ts";
import type { Take, TakeSettings } from "./schema.ts";

/** Only sounds that are never real words; "like" or "那个" usually are. */
const FILLERS = new Set(["um", "umm", "uh", "uhh", "er", "erm", "uhm", "hmm", "嗯", "呃"]);
/** Chinese doubles single characters in ordinary words (看看, 谢谢), so one repeated character is not a stutter. */
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
/** Speech this close to either end of the clip may be cut off. */
const EDGE_SEC = 0.05;
/** Loudness is compared between blocks this long: single syllables always differ, and noise hides the soft ones. */
const BLOCK_SEC = 0.5;

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export const findFillers = (tokens: string[]) => tokens.filter((t) => FILLERS.has(t));

/** Immediately repeated words or phrases of up to four tokens ("set up the set up the"). */
export function findStutters(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    let n = Math.min(4, Math.floor((tokens.length - i) / 2));
    for (; n > 0; n--) {
      const phrase = tokens.slice(i, i + n);
      if (n === 1 && CJK.test(phrase[0]!)) continue;
      if (phrase.every((t, k) => t === tokens[i + n + k])) {
        out.push(phrase.join(" "));
        break;
      }
    }
    i += Math.max(1, n);
  }
  return out;
}

/** Share of `line` that `take` says, in order (longest common subsequence). */
export function coverage(take: string[], line: string[]): number {
  if (!line.length) return 1;
  const dp = new Array<number>(line.length + 1).fill(0);
  for (const t of take) {
    let diag = 0;
    for (let j = 1; j <= line.length; j++) {
      const up = dp[j]!;
      dp[j] = t === line[j - 1] ? diag + 1 : Math.max(up, dp[j - 1]!);
      diag = up;
    }
  }
  return dp[line.length]! / line.length;
}

export interface ClipAudio {
  samples: Float32Array;
  sampleRate: number;
  env: EnergyEnvelope;
  /** The clip's noise floor in dBFS (`measures.audio` in the manifest). */
  noiseFloorDb: number;
}

export interface TakeInput {
  clipId: string;
  sentenceId: string;
  text: string;
  speechStart: number;
  speechEnd: number;
  cutIn: number;
  cutOut: number;
  clipDurationSec: number;
  /** null when the clip's audio cannot be read. */
  audio: ClipAudio | null;
  /** Clip-level sharpness and exposure (0–1). Takes in the same clip share them. */
  sharpness: number | null;
  exposure: number | null;
  /** A shooting command right after the take, and its words. */
  mark?: { kind: "keep" | "cut"; cue: string } | null;
}

function measureAudio(t: TakeInput, a: ClipAudio, s: TakeSettings) {
  const slice = a.env.db.subarray(Math.round(t.speechStart / a.env.frameSec), Math.round(t.speechEnd / a.env.frameSec));
  const voiced = Array.from(slice).filter((db) => db >= a.env.thresholdDb).sort((x, y) => x - y);
  if (!voiced.length) return null;
  const block = Math.round(BLOCK_SEC / a.env.frameSec);
  const loud: number[] = [];
  for (let i = 0; i + block <= slice.length; i += block) {
    const frames = slice.slice(i, i + block).filter((db) => db >= a.env.thresholdDb).sort();
    if (frames.length >= block / 5) loud.push(frames[Math.floor(frames.length * 0.9)]!);
  }
  const mean = loud.reduce((x, y) => x + y, 0) / Math.max(1, loud.length);
  const spread = loud.length > 1 ? Math.sqrt(loud.reduce((x, y) => x + (y - mean) ** 2, 0) / loud.length) : null;
  const samples = a.samples.subarray(Math.floor(t.speechStart * a.sampleRate), Math.ceil(t.speechEnd * a.sampleRate));
  const clipped = samples.reduce((n, x) => n + (Math.abs(x) >= s.clipLevel ? 1 : 0), 0) / Math.max(1, samples.length);
  return { snrDb: voiced[voiced.length >> 1]! - a.noiseFloorDb, spreadDb: spread, clipped };
}

function average(xs: Array<number | null>): number | null {
  const known = xs.filter((x): x is number => x !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
}

/** Scores one take against the line it is a take of. */
export function scoreTake(t: TakeInput, line: string, s: TakeSettings): Omit<Take, "rank" | "reason" | "mark"> {
  const tokens = normalizeText(t.text);
  const fillers = findFillers(tokens);
  const spoken = tokens.filter((x) => !FILLERS.has(x));
  const stutters = findStutters(spoken);
  const pauses = t.audio ? findPauses(t.audio.env, s.minPauseSec).filter((p) => p.start > t.speechStart && p.end < t.speechEnd).length : 0;
  const wanted = normalizeText(line).filter((x) => !FILLERS.has(x));
  const covered = coverage(spoken, wanted);
  const abandoned = isFalseStart(spoken, wanted);
  const truncated = t.speechStart <= EDGE_SEC || t.speechEnd >= t.clipDurationSec - EDGE_SEC;
  const audio = t.audio && measureAudio(t, t.audio, s);

  const scores = {
    // Halved when the take stops early or is cut off, so it cannot pass as complete by covering most of the line.
    completeness: round(clamp01(covered * (truncated || abandoned ? 0.5 : 1))),
    fluency: round(clamp01(1 - fillers.length * s.fillerPenalty - stutters.length * s.stutterPenalty - pauses * s.pausePenalty)),
    audio: audio
      ? round(
          average([clamp01(audio.snrDb / s.cleanSnrDb), audio.spreadDb === null ? null : clamp01(1 - audio.spreadDb / s.unstableDb)])! *
            (audio.clipped >= s.clippedRatio ? 0.5 : 1),
        )
      : null,
    picture: ((p) => (p === null ? null : round(p)))(average([t.sharpness, t.exposure])),
  };
  let sum = 0;
  let weight = 0;
  for (const key of ["completeness", "fluency", "audio", "picture"] as const) {
    const value = scores[key];
    if (value === null) continue;
    sum += value * s.weights[key];
    weight += s.weights[key];
  }
  return {
    clipId: t.clipId,
    sentenceId: t.sentenceId,
    text: t.text,
    start: t.cutIn,
    end: t.cutOut,
    total: weight > 0 ? round(sum / weight) : 0,
    scores,
    measures: {
      coverage: round(covered),
      abandoned,
      truncated,
      fillers,
      stutters,
      pauses,
      snrDb: audio ? round(audio.snrDb, 1) : null,
      levelSpreadDb: audio?.spreadDb != null ? round(audio.spreadDb, 1) : null,
      clippedRatio: audio ? round(audio.clipped, 5) : null,
    },
  };
}
