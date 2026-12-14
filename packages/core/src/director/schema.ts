import { z } from "zod";
import { CutawaySchema, KeepPauseSchema, SubtitleFixSchema, TitleSchema } from "../plan/schema.ts";

// What the director (the AI client) writes. It names sentences and gives reasons; SiftCut works out every time.

const Reason = z.string().trim().min(1);
const SentenceIds = z.array(z.string());
const Seconds = z.number().nonnegative();
const BadFootage = z.boolean().optional().describe("True when it is left out because the picture is unusable (a misfire, the camera carried or set down, lost focus), not for what is said.");
const Part = {
  sentenceIds: SentenceIds.default([]).describe("Sentences of this clip, next to each other and in order. Leave out for footage without speech."),
  start: Seconds.optional().describe("Only without sentenceIds: seconds in the clip."),
  end: Seconds.optional().describe("Only without sentenceIds: seconds in the clip."),
};

/**
 * Shot size, in the five classes of the MovieShots dataset (Rao et al., "A Unified Framework for Shot Type
 * Classification Based on Subject Centric Lens", ECCV 2020), which automatic shot classification commonly uses.
 */
export const FRAMINGS = ["long", "full", "medium", "close-up", "extreme close-up"] as const;
const Framing = z
  .enum(FRAMINGS)
  .describe("long: the setting dominates, people small; full: a whole person or object; medium: a person from the waist up; close-up: a face or one object fills the frame; extreme close-up: a detail.");
const ShotTags = {
  framing: Framing,
  subject: Reason.describe("What the shot is of, in a few words."),
  action: z.string().trim().describe("What moves or happens, in a few words; empty when nothing does."),
};

export const SummaryInputSchema = z.strictObject({
  clipId: z.string(),
  summary: Reason.describe("What is said and shown in this clip, in one to three sentences."),
  usable: z.array(z.strictObject({ ...Part, score: z.number().min(0).max(1), reason: Reason })).describe("Best material first or in order; score 0–1."),
  dropped: z.array(z.strictObject({ ...Part, reason: Reason, badFootage: BadFootage })).describe("What should not be used, and why."),
  shots: z
    .array(z.strictObject({ scene: z.number().int().nonnegative().describe("Its index in get_clip's scenes."), ...ShotTags }))
    .default([])
    .describe("One per scene of the clip, from the contact sheet: what a cutaway (B-roll) could use."),
});
export type SummaryInput = z.input<typeof SummaryInputSchema>;

const SavedPart = { sentenceIds: SentenceIds, start: Seconds, end: Seconds, reason: Reason };

/** summaries/<clipId>.json */
export const ClipSummarySchema = z.strictObject({
  schema: z.literal("siftcut.summary"),
  version: z.literal(1),
  clipId: z.string(),
  /** The footage and sentences it describes; a summary with another basis is out of date. */
  basis: z.string(),
  summary: Reason,
  usable: z.array(z.strictObject({ ...SavedPart, score: z.number().min(0).max(1) })),
  dropped: z.array(z.strictObject({ ...SavedPart, badFootage: z.boolean().optional() })),
  /** Summaries saved before shots were tagged have none. */
  shots: z.array(z.strictObject({ start: Seconds, end: Seconds, ...ShotTags })).default([]),
});
export type ClipSummary = z.infer<typeof ClipSummarySchema>;

export const DirectionSchema = z.strictObject({
  keep: z
    .array(
      z.strictObject({
        clipId: z.string(),
        ...Part,
        start: Seconds.optional().describe(
          "Instead of sentenceIds: seconds in the clip, to keep the picture as it is, with any sentences inside (footage around or between lines, or to leave out a bad stretch). The sentences inside are listed for you; the range must not cut into words, but may start or end in a pause inside a sentence (listed with it), leaving out the words beyond: trailing chatter, searching through a rack.",
        ),
        end: Seconds.optional().describe("With start: seconds in the clip."),
        reason: Reason,
        confidence: z.number().min(0).max(1).describe("Below 0.6 is marked for review."),
        review: z.boolean().optional().describe("Mark it for review whatever the confidence."),
        teaser: z
          .boolean()
          .optional()
          .describe(
            "A teaser shot (a start–end range, 1.5–3 s): its own sound left out, the song of music.json under it, its end moved to the nearest beat, a slow push in or pull out and a dissolve added. Teaser shots come first, before the first line.",
          ),
        muted: z
          .boolean()
          .optional()
          .describe(
            "Picture only, anywhere in the cut (a start–end range without sentenceIds): its own sound left out, the music of music.json low under it. For B-roll between lines: a place's sign, the things in it, the walk in. Teaser shots are muted anyway.",
          ),
        alternatives: z
          .array(z.strictObject({ clipId: z.string(), sentenceIds: SentenceIds.min(1) }))
          .default([])
          .describe("Other takes of this line. Those in the take ranking are added for you."),
      }),
    )
    .min(1)
    .describe("What the cut plays, in final order."),
  dropped: z
    .array(z.strictObject({ clipId: z.string(), sentenceIds: SentenceIds.default([]).describe("Leave out for the whole clip."), reason: Reason, badFootage: BadFootage }))
    .default([])
    .describe("Usable material you leave out. What the summaries drop is added for you."),
  keepPauses: z.array(KeepPauseSchema.omit({ by: true })).default([]).describe("Pauses the length limit does not apply to."),
  cutaways: z
    .array(CutawaySchema)
    .default([])
    .describe("B-roll over kept lines (from the shots in the summaries), 2–4 s each: placed on a second video track from where the line starts, picture only (the line goes on being heard). Use them over lines where the picture is only someone talking, and to show what is talked about."),
  titles: z
    .array(TitleSchema)
    .default([])
    .describe(
      'Captions over kept lines, rendered later as animated text on a third video track. "place": a place card (2–6 characters or words: a city, a shop, a sight) when the film arrives somewhere, at most one per place, from what is said or seen there. "emphasis": a word or short phrase the line actually says (copied as it should read, so it can be found in the line), for a joke, a reaction, a price or a verdict; at most about one a minute.',
    ),
  subtitles: z
    .array(SubtitleFixSchema)
    .default([])
    .describe("Only for kept lines whose transcript text is wrong (a misheard word, a name, a missing full stop): the text the subtitle should show. Every kept line is subtitled; the others use the transcript as it is."),
  clips: z
    .array(z.string())
    .min(1)
    .optional()
    .describe("Only for one episode of a series cut from one footage folder: the clips this episode is made from. Only these need a summary and are listed as left out; keeps and cutaways must use them. Leave out for a single film: then every clip counts."),
});
export type Direction = z.input<typeof DirectionSchema>;
