import { z } from "zod";

export const IntervalSchema = z.object({ start: z.number().nonnegative(), end: z.number().nonnegative() });

export const RejectReason = z.enum(["misfire", "black", "no_video"]);
export type RejectReason = z.infer<typeof RejectReason>;

export const ClipSchema = z.object({
  id: z.string().min(1).regex(/^[^/\\]+$/, "Clip ID cannot contain a path separator. Scan the footage again."),
  file: z.string(), // absolute path to the original
  relPath: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  mtimeMs: z.number().int(),
  durationSec: z.number().nonnegative(),
  container: z.string(),
  video: z
    .object({
      codec: z.string(),
      width: z.number().int(),
      height: z.number().int(),
      rFrameRate: z.string(),
      avgFrameRate: z.string(),
      nominalFps: z.string(), // rational string, e.g. "30000/1001"
      vfr: z.boolean(),
      vfrEvidence: z.array(z.string()),
      timecode: z.string().nullable(),
      rotation: z.number(),
    })
    .nullable(),
  audio: z.object({ codec: z.string(), sampleRate: z.number().int(), channels: z.number().int() }).nullable(),
  creationTime: z.object({
    value: z.string().nullable(),
    valid: z.boolean(),
    source: z.string().nullable(),
    issue: z.enum(["missing", "unparseable", "implausible"]).optional(),
  }),
  /** 16 kHz mono WAV for transcription, relative to the manifest's directory. */
  audioWav: z.string().nullable(),
  /** CFR proxy made by --fix-vfr; downstream steps should use it instead of `file`. */
  proxy: z.object({ file: z.string(), fps: z.string() }).nullable(),
  /** transcripts/<id>.json written by `transcribe`, relative to the manifest's directory. */
  transcript: z.string().nullable().default(null),
  silences: z.array(IntervalSchema),
  blackSegments: z.array(IntervalSchema),
  /** 0–1 scores (1 = good); null when the clip has no such stream or nothing was measurable. */
  quality: z.object({
    /** Share of sampled frames below `blurThreshold`. */
    sharpness: z.number().min(0).max(1).nullable(),
    /** Share of sampled frames neither over- nor underexposed. */
    exposure: z.number().min(0).max(1).nullable(),
    /**
     * Loud level (95th pct) minus noise floor (10th pct), 40 dB or more = 1. Meant for comparing takes of speech;
     * steady sound without pauses (music, wind, a test tone) scores low because loud and floor coincide.
     */
    audio: z.number().min(0).max(1).nullable(),
  }),
  /** The raw measurements behind `quality`, `flags` and `silences`, so a human can check them against the settings. */
  measures: z.object({
    video: z
      .object({
        sampledFrames: z.number().int(),
        /** HDR transfer the frames were converted from (to display Rec.709) before measuring; null = measured as recorded. */
        toneMappedFrom: z.enum(["hlg", "pq"]).nullable(),
        /** Conversion used for that (`HdrMethod`); HDR clips measured with another one are re-scanned. */
        toneMapMethod: z.string().nullable().default(null),
        blurMedian: z.number().nullable(),
        lumaMedian: z.number().nullable(),
        blurryRatio: z.number(),
        overexposedRatio: z.number(),
        underexposedRatio: z.number(),
        /** Nearly black stretches (luma below NEARLY_BLACK_LUMA for a second or more), in seconds. */
        dark: z.array(IntervalSchema).default([]),
        /** Camera shake per second of the clip (`media/shake.ts`: % of the frame per 1/30 s; above 0.35 very shaky). */
        shake: z.array(z.number()).default([]),
      })
      .nullable(),
    audio: z.object({ noiseFloorDb: z.number(), loudDb: z.number(), silenceThresholdDb: z.number() }).nullable(),
  }),
  /** Scene-change splits; each with 1–3 representative frames (sharpest per part), relative to the manifest's directory. */
  scenes: z.array(IntervalSchema.extend({ frames: z.array(z.object({ time: z.number(), file: z.string() })), shake: z.number().nullable().default(null) })),
  /**
   * One image per clip: representative frames in time order, `columns` per row.
   * `times[i]` is the time of tile i (the tiles carry no burnt-in timestamps).
   */
  contactSheet: z.object({ file: z.string(), columns: z.number().int().positive(), times: z.array(z.number()) }).nullable(),
  flags: z.object({
    misfire: z.boolean(),
    black: z.boolean(),
    longSilence: z.boolean(),
    mostlySilent: z.boolean(),
    noAudio: z.boolean(),
    vfr: z.boolean(),
    /** Hints only, never a reason to reject: the clip may still hold the one shot that matters. */
    blurry: z.boolean(),
    overexposed: z.boolean(),
    underexposed: z.boolean(),
  }),
  status: z.enum(["candidate", "rejected"]),
  rejectReasons: z.array(RejectReason),
});
export type Clip = z.infer<typeof ClipSchema>;

export const ScanSettingsSchema = z.object({
  minClipSec: z.number(),
  /** dBFS, or "auto": the clip's noise floor + silenceMarginDb, clamped to [silenceThresholdMinDb, silenceThresholdMaxDb]. */
  silenceThresholdDb: z.union([z.number(), z.literal("auto")]),
  silenceMarginDb: z.number(),
  silenceThresholdMinDb: z.number(),
  silenceThresholdMaxDb: z.number(),
  minSilenceSec: z.number(),
  longSilenceSec: z.number(),
  blackCoverage: z.number(),
  silentCoverage: z.number(),
  blackPixelThreshold: z.number(),
  /** Frames per second sampled for blur, exposure, scenes, black frames and thumbnails. */
  videoSampleFps: z.number(),
  /** Long side in pixels of the frames that are measured (keeps blur values comparable across resolutions). */
  analysisSize: z.number().int(),
  /** blurdetect value at or above which a frame counts as blurry. */
  blurThreshold: z.number(),
  /** Mean 8-bit luma at or above / at or below which a frame counts as over- / underexposed. */
  overexposedLuma: z.number(),
  underexposedLuma: z.number(),
  /** Share of sampled frames that must be blurry / over- / underexposed to flag the clip. */
  badFrameCoverage: z.number(),
  /** scdet score (0–100) at or above which a sampled frame starts a new scene. */
  sceneThreshold: z.number(),
  minSceneSec: z.number(),
  maxFramesPerScene: z.number().int().positive(),
  contactSheetColumns: z.number().int().positive(),
  contactSheetMaxFrames: z.number().int().positive(),
  /** Long side in pixels of each contact-sheet tile. */
  thumbSize: z.number().int(),
});
export type ScanSettings = z.infer<typeof ScanSettingsSchema>;

export const ManifestSchema = z.object({
  schema: z.literal("siftcut.manifest"),
  version: z.literal(1),
  /** `ANALYSIS_VERSION` of the scan that made this; clips from another version are analyzed again. */
  analysisVersion: z.number().int().default(1),
  createdAt: z.string(),
  footageDir: z.string(),
  settings: ScanSettingsSchema,
  clips: z.array(ClipSchema),
  warnings: z.array(z.object({ code: z.string(), message: z.string(), clip: z.string().optional() })),
});
export type Manifest = z.infer<typeof ManifestSchema>;
