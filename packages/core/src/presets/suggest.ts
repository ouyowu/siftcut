import type { Clip, Manifest } from "../manifest/schema.ts";
import type { Transcript } from "../transcribe/schema.ts";
import { BUILTIN_PRESETS } from "./library.ts";
import type { Localized, Preset } from "./schema.ts";

/**
 * Coarse, explainable facts about a footage folder. They separate "one person talking for a long time"
 * from "many short clips of a day" from "vertical short"; they cannot tell an explainer from a review —
 * that is a question of topic, which the user answers (or, in MCP mode, the director reads the transcript).
 */
export interface FootageSignals {
  clips: number;
  totalSec: number;
  medianClipSec: number;
  /** Share of the footage's duration that is speech. */
  speechRatio: number;
  /** Share of clips that contain speech at all. */
  clipsWithSpeechRatio: number;
  /** transcript = measured from transcripts; audio = estimated from non-silent audio (music and noise count too). */
  speechSource: "transcript" | "audio";
  /** Most clips are taller than wide. */
  portrait: boolean;
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function isPortrait(c: Clip): boolean {
  if (!c.video) return false;
  const turned = Math.abs(c.video.rotation) % 180 === 90;
  const [w, h] = turned ? [c.video.height, c.video.width] : [c.video.width, c.video.height];
  return h > w;
}

/** Speech seconds in one clip: from its transcript when there is one, otherwise non-silent audio. */
function speechSec(c: Clip, t: Transcript | undefined): number {
  if (t) return t.sentences.reduce((sum, s) => sum + Math.max(0, s.speechEnd - s.speechStart), 0);
  if (c.flags.noAudio || !c.audio) return 0;
  const silent = c.silences.reduce((sum, s) => sum + (Math.min(s.end, c.durationSec) - s.start), 0);
  return Math.max(0, c.durationSec - silent);
}

export function footageSignals(manifest: Manifest, transcripts: ReadonlyMap<string, Transcript> = new Map()): FootageSignals {
  const clips = manifest.clips.filter((c) => c.status === "candidate");
  const totalSec = clips.reduce((s, c) => s + c.durationSec, 0);
  // Only trust transcripts when every clip with audio has one; a mix would compare measured with estimated speech.
  const withAudio = clips.filter((c) => c.audio && !c.flags.noAudio);
  const useTranscripts = withAudio.length > 0 && withAudio.every((c) => transcripts.has(c.id));
  const speech = clips.map((c) => speechSec(c, useTranscripts ? transcripts.get(c.id) : undefined));
  const speechTotal = speech.reduce((a, b) => a + b, 0);
  const talky = speech.filter((s, i) => s >= Math.min(2, clips[i]!.durationSec * 0.3)).length;
  return {
    clips: clips.length,
    totalSec: round(totalSec, 2),
    medianClipSec: round(median(clips.map((c) => c.durationSec)), 2),
    speechRatio: totalSec ? round(speechTotal / totalSec) : 0,
    clipsWithSpeechRatio: clips.length ? round(talky / clips.length) : 0,
    speechSource: useTranscripts ? "transcript" : "audio",
    portrait: clips.filter(isPortrait).length > clips.length / 2,
  };
}

interface Feature {
  id: string;
  test: (s: FootageSignals) => boolean;
  reason: Localized;
}

const FEATURES: Feature[] = [
  { id: "talky", test: (s) => s.speechRatio >= 0.5, reason: { en: "speech fills most of the footage", zh: "大部分时长都有人在说话" } },
  { id: "someSpeech", test: (s) => s.speechRatio >= 0.1 && s.speechRatio < 0.6, reason: { en: "speech only in parts of the footage", zh: "只有一部分时长有人说话" } },
  { id: "littleSpeech", test: (s) => s.speechRatio < 0.35, reason: { en: "little speech overall", zh: "整体说话很少" } },
  { id: "fewLong", test: (s) => s.clips <= 15 && s.medianClipSec >= 45, reason: { en: "a few long clips", zh: "片段少而长" } },
  { id: "manyShort", test: (s) => s.clips >= 15 && s.medianClipSec <= 30, reason: { en: "many short clips", zh: "很多短片段" } },
  { id: "portrait", test: (s) => s.portrait, reason: { en: "shot vertically", zh: "竖屏拍摄" } },
  { id: "short", test: (s) => s.totalSec <= 600, reason: { en: "under 10 minutes of footage", zh: "素材总长不到 10 分钟" } },
];

/** Feature weights per preset; anything not listed counts 0. A negative weight is evidence against. */
const WEIGHTS: Record<string, Record<string, number>> = {
  explainer: { talky: 2, fewLong: 2, portrait: -1 },
  commentary: { talky: 2, fewLong: 2, portrait: -1 },
  review: { talky: 2, fewLong: 2, portrait: -1 },
  interview: { talky: 2, fewLong: 2, portrait: -1 },
  "short-clip": { talky: 1, portrait: 2.5, short: 1 },
  "narrated-vlog": { manyShort: 2.5, someSpeech: 2, littleSpeech: -1.5 },
  "event-recap": { manyShort: 2, littleSpeech: 2, someSpeech: 0.5 },
  // Fits any footage; a little more likely with lots of clips. Kept below the story presets on purpose.
  selects: { manyShort: 1, fewLong: 0.5, talky: -0.5 },
};

export interface PresetSuggestion {
  presetId: string;
  /** 0..1 — evidence for this preset that is present, minus evidence against it. */
  score: number;
  reasons: Localized[];
}

export interface SuggestResult {
  signals: FootageSignals;
  ranked: PresetSuggestion[];
  notes: Localized[];
}

export function suggestPresets(signals: FootageSignals, presets: readonly Preset[] = BUILTIN_PRESETS): SuggestResult {
  const present = FEATURES.filter((f) => f.test(signals));
  const ranked = presets
    .map((p, order) => {
      const w = WEIGHTS[p.id] ?? {};
      const max = Object.values(w).reduce((a, b) => a + Math.max(0, b), 0);
      const got = present.reduce((a, f) => a + (w[f.id] ?? 0), 0);
      const hits = present.filter((f) => (w[f.id] ?? 0) > 0);
      return { order, s: { presetId: p.id, score: max ? round(Math.max(0, got) / max, 2) : 0, reasons: hits.map((f) => f.reason) } };
    })
    .sort((a, b) => b.s.score - a.s.score || a.order - b.order)
    .map((x) => x.s);

  const notes: Localized[] = [];
  if (signals.speechSource === "audio")
    notes.push({
      en: "Speech was estimated from audio levels (music and noise count too), since nothing is transcribed yet.",
      zh: "还没有转录，说话比例是按音量估算的（音乐和噪音也会算进去）。",
    });
  const top = presets.find((p) => p.id === ranked[0]?.presetId);
  if (top?.category === "talking-head")
    notes.push({
      en: "Talking-head types (explainer, commentary, review, interview) look alike in these signals; pick the one that matches your topic.",
      zh: "知识讲解、观点、测评、访谈这几类在这些信号上看起来差不多，请按你的内容选一个。",
    });
  if (!signals.clips) notes.push({ en: "No usable clips in the manifest.", zh: "清单里没有可用的片段。" });
  return { signals, ranked, notes };
}
