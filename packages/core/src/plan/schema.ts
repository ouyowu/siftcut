import { z } from "zod";
import { EditParamsSchema } from "../presets/schema.ts";

// Strict objects: people edit this file by hand, and a misspelled key must not be ignored silently.

const Range = { start: z.number().nonnegative(), end: z.number().positive() };
const Reason = z.string().trim().min(1);

/** Scale at the start and end of a push in (a pull out runs the other way). */
export const MOTION_SCALE = [1.03, 1.13] as const;

/**
 * Scale of every second piece in a run of jump cuts (one clip on both sides of a cut, nothing over it): the punch-in
 * vlogs use so the speaker does not just twitch (EP1-V2: 92 such cuts read as harsh).
 */
export const PUNCH_SCALE = 1.12;

export const CutAlternativeSchema = z.strictObject({
  clipId: z.string(),
  sentenceIds: z.array(z.string()).min(1),
  ...Range,
  /** Its total in takes.json; null when it was not scored (a take the rules did not find). */
  score: z.number().min(0).max(1).nullable(),
});

export const CutSegmentSchema = z.strictObject({
  clipId: z.string(),
  /**
   * The sentences this range plays, in order; empty for footage without speech. A sentence may go on in the next
   * segment, after one of its measured pauses, but has to be played to its end.
   */
  sentenceIds: z.array(z.string()),
  /** Seconds in the source clip. */
  ...Range,
  reason: Reason,
  confidence: z.number().min(0).max(1),
  /** Rank of this take in its line (takes.json); null when the line has one take. */
  takeRank: z.number().int().positive().nullable(),
  /** The other takes of the line, best first, to swap in. */
  alternatives: z.array(CutAlternativeSchema),
  /** A human should look at this one. */
  review: z.boolean(),
  /**
   * Where a narrower frame sits across this shot when the cut is narrower than the footage (a vertical version of
   * landscape footage): the centre of the kept part, 0 (left edge) to 1. Absent: the middle.
   */
  frameX: z.number().min(0).max(1).optional(),
  /**
   * `blur`: in a narrower frame nothing is cropped: the whole shot is fitted over a blurred, enlarged copy of itself
   * (a crop would cut the subject or a person in two). frameX then has no use.
   */
  fit: z.literal("blur").optional(),
  /**
   * A slow push in (`in`: scale MOTION_SCALE[0] → [1] across the shot) or pull out (`out`: the reverse), on a still
   * shot: the teaser's movement, as a finished film's teaser had (REPORT-CONCAT-COMPARE).
   */
  motion: z.enum(["in", "out"]).optional(),
  /** The clip's own sound is left out: picture only (B-roll, a teaser shot), with the music of `music` under it. */
  muted: z.literal(true).optional(),
  /**
   * One of the teaser shots the cut opens with (the director's `teaser`, always muted): the first song loud under them,
   * cuts on its beats, a push in or pull out. Muted shots after them are not teaser (EP1-V2 §6.1).
   */
  teaser: z.literal(true).optional(),
  /**
   * How the cut into this segment is made, when not a hard cut: a dissolve of `sec`, centred on the cut, so it uses
   * sec/2 of the previous segment's file after its end and sec/2 of this one's before its start.
   */
  transition: z.strictObject({ type: z.literal("dissolve"), sec: z.number().positive() }).optional(),
  /** A stretch the director kept as shot, picture and pauses included: edits never move its edges. */
  asShot: z.literal(true).optional(),
});
export type CutSegment = z.infer<typeof CutSegmentSchema>;

export const CutDroppedSchema = z.strictObject({
  clipId: z.string(),
  /** Empty = the whole clip. */
  sentenceIds: z.array(z.string()),
  reason: Reason,
  /** The picture is unusable (a misfire, lost focus): said by whoever dropped it, so it is not taken for a retake. */
  badFootage: z.boolean().optional(),
});

/** Marks a pause to keep, whatever `params.maxPauseSec` says. */
export const KeepPauseSchema = z.strictObject({
  clipId: z.string(),
  /** Any time inside the pause, in seconds of the source clip. */
  time: z.number().nonnegative(),
  /** How much of it to keep; absent = all of it. */
  keepSec: z.number().positive().optional(),
  /** Set on the director's marks: each plan it saves replaces them, and a human's mark wins. */
  by: z.literal("director").optional(),
});
export type KeepPause = z.infer<typeof KeepPauseSchema>;

