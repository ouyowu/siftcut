import { rejectLinkedOutput } from "../paths.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { noopProgress, type ProgressHandler } from "../events.ts";
import type { Clip } from "../manifest/schema.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { isFillerOnly } from "../plan/build.ts";
import { energyEnvelope } from "../transcribe/align.ts";
import { findKeeps, findRestarts, isRestartCue } from "../transcribe/restarts.ts";
import { readTranscript } from "../transcribe/index.ts";
import type { Sentence } from "../transcribe/schema.ts";
import { readWavMono16 } from "../transcribe/wav.ts";
import { groupTakes, type Line } from "./group.ts";
import { rankTakes } from "./rank.ts";
import { TakesSchema, type Takes, type TakeSettings } from "./schema.ts";
import type { ClipAudio, TakeInput } from "./score.ts";

export * from "./schema.ts";
export { groupTakes } from "./group.ts";
export type { Line, LineGroup, GroupSettings } from "./group.ts";
export { rankTakes } from "./rank.ts";
export { scoreTake } from "./score.ts";
export type { ClipAudio, TakeInput } from "./score.ts";

export const TAKES_FILE = "takes.json";

/** Starting points, not yet checked against hand-labelled footage. */
export const DEFAULT_TAKE_SETTINGS: TakeSettings = {
  similarity: 0.8,
  window: 3,
  minTokensAcrossClips: 5,
  completeAt: 0.9,
  minPauseSec: 0.3,
  fillerPenalty: 0.2,
  stutterPenalty: 0.25,
  pausePenalty: 0.15,
  cleanSnrDb: 30,
  unstableDb: 10,
  clipLevel: 0.99,
  clippedRatio: 0.001,
  weights: { completeness: 0.35, fluency: 0.35, audio: 0.2, picture: 0.1 },
  closeMargin: 0.05,
};

export interface FindTakesOptions {
  settings?: Partial<TakeSettings>;
  onProgress?: ProgressHandler;
}

export interface FindTakesResult {
  takes: Takes;
  takesPath: string;
  /** Sentences compared. */
  sentences: number;
}

/**
 * Finds lines recorded more than once in a manifest's transcripts (within and across clips), ranks the takes
 * and writes takes.json. Only ranks: nothing is dropped, and whether a repeated line is a retake at all
 * (it is not at a live event) is up to the edit brief.
 */
export async function findTakes(manifestPath: string, o: FindTakesOptions = {}): Promise<FindTakesResult> {
  const emit = o.onProgress ?? noopProgress;
  const settings: TakeSettings = { ...DEFAULT_TAKE_SETTINGS, ...o.settings };
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);

  const lines: Array<Line & { clip: Clip; sentence: Sentence & { mark: TakeInput["mark"] } }> = [];
  const durations = new Map<string, number>();
  const clips = manifest.clips.filter((c) => c.status === "candidate" && c.transcript);
  for (const clip of clips) {
    const t = await readTranscript(join(workDir, clip.transcript!));
    durations.set(clip.id, t.durationSec);
    for (const { sentence, index } of takeCandidates(t.sentences)) lines.push({ clipId: clip.id, sentenceId: sentence.id, text: sentence.text, index, clip, sentence });
  }

  const found = groupTakes(lines, settings);
  const audio = new Map<string, ClipAudio | null>();
  const needed = [...new Set(found.flatMap((g) => g.members.map((m) => m.clip)))];
  emit({ type: "stage", stage: "takes", message: `${found.length} repeated lines` });
  for (const [i, clip] of needed.entries()) {
    audio.set(clip.id, await loadAudio(clip, workDir));
    emit({ type: "progress", stage: "takes", done: i + 1, total: needed.length, item: clip.relPath });
  }

  const takes = TakesSchema.parse({
    schema: "siftcut.takes",
    version: 1,
    createdAt: new Date().toISOString(),
    settings,
    groups: found.map((g, i) =>
      rankTakes(
        `t${i + 1}`,
        g.reference.text,
        g.members.map(({ clip, sentence: s }) => ({
          clipId: clip.id,
          sentenceId: s.id,
          text: s.text,
          speechStart: s.speechStart,
          speechEnd: s.speechEnd,
          cutIn: s.cutIn,
          cutOut: s.cutOut,
          clipDurationSec: durations.get(clip.id)!,
          audio: audio.get(clip.id) ?? null,
          sharpness: clip.quality.sharpness,
          exposure: clip.quality.exposure,
          mark: s.mark,
        })),
        settings,
      ),
    ),
  } satisfies Takes);
  const takesPath = join(workDir, TAKES_FILE);
  rejectLinkedOutput(takesPath);
  await writeFile(takesPath, `${JSON.stringify(takes, null, 2)}\n`);
  emit({ type: "stage", stage: "done", message: takesPath });
  return { takes, takesPath, sentences: lines.length };
}

/** The sentences of one clip that can be takes of a line: "sorry" or "cut that" said twice is not a line said twice. */
export function takeCandidates(sentences: Sentence[]): Array<{ sentence: Sentence & { mark: TakeInput["mark"] }; index: number }> {
  const cuts = findRestarts(sentences, isFillerOnly);
  const keeps = findKeeps(sentences, isFillerOnly);
  return sentences.flatMap((sentence, index) => {
    const cut = cuts.get(sentence.id);
    if (cut?.kind === "cue" || isRestartCue(sentence.text)) return [];
    const mark = keeps.has(sentence.id) ? { kind: "keep" as const, cue: keeps.get(sentence.id)! } : cut?.kind === "cut" ? { kind: "cut" as const, cue: cut.cue } : null;
    return [{ sentence: { ...sentence, mark }, index }];
  });
}

async function loadAudio(clip: Clip, workDir: string): Promise<ClipAudio | null> {
  if (!clip.audioWav || !clip.measures.audio) return null;
  const { samples, sampleRate } = await readWavMono16(join(workDir, clip.audioWav));
  return { samples, sampleRate, env: energyEnvelope(samples, sampleRate), noiseFloorDb: clip.measures.audio.noiseFloorDb };
}
