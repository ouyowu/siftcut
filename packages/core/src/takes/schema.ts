import { z } from "zod";

const Score = z.number().min(0).max(1);

export const TakeSettingsSchema = z.object({
  /** Token similarity at which two sentences count as takes of the same line. */
  similarity: z.number(),
  /** Takes in the same clip are at most this many sentences apart. */
  window: z.number().int().positive(),
  /** Shorter lines ("okay, let's go") are never matched between clips: they recur without being retakes. */
  minTokensAcrossClips: z.number().int().positive(),
  /** Takes covering at least this much of the line rank above all others, whatever their other scores. */
  completeAt: z.number(),
  /** Hesitations: silent pauses inside the sentence at least this long. */
  minPauseSec: z.number(),
  /** Fluency lost per filler word, per stutter and per pause. */
  fillerPenalty: z.number(),
  stutterPenalty: z.number(),
  pausePenalty: z.number(),
  /** Speech this far above the clip's noise floor, or further, is clean (dB). */
  cleanSnrDb: z.number(),
  /** Change in loudness during the take (dB, standard deviation over half-second blocks) at which stability reaches 0. */
  unstableDb: z.number(),
  /** Samples at or above this level (0–1) count as clipped. */
  clipLevel: z.number(),
  /** Share of clipped samples that makes a take count as distorted. */
  clippedRatio: z.number(),
  weights: z.object({ completeness: z.number(), fluency: z.number(), audio: z.number(), picture: z.number() }),
  /** When the two best totals are closer than this, a human should choose. */
  closeMargin: z.number(),
});
export type TakeSettings = z.infer<typeof TakeSettingsSchema>;

export const TakeSchema = z.object({
  clipId: z.string(),
  sentenceId: z.string(),
  text: z.string(),
  /** Cut points of the sentence (cutIn / cutOut in the transcript). */
  start: z.number(),
  end: z.number(),
  rank: z.number().int().positive(),
  /** Weighted mean of the scores that could be measured. */
  total: Score,
  /** 0–1, 1 = good; null = not measurable. */
  scores: z.object({ completeness: Score, fluency: Score, audio: Score.nullable(), picture: Score.nullable() }),
  /** What the scores are based on. */
  measures: z.object({
    coverage: Score,
    /** Stops before the end of the line, even if only the last word is missing. */
    abandoned: z.boolean(),
    /** Speech touches the start or end of the clip, so part of the line may be missing. */
    truncated: z.boolean(),
    fillers: z.array(z.string()),
    stutters: z.array(z.string()),
    pauses: z.number().int(),
    snrDb: z.number().nullable(),
    levelSpreadDb: z.number().nullable(),
    clippedRatio: z.number().nullable(),
  }),
  reason: z.string(),
  /** Marked while shooting: "keep that" after it ranks it first, "cut that" last (transcribe/restarts.ts). */
  mark: z.enum(["keep", "cut"]).nullable().default(null),
});
export type Take = z.infer<typeof TakeSchema>;

export const TakeGroupSchema = z.object({
  id: z.string(),
  /** The wording most takes agree on; completeness is measured against it. */
  line: z.string(),
  best: TakeSchema,
  /** Every other take, best first. Nothing is dropped. */
  alternatives: z.array(TakeSchema).min(1),
  /** Total of the best take minus the second. Can be negative: complete takes rank first. */
  margin: z.number(),
  /** A human should choose: the two best are too close, or no take is complete. */
  review: z.boolean(),
  reviewReason: z.enum(["close", "no_complete_take"]).nullable(),
});
export type TakeGroup = z.infer<typeof TakeGroupSchema>;

/** takes.json, next to manifest.json. */
export const TakesSchema = z.object({
  schema: z.literal("siftcut.takes"),
  version: z.literal(1),
  createdAt: z.string(),
  settings: TakeSettingsSchema,
  groups: z.array(TakeGroupSchema),
});
export type Takes = z.infer<typeof TakesSchema>;