export const PlannedPauseSchema = z.strictObject({
  clipId: z.string(),
  ...Range,
  /** Seconds of it that stay in the cut. */
  keptSec: z.number().nonnegative(),
});
export type PlannedPause = z.infer<typeof PlannedPauseSchema>;

/** cut_plan.json: what `plan` or the director proposes and a human edits. Export reads `segments`, in order. */
/**
 * B-roll over a kept line: placed on a second video track from where the line starts (picture only; the line's sound
 * goes on), with a blue marker and a line in decisions.md, so the editor can move or delete it.
 */
export const CutawaySchema = z.strictObject({
  /** The line it would cover. */
  over: z.strictObject({ clipId: z.string(), sentenceId: z.string() }),
  clipId: z.string(),
  ...Range,
  reason: Reason,
});
export type Cutaway = z.infer<typeof CutawaySchema>;

/**
 * A caption over a kept line, from what is said there: a place card (where the line happens) or an emphasis word (a
 * word of the line, popped up as it is said). Rendered outside SiftCut as a clip with alpha (titles.json lists them)
 * and placed on a third video track when the file is there.
 */
export const TitleSchema = z.strictObject({
  kind: z.enum(["place", "emphasis"]),
  text: z.string().trim().min(1).max(30),
  /** The line it goes with: a place card from its start, an emphasis word where the line says it. */
  over: z.strictObject({ clipId: z.string(), sentenceId: z.string() }),
  reason: Reason,
});
export type Title = z.infer<typeof TitleSchema>;

/** A kept line's subtitle in place of whisper's text (a misheard word, a name), for subtitles.srt. */
export const SubtitleFixSchema = z.strictObject({ clipId: z.string(), sentenceId: z.string(), text: z.string().trim().min(1) });
export type SubtitleFix = z.infer<typeof SubtitleFixSchema>;

export const SongSchema = z.strictObject({
  file: z.string(),
  durationSec: z.number().positive(),
  bpm: z.number(),
  start: z.number().nonnegative().default(0),
  at: z.number().nonnegative().default(0),
  length: z.number().positive().optional(),
  /** Its level in dB (0 or less): a song kept low under speech. Absent: as recorded. */
  gainDb: z.number().max(0).optional(),
});
export type Song = z.infer<typeof SongSchema>;

export const CutPlanSchema = z.strictObject({
  schema: z.literal("siftcut.cut_plan"),
  version: z.literal(1),
  createdAt: z.string(),
  briefPresetId: z.string(),
  /** The brief's parameters when the plan was made. */
  params: EditParamsSchema,
  targetDurationSec: z.number().positive().nullable(),
  segments: z.array(CutSegmentSchema),
  dropped: z.array(CutDroppedSchema),
  /** Set by a human or the director, and kept when the plan is made again. If two mark the same pause, the later one counts. */
  keepPauses: z.array(KeepPauseSchema),
  /** Pauses longer than `params.maxPauseSec` between kept sentences, shortened or kept. For information only. */
  pauses: z.array(PlannedPauseSchema),
  totalDurationSec: z.number().nonnegative(),
  cutaways: z.array(CutawaySchema).optional(),
  titles: z.array(TitleSchema).optional(),
  subtitles: z.array(SubtitleFixSchema).optional(),
  /**
   * "montage": shots cut to a song (`siftcut montage`): no sentence rules apply, and the song plays from the cut's
   * start. Absent: a cut of what is said.
   */
  kind: z.literal("montage").optional(),
  /**
   * The songs under a montage, back to back: each plays from `start` seconds into it, at `at` seconds into the cut, for
   * `length` seconds (absent: to the end of the cut). One song written before playlists reads as a list of one.
   */
  music: z.preprocess((m) => (m && !Array.isArray(m) ? [m] : m), z.array(SongSchema).min(1)).optional(),
  /** Where a montage moves to another day, place or time of day (recording time 20+ min later): for chapter markers. */
  chapters: z.array(z.strictObject({ segment: z.number().int().nonnegative(), title: z.string() })).optional(),
  /** One episode of a series cut from one footage folder: the clips it is made from. Absent: every clip counts. */
  clips: z.array(z.string()).min(1).optional(),
});
export type CutPlan = z.infer<typeof CutPlanSchema>;
