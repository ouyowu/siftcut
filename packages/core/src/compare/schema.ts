import { z } from "zod";

export const COMPARE_DIR = "compare";

export const ComparedShotSchema = z.strictObject({
  clipId: z.string(),
  file: z.string(),
  /** The planned stretch, in seconds of the clip. */
  start: z.number(),
  end: z.number(),
  /** A line (kept for what is said), a shot without speech, or B-roll over a line. */
  kind: z.enum(["line", "shot", "broll"]),
  /** Why SiftCut chose it. */
  reason: z.string(),
  /** same / shorter / longer / slipped (moved within its clip) = kept; "other part" = the film uses the clip, not this stretch. */
  outcome: z.enum(["same", "shorter", "longer", "slipped", "other part", "gone"]),
  keptSec: z.number().nonnegative(),
  /** The lessons it was chosen by. */
  lessons: z.array(z.string()).optional(),
  /** Index in `added` of what stands in its place. */
  replacedBy: z.number().int().nonnegative().optional(),
});
export type ComparedShot = z.infer<typeof ComparedShotSchema>;

export const AddedShotSchema = z.strictObject({
  /** null: not from this footage folder. */
  clipId: z.string().nullable(),
  file: z.string(),
  start: z.number(),
  end: z.number(),
  /** Seconds into the finished film. */
  at: z.number(),
  lane: z.number().int(),
  /** Why SiftCut had left the clip out; null when the cut used another stretch of it, or it is not of the folder. */
  leftOutBecause: z.string().nullable(),
});
export type AddedShot = z.infer<typeof AddedShotSchema>;

const Share = z.strictObject({ planned: z.number().int(), kept: z.number().int(), plannedSec: z.number(), keptSec: z.number() });

const Stayed = z.strictObject({ planned: z.number().int(), kept: z.number().int() });

/** compare/<film>.json: the rough cut against the film the editor made of it. */
export const ComparisonSchema = z.strictObject({
  schema: z.literal("siftcut.comparison"),
  version: z.literal(1),
  createdAt: z.string(),
  plan: z.string(),
  finished: z.string(),
  /** Kept of planned, per kind. A kind without any is absent. */
  retention: z.strictObject({ line: Share.optional(), shot: Share.optional(), broll: Share.optional() }),
  /** Kept shots that stand elsewhere in the order. */
  moved: z.number().int(),
  shots: z.array(ComparedShotSchema),
  added: z.array(AddedShotSchema),
  /** Per lesson the cut used: its shots that stayed, against all the shots it did not choose. */
  lessons: z.array(z.strictObject({ id: z.string(), chosen: Stayed, others: Stayed })).optional(),
  /** Compound, multicam and synced clips in the film, not read: what is inside counts as gone. */
  unread: z.array(z.strictObject({ name: z.string(), duration: z.number() })),
});
export type Comparison = z.infer<typeof ComparisonSchema>;
