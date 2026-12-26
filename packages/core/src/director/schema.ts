import { z } from "zod";
import { CaptionStyleSchema, CutawaySchema, KeepPauseSchema, SubtitleFixSchema, TitleSchema, TitleSoundsSchema, ZoomSchema } from "../plan/schema.ts";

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
        section: z.string().optional().describe("In an episode of a series (get_project has its outline): the title of the section this plays in. Sections play in the outline's order, each finished before the next."),
        hook: z.boolean().optional().describe("In an episode: one of the opening shots before the first section (10–15 s in all), from any section."),
        lessons: z.array(z.string()).optional().describe("Ids of the lessons (get_project) this choice follows. Only those that decided it."),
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
        ambient: z
          .boolean()
          .optional()
          .describe("On a muted or teaser shot: its own sound stays, low under the music, where it belongs to the place (water, waves, birds, a market). Not for wind, engines or talk."),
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
    .describe("Usable material you leave out for a reason worth telling the user. What the summaries drop is added for you; the rest you do not mention is left out as \"not chosen\", and a warning names the best of it."),
  keepPauses: z.array(KeepPauseSchema.omit({ by: true })).default([]).describe("Pauses the length limit does not apply to."),
  cutaways: z
    .array(CutawaySchema)
    .default([])
    .describe("B-roll over kept lines (from the shots in the summaries), 2–4 s each: placed on a second video track from where the line starts, or from over.at, picture only (the line goes on being heard). A long line can have several, each at the moment its thing is named. Use them over lines where the picture is only someone talking, and to show what is talked about."),
  titles: z
    .array(TitleSchema)
    .default([])
    .describe(
      'Captions over kept lines, rendered later as animated text on a third video track. "place": a place card (2–6 characters or words: a city, a shop, a sight) when the film arrives somewhere, at most one per place, from what is said or seen there. "emphasis": a word or short phrase the line actually says (copied as it should read, so it can be found in the line), for a joke, a reaction, a price or a verdict; at most about one a minute. "reaction": a short comment of your own on what just happened (a joke, a surprise, a price), only when the user wants a variety-show style. `over` is a kept line, or { clipId, at } for a moment of a shot (seconds in the clip).',
    ),
  zooms: z
    .array(ZoomSchema)
    .default([])
    .describe("The camera pushed in on a moment and back out, in seconds of the clip: 1.25–1.35 on a face for a joke, a surprise or the point of a line, 1.12–1.2 for information, 1.08 across a view; hold 3–10 s. Only when the user wants a lively or variety-show style; 4K footage in a 1080p cut loses nothing."),
  captionStyle: CaptionStyleSchema.optional().describe("font: the name of an installed font for the titles the editor draws. subtitles: true puts every subtitle on the timeline as an editable title, its highlighted words larger and in colour."),
  titleSounds: TitleSoundsSchema.optional().describe("Absolute paths of the user's own short sound files, played as each caption of that kind appears. Ask the user for them; never invent a path."),
  subtitles: z
    .array(SubtitleFixSchema)
    .default([])
    .describe("Only for kept lines whose transcript text is wrong (a misheard word, a name, a missing full stop): the text the subtitle should show. Every kept line is subtitled; the others use the transcript as it is. highlight: one or two words of the line that carry it (a place, a price, the punch line), as the subtitle writes them."),
  clips: z
    .array(z.string())
    .min(1)
    .optional()
    .describe("Only for one episode of a series cut from one footage folder: the clips this episode is made from. Only these need a summary and are listed as left out; keeps and cutaways must use them. Leave out for a single film: then every clip counts."),
});
export type Direction = z.input<typeof DirectionSchema>;
