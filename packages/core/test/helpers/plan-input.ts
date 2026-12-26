import type { Clip, Manifest } from "../../src/manifest/schema.ts";
import type { PlanContext, PlanInput } from "../../src/plan/index.ts";
import type { EditBrief, EditParams } from "../../src/presets/index.ts";
import { DEFAULT_TAKE_SETTINGS, groupTakes, rankTakes, takeCandidates } from "../../src/takes/index.ts";
import type { Sentence, Transcript } from "../../src/transcribe/schema.ts";

// ---------------------------------------------------------------------------
// Hand-made transcripts: [text, speechStart, speechEnd] per sentence.
// ---------------------------------------------------------------------------

export type S = [text: string, start: number, end: number, ng?: boolean, pauses?: Array<[start: number, end: number]>];
export type ClipSpec = { sentences?: S[]; time?: string | null; durationSec?: number } & Partial<Pick<Clip, "status" | "rejectReasons">> & { flags?: Partial<Clip["flags"]> };

export const transcript = (clipId: string, sentences: S[], durationSec: number): Transcript => ({
  schema: "siftcut.transcript", version: 1, revision: 2, clipId, model: "t", language: "en", vocabulary: null, discarded: null, unheard: [], sourceMtimeMs: 0, durationSec, words: [],
  sentences: sentences.map(([text, start, end, ng, pauses = []], i): Sentence => ({
    id: `s${i + 1}`, text, start, end, speechStart: start, speechEnd: end, cutIn: start, cutOut: end, pauses: pauses.map(([a, b]) => ({ start: a, end: b })),
    ng: !!ng, ngReason: ng ? "repeated_line" : null, retakeOf: null, similarity: null,
  })),
});

/** Builds planner input the way createCutPlan does, but from plain sentences. */
export function setup(specs: Record<string, ClipSpec>, params: Partial<EditParams> = {}, more: Partial<PlanInput> = {}): PlanInput & PlanContext {
  const transcripts = new Map<string, Transcript>();
  const clips = Object.entries(specs).map(([id, s], n) => {
    const durationSec = s.durationSec ?? (s.sentences?.at(-1)?.[2] ?? 4) + 1;
    if (s.sentences) transcripts.set(id, transcript(id, s.sentences, durationSec));
    const time = s.time === undefined ? `2026-01-01T10:0${n}:00Z` : s.time;
    return {
      id, relPath: `${id}.mp4`, durationSec, status: s.status ?? "candidate", rejectReasons: s.rejectReasons ?? [],
      creationTime: { value: time, valid: time !== null, source: null },
      flags: { misfire: false, black: false, longSilence: false, mostlySilent: false, noAudio: false, vfr: false, blurry: false, overexposed: false, underexposed: false, ...s.flags },
    } as unknown as Clip;
  });
  const lines = clips.flatMap((c) => takeCandidates(transcripts.get(c.id)?.sentences ?? []).map(({ sentence, index }) => ({ clipId: c.id, sentenceId: sentence.id, text: sentence.text, index, sentence })));
  const takes = groupTakes(lines, DEFAULT_TAKE_SETTINGS).map((g, i) =>
    rankTakes(`t${i + 1}`, g.reference.text, g.members.map((m) => ({
      clipId: m.clipId, sentenceId: m.sentenceId, text: m.text, speechStart: m.sentence.speechStart, speechEnd: m.sentence.speechEnd, cutIn: 0, cutOut: 1,
      clipDurationSec: transcripts.get(m.clipId)!.durationSec, audio: null, sharpness: null, exposure: null, mark: m.sentence.mark,
    })), DEFAULT_TAKE_SETTINGS),
  );
  const brief = { presetId: "test", params: { pacing: "standard", maxPauseSec: 0.45, padSec: 0.12, dropRetakes: true, keepFillers: false, order: "time", targetDurationSec: null, aspect: "16:9", ...params } } as EditBrief;
  return { manifest: { clips } as unknown as Manifest, transcripts, takes, brief, createdAt: "2026-01-01T00:00:00.000Z", ...more };
}

