import { z } from "zod";

const Text = z.string().trim().min(1);

/** One clip as the catalogue shows it: enough to say what it is, before anything is scanned. */
export const CatalogClipSchema = z.strictObject({
  id: z.string(),
  /** Absolute path, read only. */
  file: z.string(),
  relPath: z.string(),
  durationSec: z.number().positive(),
  /** The place's own time, "YYYY-MM-DD HH:MM"; null without a believable one. */
  recordedAt: z.string().nullable(),
  hasAudio: z.boolean(),
  /** Where its three pictures are: sheet number and place on it, both from 1, left to right, top to bottom. */
  sheet: z.number().int().positive(),
  tile: z.number().int().positive(),
  /** What is said in its first half minute, as whisper heard it; null when not listened to or nothing is said. */
  opening: z.string().nullable(),
  /** Words from the middle of a long clip: people change the subject. */
  later: z.string().optional(),
  /** Another copy of this clip (same size and length). */
  copyOf: z.string().optional(),
});
export type CatalogClip = z.infer<typeof CatalogClipSchema>;

export const CatalogSchema = z.strictObject({
  schema: z.literal("siftcut.catalog"),
  version: z.literal(1),
  footageDir: z.string(),
  /** Contact sheets, relative to the series folder. */
  sheets: z.array(z.string()),
  /** In the order they were recorded. */
  clips: z.array(CatalogClipSchema),
});
export type Catalog = z.infer<typeof CatalogSchema>;

/**
 * The four shapes a travel film takes, from four finished episodes of one trip: each answers "why is this after that?"
 * differently.
 */
export const EPISODE_KINDS = ["journey", "subject", "topics", "guide"] as const;

export const SectionSchema = z.strictObject({
  title: Text.describe("What this part is about, as a viewer would read it in the chapter list. One subject only."),
  point: Text.describe("What the viewer gets from it: what it shows, tells or sets up."),
  order: z.enum(["time", "chosen"]).describe("time: its shots play in the order they were recorded (a place, an event). chosen: you order them for the argument or the build-up."),
  clips: z.array(z.string()).min(1).describe("The clips it is made from. A clip belongs to one section of the whole series."),
});
export type Section = z.infer<typeof SectionSchema>;

export const EpisodeSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lower-case letters, digits and hyphens, such as ep01-arrival"),
  title: Text,
  kind: z
    .enum(EPISODE_KINDS)
    .describe(
      "journey: from place to place in the order it happened. subject: one thing (the underwater life), best finds spread over it. topics: several subjects, each finished before the next (from the air, the boards, the food), whatever day it was shot. guide: advice or a verdict, in the order a viewer needs it (getting there, staying, eating, comparing, what to avoid).",
    ),
  promise: Text.describe("One sentence: what a viewer knows or has seen at the end. Every section serves it."),
  hook: Text.describe("What the first 10–15 seconds show: the strongest picture or line, or one from each section."),
  sections: z.array(SectionSchema).min(1).describe("In the order they play."),
});
export type Episode = z.infer<typeof EpisodeSchema>;

export const SeriesInputSchema = z.strictObject({
  episodes: z.array(EpisodeSchema).min(1),
  unused: z.array(z.strictObject({ clips: z.array(z.string()).min(1), reason: Text })).default([]).describe("Clips no episode uses, and why (misfires, copies, nothing to tell)."),
});
export type SeriesInput = z.input<typeof SeriesInputSchema>;

/** series_plan.json */
export const SeriesPlanSchema = SeriesInputSchema.extend({ schema: z.literal("siftcut.series_plan"), version: z.literal(1) });
export type SeriesPlan = z.infer<typeof SeriesPlanSchema>;
