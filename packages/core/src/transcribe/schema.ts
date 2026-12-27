import { z } from "zod";

export const WordSchema = z.object({ text: z.string(), start: z.number(), end: z.number(), restart: z.boolean().optional(), spaced: z.boolean().optional() });

export const SentenceSchema = z.object({
  id: z.string(),
  text: z.string(),
  /** Raw whisper timing. */
  start: z.number(),
  end: z.number(),
  /** Speech boundaries after snapping to the audio energy. */
  speechStart: z.number(),
  speechEnd: z.number(),
  /** Suggested cut points: speech plus padding, never crossing a neighbour. */
  cutIn: z.number(),
  cutOut: z.number(),
  /** Measured pauses inside the sentence; the only places it may be cut. */
  pauses: z.array(z.object({ start: z.number(), end: z.number(), cut: z.literal(true).optional() })).default([]),
  /**
   * Never in a file; set, like a pause's `cut`, where the plan cuts words out (plan/words.ts): the padding before or
   * after the line may not reach further.
   */
  padFrom: z.number().optional(),
  padTo: z.number().optional(),
  ng: z.boolean(),
  ngReason: z.enum(["false_start", "repeated_line"]).nullable(),
  retakeOf: z.string().nullable(),
  similarity: z.number().nullable(),
});
export type Sentence = z.infer<typeof SentenceSchema>;

export const TranscriptSchema = z.object({
  schema: z.literal("siftcut.transcript"),
  version: z.literal(1),
  /** How it was made (`TRANSCRIPT_REVISION`); an older one is made again. */
  revision: z.number().int().default(1),
  clipId: z.string(),
  model: z.string(),
  language: z.string(),
  /** Vocabulary passed to whisper; a different vocabulary makes a cached transcript stale. */
  vocabulary: z.string().nullable().default(null),
  sourceMtimeMs: z.number(),
  durationSec: z.number(),
  words: z.array(WordSchema),
  sentences: z.array(SentenceSchema),
  /**
   * Set when whisper's output for this clip could not be trusted (it repeated one sentence over and over, which it does
   * on music and on speech in other languages): `sentences` is then empty, and the clip is treated as without speech.
   */
  discarded: z.object({ reason: z.string(), sentences: z.array(z.string()) }).nullable().default(null),
  /** Lines whisper wrote where nobody's voice is heard (over water, wind, music), left out of `sentences`. */
  unheard: z.array(z.string()).default([]),
});
export type Transcript = z.infer<typeof TranscriptSchema>;
