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
  /** On a muted shot: its own sound is not left out but low under the music (water, waves, a market). */
  ambient: z.literal(true).optional(),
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
  /** The part of the episode's outline it plays in (its title): also a chapter. */
  section: z.string().optional(),
  /** The lessons (lessons.json) this shot was chosen by; `siftcut compare` counts whether it stayed. */
  lessons: z.array(z.string()).min(1).optional(),
  /** Plays before the first section, to make the viewer stay: from any part of the episode. */
  hook: z.literal(true).optional(),
});
export type CutSegment = z.infer<typeof CutSegmentSchema>;

export const CutDroppedSchema = z.strictObject({
  clipId: z.string(),
  /** Empty = the whole clip. */
  sentenceIds: z.array(z.string()),
  reason: Reason,
  /** The picture is unusable (a misfire, lost focus): said by whoever dropped it, so it is not taken for a retake. */
  badFootage: z.boolean().optional(),
  /**
   * The pieces as they played when a human left them out in review, for a clip no sentence names (a montage's shot is
   * two seconds of a longer clip): brought back, it is these again, not the whole clip.
   */
  was: z.array(CutSegmentSchema).optional(),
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

/**
 * Words cut out of a line the cut keeps (an edit's; plan/words.ts), wherever the line plays: its phrases `first`–`last`,
 * as the transcript times them, and where in the clip the picture and sound leave off and go on again.
 */
export const CutWordsSchema = z.strictObject({
  clipId: z.string(),
  sentenceId: z.string(),
  first: z.number().int().nonnegative(),
  last: z.number().int().nonnegative(),
  text: z.string().min(1),
  ...Range,
});
export type CutWords = z.infer<typeof CutWordsSchema>;

export const PlannedPauseSchema = z.strictObject({
  clipId: z.string(),
  ...Range,
  /** Seconds of it that stay in the cut. */
  keptSec: z.number().nonnegative(),
});
export type PlannedPause = z.infer<typeof PlannedPauseSchema>;

/** cut_plan.json: what `plan` or the director proposes and a human edits. Export reads `segments`, in order. */
/**
 * B-roll over a kept line: placed on a second video track from where the line starts, or from `at` (picture only; the
 * line's sound goes on), with a blue marker and a line in decisions.md, so the editor can move or delete it.
 */
export const CutawaySchema = z.strictObject({
  /** The line it would cover. */
  over: z.strictObject({
    clipId: z.string(),
    sentenceId: z.string(),
    at: z.number().nonnegative().optional().describe("Seconds in the line's clip, inside the line: where the B-roll begins (the moment the thing is named, in a long line). Default: where the line's speech starts."),
  }),
  clipId: z.string(),
  ...Range,
  reason: Reason,
});
export type Cutaway = z.infer<typeof CutawaySchema>;

export const TITLE_COLORS = ["yellow", "pink", "orange", "green", "white"] as const;

/**
 * A caption: a place card (where the film has arrived), an emphasis word (a word of the line, popped up as it is said)
 * or a reaction (a short comment on a joke, a surprise, a price). SiftCut draws no text: a clip with alpha rendered
 * elsewhere (titles.json lists them) goes on a third video track; without one, the FCPXML carries it as a title the
 * editor draws, to be changed there.
 */
export const TitleSchema = z.strictObject({
  kind: z.enum(["place", "emphasis", "reaction"]),
  text: z.string().trim().min(1).max(40),
  /** The line it goes with (from its start; an emphasis word where the line says it), or a moment of a shot: seconds in the clip. */
  over: z.union([z.strictObject({ clipId: z.string(), sentenceId: z.string() }), z.strictObject({ clipId: z.string(), at: z.number().nonnegative() })]),
  color: z.enum(TITLE_COLORS).optional(),
  /** How long it stays up. Absent: 3 s for a place card, 2 s for an emphasis word, 4 s for a reaction. */
  sec: z.number().min(0.5).max(15).optional(),
  reason: Reason,
});
export type Title = z.infer<typeof TitleSchema>;

/** A kept line's subtitle in place of whisper's text (a misheard word, a name), and its words to show larger and in colour. */
export const SubtitleFixSchema = z.strictObject({
  clipId: z.string(),
  sentenceId: z.string(),
  text: z.string().trim().min(1).optional(),
  highlight: z.array(z.string().trim().min(1)).min(1).optional(),
});
export type SubtitleFix = z.infer<typeof SubtitleFixSchema>;

/**
 * The camera pushed in on a moment of a shot and back out: from `start` (seconds in the clip) it moves in over `in`
 * seconds, stays at `scale`, and is back by `end`, having moved out over `out`.
 */
export const ZoomSchema = z.strictObject({
  clipId: z.string(),
  start: z.number().nonnegative(),
  end: z.number().positive(),
  scale: z.number().min(1.02).max(1.5),
  in: z.number().nonnegative().default(1),
  out: z.number().nonnegative().default(1),
  reason: Reason,
});
export type Zoom = z.infer<typeof ZoomSchema>;

/** How the FCPXML's editable titles look, and whether the subtitles go on the timeline as titles too. */
export const CaptionStyleSchema = z.strictObject({ font: z.string().trim().min(1).optional(), subtitles: z.boolean().default(false) });
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>;

/** A short sound (the user's own files, absolute paths) as each caption of a kind appears. */
export const TitleSoundsSchema = z.strictObject({
  place: z.string().optional(),
  emphasis: z.string().optional(),
  reaction: z.string().optional(),
  gainDb: z.number().min(-60).max(0).default(-11),
});
export type TitleSounds = z.infer<typeof TitleSoundsSchema>;

export const SongSchema = z.strictObject({
  file: z.string(),
  durationSec: z.number().positive(),
  bpm: z.number(),
  start: z.number().nonnegative().default(0),
  at: z.number().nonnegative().default(0),
  length: z.number().positive().optional(),
  /** Its level in dB (0 or less): a song kept low under speech. Absent: as recorded. */
  gainDb: z.number().max(0).optional(),
  /** A song kept low that comes up to its full level wherever nobody is heard for RISE_SEC or more (export/index.ts). */
  rises: z.literal(true).optional(),
});
export type Song = z.infer<typeof SongSchema>;

export const CutPlanSchema = z.strictObject({
  schema: z.literal("siftcut.cut_plan"),
  version: z.literal(1),
  createdAt: z.string(),
  briefPresetId: z.string(),
  /** The brief's parameters when the plan was made; a field SiftCut does not know is kept as it is. */
  params: EditParamsSchema.passthrough(),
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
  zooms: z.array(ZoomSchema).optional(),
  cutWords: z.array(CutWordsSchema).optional(),
  captionStyle: CaptionStyleSchema.optional(),
  titleSounds: TitleSoundsSchema.optional(),
  /**
   * "montage": shots cut to a song (`siftcut montage`): no sentence rules apply, and the song plays from the cut's
   * start. Absent: a cut of what is said.
   */
  /**
   * The table of places: every piece of the cut, in it or left out of it in review, in one order (`table`). A piece
   * left out keeps its line, marked `out` with the piece as it played and why it went; kept again, it is where it
   * was. A chapter that begins at a piece (`chapter`) and a dissolve held back while it does not fit (`dissolve`) are
   * on its line. `id` never changes; `clipId`, `start`, `end` say what the piece showed when the table was written,
   * and `of` which pieces of the cut it was written for, so a plan changed by another program is fitted again.
   */
  places: z
    .strictObject({
      of: z.string(),
      table: z.array(
        z.strictObject({
          id: z.string(),
          clipId: z.string(),
          start: z.number(),
          end: z.number(),
          out: z.strictObject({ piece: CutSegmentSchema, reason: Reason }).optional(),
          chapter: z.string().optional(),
          dissolve: z.strictObject({ type: z.literal("dissolve"), sec: z.number().positive() }).optional(),
        }),
      ),
    })
    .optional(),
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
