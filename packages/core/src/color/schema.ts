import { z } from "zod";

export const ColorClipSchema = z.object({
  clipId: z.string(),
  relPath: z.string(),
  /** Camera make + model when the file says so. */
  camera: z.string().nullable(),
  range: z.enum(["legal", "full"]),
  /** Input profile id, or null when SiftCut cannot tell (the user must choose). */
  profile: z.string().nullable(),
  /** How the profile was chosen, strongest first. */
  source: z.enum(["clip-rule", "metadata", "camera-rule", "default", "unknown"]),
  confidence: z.number().min(0).max(1),
  /** Flat, low-contrast picture that looks like log (a hint, never decides the profile alone). */
  looksLog: z.boolean().nullable(),
  evidence: z.array(z.string()),
  /** LUT written by `color apply`, relative to the manifest's directory. */
  lut: z.string().nullable().default(null),
  preview: z.string().nullable().default(null),
});
export type ColorClip = z.infer<typeof ColorClipSchema>;

/** color.json, next to manifest.json. Rules persist across runs; clips are re-detected each time. */
export const ColorPlanSchema = z.object({
  schema: z.literal("siftcut.color"),
  version: z.literal(1),
  createdAt: z.string(),
  look: z.string(),
  /** camera name → profile id ("ILCE-7SM3" → "sony-slog3-sgamut3cine"). */
  cameraRules: z.record(z.string(), z.string()),
  /** clip id or relative path → profile id. Strongest rule. */
  clipRules: z.record(z.string(), z.string()),
  /** For profiles without a published formula: profile id → path of the manufacturer's .cube. */
  officialLuts: z.record(z.string(), z.string()),
  clips: z.array(ColorClipSchema),
});
export type ColorPlan = z.infer<typeof ColorPlanSchema>;
