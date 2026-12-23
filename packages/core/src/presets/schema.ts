import { z } from "zod";

/** UI text in the two languages SiftCut ships with. Prompts sent to the director LLM stay English. */
export const LocalizedSchema = z.object({ en: z.string().min(1), zh: z.string().min(1) });
export type Localized = z.infer<typeof LocalizedSchema>;
export type Lang = keyof Localized;

export const PresetCategory = z.enum(["talking-head", "short-form", "vlog", "prep"]);
export type PresetCategory = z.infer<typeof PresetCategory>;

/** Deterministic knobs the rule-based `plan` step reads; the prompt explains intent, these enforce it. */
export const Pacing = z.enum(["relaxed", "standard", "tight"]);
export type Pacing = z.infer<typeof Pacing>;

export const EditParamsSchema = z.object({
  pacing: Pacing,
  /** Longest pause left inside kept speech. */
  maxPauseSec: z.number().positive(),
  /** Handle added around each kept sentence (CLAUDE.md: 80–150 ms). */
  padSec: z.number().min(0.08).max(0.15),
  /** Drop sentences that `transcribe` flagged as NG retakes. */
  dropRetakes: z.boolean(),
  /** Keep "um / uh / you know" style fillers instead of cutting them. */
  keepFillers: z.boolean(),
  /** story = director decides; time/filename = keep shooting order. */
  order: z.enum(["story", "time", "filename"]),
  /** null = no length target. */
  targetDurationSec: z.number().positive().nullable(),
  aspect: z.enum(["16:9", "9:16", "1:1"]),
});
export type EditParams = z.infer<typeof EditParamsSchema>;

/** Fields that write straight into EditParams instead of (or as well as) the prompt. */
export const ParamBinding = z.enum(["pacing", "targetDurationSec", "aspect", "order"]);
export type ParamBinding = z.infer<typeof ParamBinding>;

export const FieldOptionSchema = z.object({
  value: z.string().min(1),
  label: LocalizedSchema,
  /** English phrase inserted into the prompt; defaults to label.en. */
  prompt: z.string().optional(),
});

export const PresetFieldSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-zA-Z0-9]*$/, "camelCase key"),
    label: LocalizedSchema,
    help: LocalizedSchema.optional(),
    placeholder: LocalizedSchema.optional(),
    type: z.enum(["text", "longtext", "select"]),
    required: z.boolean(),
    options: z.array(FieldOptionSchema).min(2).optional(),
    default: z.string().optional(),
    bindsTo: ParamBinding.optional(),
    /** Names (a product, people, an event): `brief` suggests them for `transcribe --vocab`. Not given to whisper on its own. */
    vocabulary: z.boolean().optional(),
  })
  .superRefine((f, ctx) => {
    if (f.type === "select" && !f.options) ctx.addIssue({ code: "custom", message: `select field ${f.key} needs options` });
    if (f.type !== "select" && f.options) ctx.addIssue({ code: "custom", message: `only select fields take options (${f.key})` });
    if (f.default !== undefined && f.options && !f.options.some((o) => o.value === f.default))
      ctx.addIssue({ code: "custom", message: `default of ${f.key} is not one of its options` });
    if (f.required && f.default !== undefined) ctx.addIssue({ code: "custom", message: `required field ${f.key} must not have a default` });
  });
export type PresetField = z.infer<typeof PresetFieldSchema>;

export const PresetSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  category: PresetCategory,
  name: LocalizedSchema,
  summary: LocalizedSchema,
  /** What the footage looks like when this preset fits; shown when choosing. */
  goodFor: LocalizedSchema,
  /**
   * ready   = everything the prompt relies on exists today (transcript-driven).
   * partial = works, but part of the job needs visual analysis that SiftCut does not do yet;
   *           those clips are left for human review instead of being judged by look.
   */
  availability: z.enum(["ready", "partial"]),
  availabilityNote: LocalizedSchema.optional(),
  fields: z.array(PresetFieldSchema).min(1),
  defaults: EditParamsSchema.partial(),
  /** English instructions for the director. `{{key}}` inserts a field; `{{#key}}…{{/key}}` only renders when it is filled. */
  prompt: z.string().min(1),
});
export type Preset = z.infer<typeof PresetSchema>;

export const AnswersSchema = z.record(z.string(), z.string());
export type Answers = z.infer<typeof AnswersSchema>;

/** How a finished film is cut (presets/rhythm.ts); a montage takes its shot lengths from `shotSec`. */
export const FilmRhythmSchema = z.object({
  shots: z.number().int(),
  dissolves: z.number().int(),
  shotSec: z.object({ p25: z.number(), median: z.number(), p75: z.number() }),
  /** Against the film's own music: the share of cuts on a beat, and what chance alone would give. For information. */
  beats: z.object({ bpm: z.number(), onBeat: z.number(), chance: z.number(), cutToMusic: z.boolean(), perShot: z.number() }).nullable(),
});
export type FilmRhythm = z.infer<typeof FilmRhythmSchema>;

/** What `brief --like` measured in a film the user already cut (presets/like.ts). */
export const FilmPacingSchema = z.object({
  file: z.string(),
  durationSec: z.number(),
  pauses: z.object({ count: z.number().int(), medianSec: z.number(), p90Sec: z.number() }).nullable(),
  shots: z.object({ count: z.number().int(), medianSec: z.number() }).nullable(),
  /** Absent in briefs written before 2026-12-23. */
  rhythm: FilmRhythmSchema.nullish(),
  notes: z.array(z.string()),
});
export type FilmPacing = z.infer<typeof FilmPacingSchema>;

/** edit_brief.json: the user's choice of preset + answers, resolved into params and the director prompt. */
export const EditBriefSchema = z.object({
  schema: z.literal("siftcut.edit_brief"),
  version: z.literal(1),
  createdAt: z.string(),
  presetId: z.string(),
  answers: AnswersSchema,
  params: EditParamsSchema,
  prompt: z.string(),
  /** Set by `brief --like`: params.maxPauseSec and the prompt's rhythm come from this film. */
  like: FilmPacingSchema.optional(),
});
export type EditBrief = z.infer<typeof EditBriefSchema>;
