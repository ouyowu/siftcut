import { rejectLinkedOutput } from "../paths.ts";
import { existsSync } from "node:fs";
import { open, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { noopProgress, type ProgressHandler } from "../events.ts";
import type { Clip, Manifest } from "../manifest/schema.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { mapLimit, run } from "../util/exec.ts";
import { DJI_EVIDENCE, profileFromDji, profileFromDjiTag, readDjiMeta } from "./dji.ts";
import { getLook } from "./looks.ts";
import { getProfile } from "./profiles.ts";
import { ColorPlanSchema, type ColorClip, type ColorPlan } from "./schema.ts";

export const COLOR_PLAN_FILE = "color.json";

export interface StreamColor {
  range: "legal" | "full";
  transfer: string | null;
  primaries: string | null;
  camera: string | null;
  /** The colour mode a DJI camera wrote into the file's tags, as written. */
  djiGamma?: string | null;
}

/** Colour tags and camera name from ffprobe. */
export async function probeColor(file: string, tools: Pick<ToolPaths, "ffprobe">): Promise<StreamColor> {
  const r = await run(tools.ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_range,color_transfer,color_primaries:stream_tags:format_tags", "-of", "json", file]);
  const d = JSON.parse(r.stdout) as { streams?: Array<{ color_range?: string; color_transfer?: string; color_primaries?: string; tags?: Record<string, string> }>; format?: { tags?: Record<string, string> } };
  const s = d.streams?.[0] ?? {};
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...(d.format?.tags ?? {}), ...(s.tags ?? {}) })) tags[k.toLowerCase()] = v;
  const make = tags["com.apple.quicktime.make"] ?? tags.make ?? tags["com.android.manufacturer"] ?? null;
  const model = tags["com.apple.quicktime.model"] ?? tags.model ?? tags["com.android.model"] ?? null;
  const encoder = tags.encoder && /dji|gopro|insta360|sony|canon|panasonic|nikon|fujifilm/i.test(tags.encoder) ? tags.encoder : null;
  const camera = [make, model].filter(Boolean).join(" ") || encoder;
  const unknown = (v?: string) => (v && v !== "unknown" && v !== "unspecified" ? v : null);
  return { range: s.color_range === "pc" ? "full" : "legal", transfer: unknown(s.color_transfer), primaries: unknown(s.color_primaries), camera: camera || null, djiGamma: tags["com.dji.camera.colorgammasxs"] ?? null };
}

export interface SonyMeta {
  gamma: string | null;
  primaries: string | null;
  model: string | null;
}

const SONY_WINDOW = 4 * 1024 * 1024;

/** Sony writes NonRealTimeMeta XML into the MP4 and as a CxxxxM01.XML sidecar; it names the gamma and gamut. */
export async function readSonyMeta(file: string): Promise<SonyMeta | null> {
  const chunks: string[] = [];
  const stem = basename(file, extname(file));
  for (const side of [join(dirname(file), `${stem}M01.XML`), join(dirname(file), `${stem}M01.xml`)])
    if (existsSync(side)) chunks.push(await readFile(side, "latin1"));
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    for (const pos of size > 2 * SONY_WINDOW ? [0, size - SONY_WINDOW] : [0]) {
      const buf = Buffer.alloc(Math.min(SONY_WINDOW, size));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      chunks.push(buf.subarray(0, bytesRead).toString("latin1"));
    }
  } finally {
    await fh.close();
  }
  const text = chunks.join("\n");
  const pick = (re: RegExp) => re.exec(text)?.[1] ?? null;
  const gamma = pick(/CaptureGammaEquation"\s+value="([^"]+)"/) ?? pick(/name="CaptureGammaEquation"[^>]*value="([^"]+)"/);
  const primaries = pick(/CaptureColorPrimaries"\s+value="([^"]+)"/) ?? pick(/name="CaptureColorPrimaries"[^>]*value="([^"]+)"/);
  const model = pick(/<Device[^>]*modelName="([^"]+)"/);
  return gamma || primaries || model ? { gamma, primaries, model } : null;
}

/** Profile from what the file itself declares; null when it does not say. */
export function profileFromMetadata(stream: StreamColor, sony: SonyMeta | null): { profile: string; evidence: string } | null {
  const gamma = sony?.gamma?.toLowerCase() ?? "";
  const prim = sony?.primaries?.toLowerCase() ?? "";
  if (gamma.startsWith("s-log3")) {
    const cine = gamma.includes("cine") || prim.includes("cine");
    return { profile: cine ? "sony-slog3-sgamut3cine" : "sony-slog3-sgamut3", evidence: `Sony metadata: ${sony!.gamma}${sony!.primaries ? ` / ${sony!.primaries}` : ""}` };
  }
  if (gamma.startsWith("s-log2")) return { profile: "sony-slog2", evidence: `Sony metadata: ${sony!.gamma}` };
  if (gamma.includes("hlg") || stream.transfer === "arib-std-b67") return { profile: "hlg", evidence: sony?.gamma ? `Sony metadata: ${sony.gamma}` : "stream transfer: arib-std-b67 (HLG)" };
  if (stream.transfer === "smpte2084") return { profile: "pq", evidence: "stream transfer: smpte2084 (PQ / HDR10)" };
  if (gamma && /709|still|cine[1-4]|itu709/.test(gamma)) return { profile: "rec709", evidence: `Sony metadata: ${sony!.gamma}` };
  return null;
}

export interface Flatness {
  lowLuma: number;
  highLuma: number;
  saturation: number;
  /** Darkest and most colourful spot (1/128 of the width) in any of the frames. */
  darkest: number;
  maxSaturation: number;
}

/** Over a few sampled frames, 8-bit: median 10th/90th percentile luma and mean saturation, and the extremes. */
export async function measureFlatness(clip: Pick<Clip, "file" | "durationSec">, tools: Pick<ToolPaths, "ffmpeg">): Promise<Flatness | null> {
  const samples: Flatness[] = [];
  for (const at of [0.25, 0.5, 0.75]) {
    const r = await run(
      tools.ffmpeg,
      // Area averaging: noise and sharpening halos would otherwise set the darkest spot.
      ["-v", "error", "-ss", (clip.durationSec * at).toFixed(3), "-i", clip.file, "-frames:v", "1", "-vf", "scale=128:-2:flags=area,format=yuv420p,signalstats,metadata=print:file=-", "-f", "null", "-"],
      { check: false },
    );
    const get = (k: string) => Number(new RegExp(`lavfi\\.signalstats\\.${k}=(\\S+)`).exec(r.stdout)?.[1]);
    const s = { lowLuma: get("YLOW"), highLuma: get("YHIGH"), saturation: get("SATAVG"), darkest: get("YMIN"), maxSaturation: get("SATMAX") };
    if (Object.values(s).every(Number.isFinite)) samples.push(s);
  }
  if (!samples.length) return null;
  const med = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1]!;
  return {
    lowLuma: med(samples.map((s) => s.lowLuma)),
    highLuma: med(samples.map((s) => s.highLuma)),
    saturation: med(samples.map((s) => s.saturation)),
    darkest: Math.min(...samples.map((s) => s.darkest)),
    maxSaturation: Math.max(...samples.map((s) => s.maxSaturation)),
  };
}

/**
 * Log footage straight out of camera is flat: no deep blacks, no bright whites, washed-out colour. The published log
 * curves record black at 23.7 or higher (S-Log3, LogC3, D-Log: code 95 of 1023), so one spot darker than that in any
 * frame rules log out; Rec.709 black is 16. `minLowLuma`, `maxHighLuma` and `maxSaturation` alone marked 383 of 424
 * ordinary DJI and iPhone clips (2026-12-25). 36 of them still look like log on their own: see `cameraLooksLog`.
 */
export const LOG_LOOK_THRESHOLDS = { minLowLuma: 30, maxHighLuma: 215, maxSaturation: 30, minDarkest: 23, maxPeakSaturation: 50 };
export const looksLikeLog = (f: Flatness) =>
  f.lowLuma >= LOG_LOOK_THRESHOLDS.minLowLuma &&
  f.highLuma <= LOG_LOOK_THRESHOLDS.maxHighLuma &&
  f.saturation <= LOG_LOOK_THRESHOLDS.maxSaturation &&
  f.darkest >= LOG_LOOK_THRESHOLDS.minDarkest &&
  f.maxSaturation <= LOG_LOOK_THRESHOLDS.maxPeakSaturation;

/** A camera set to log records all its clips flat, so a few flat ones among ordinary ones are flat scenes, not log. */
export const cameraLooksLog = (looks: readonly boolean[]) => looks.filter(Boolean).length * 2 > looks.length;

export interface DetectOptions {
  look?: string;
  cameraRules?: Record<string, string>;
  clipRules?: Record<string, string>;
  officialLuts?: Record<string, string>;
  tools?: Partial<ToolPaths>;
  concurrency?: number;
  onProgress?: ProgressHandler;
  /** ISO timestamp, injectable for tests. */
  createdAt?: string;
}

export async function readColorPlan(path: string): Promise<ColorPlan> {
  return ColorPlanSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

/** A plan from before SiftCut read DJI's own metadata, with DJI clips it could not tell: worth detecting again. */
export const isBeforeDjiMeta = (plan: ColorPlan): boolean =>
  plan.clips.some((c) => !c.profile && /dji/i.test(c.camera ?? "") && !c.evidence.some((e) => e.startsWith(DJI_EVIDENCE)));

/** Detect each candidate clip's colour profile and write color.json (rules from a previous run are kept). */
export async function detectColor(manifestPath: string, o: DetectOptions = {}): Promise<{ plan: ColorPlan; path: string }> {
  const emit = o.onProgress ?? noopProgress;
  const tools = resolveToolPaths(o.tools);
  const manifest: Manifest = await readManifest(manifestPath);
  const out = join(manifestDir(manifestPath), COLOR_PLAN_FILE);
  rejectLinkedOutput(out);
  const prev = existsSync(out) ? await readColorPlan(out).catch(() => null) : null;
  const cameraRules = { ...(prev?.cameraRules ?? {}), ...(o.cameraRules ?? {}) };
  const clipRules = { ...(prev?.clipRules ?? {}), ...(o.clipRules ?? {}) };
  const officialLuts = { ...(prev?.officialLuts ?? {}), ...(o.officialLuts ?? {}) };
  for (const id of [...Object.values(cameraRules), ...Object.values(clipRules), ...Object.keys(officialLuts)]) getProfile(id);
  const look = getLook(o.look ?? prev?.look ?? "none").id;

  const clips = manifest.clips.filter((c) => c.status === "candidate" && c.video);
  emit({ type: "stage", stage: "color", message: `${clips.length} clips` });
  let done = 0;
  const measured = await mapLimit(clips, o.concurrency ?? 4, async (clip) => {
    const stream = await probeColor(clip.file, tools);
    const sony = await readSonyMeta(clip.file).catch(() => null);
    const flat = await measureFlatness(clip, tools);
    emit({ type: "progress", stage: "color", done: ++done, total: clips.length, item: clip.relPath });
    const dji = /dji/i.test(stream.camera ?? "") ? await readDjiMeta(clip.file, tools).catch(() => null) : null;
    return { clip, stream, camera: sony?.model ?? stream.camera, meta: profileFromMetadata(stream, sony) ?? profileFromDjiTag(stream.djiGamma ?? null) ?? (dji && profileFromDji(dji)), flat };
  });
  // Only clips whose file does not name its profile say what the camera was set to.
  const byCamera = new Map<string, boolean[]>();
  for (const m of measured) if (m.camera && m.flat && !m.meta) byCamera.set(m.camera, [...(byCamera.get(m.camera) ?? []), looksLikeLog(m.flat)]);

  const results = measured.map(({ clip, stream, camera, meta, flat }): ColorClip => {
    const flatLook = flat ? looksLikeLog(flat) : null;
    const flatScene = flatLook === true && !meta && camera !== null && !cameraLooksLog(byCamera.get(camera)!);
    // A flat picture does not outweigh a file that says it was not shot in log.
    const looksLog = flatScene || (flatLook && meta?.profile === "rec709") ? false : flatLook;
    const evidence: string[] = [];
    if (flat) evidence.push(`picture: shadows ${flat.lowLuma}, highlights ${flat.highLuma}, saturation ${flat.saturation.toFixed(1)}, darkest ${flat.darkest}, strongest colour ${flat.maxSaturation.toFixed(1)} (8-bit)${looksLog ? " — flat, looks like log" : ""}`);
    if (flatScene) evidence.push("flat, but most clips from this camera are not: taken as a flat scene, not log");
    const prevClip = prev?.clips.find((c) => c.clipId === clip.id);

    let profile: string | null = null;
    let source: ColorClip["source"] = "unknown";
    let confidence = 0;
    const clipRule = clipRules[clip.id] ?? clipRules[clip.relPath];
    const camRule = camera ? cameraRules[camera] : undefined;
    if (clipRule) [profile, source, confidence] = [clipRule, "clip-rule", 1];
    else if (meta) [profile, source, confidence] = [meta.profile, "metadata", 0.95];
    else if (camRule) [profile, source, confidence] = [camRule, "camera-rule", 0.9];
    else if (looksLog === false) [profile, source, confidence] = ["rec709", "default", 0.6];
    if (meta) evidence.unshift(meta.evidence);
    else if (/dji/i.test(camera ?? "")) evidence.unshift(`${DJI_EVIDENCE}: does not name the colour mode`);
    if (camRule && source === "camera-rule") evidence.unshift(`rule for camera ${camera}`);
    if (!profile && looksLog) evidence.push("looks like log but the file does not say which: set a rule for this camera");

    return {
      clipId: clip.id,
      relPath: clip.relPath,
      camera,
      range: stream.range,
      profile,
      source,
      confidence,
      looksLog,
      evidence,
      lut: prevClip?.profile === profile ? (prevClip?.lut ?? null) : null,
      preview: prevClip?.profile === profile ? (prevClip?.preview ?? null) : null,
    };
  });

  let plan = ColorPlanSchema.parse({
    schema: "siftcut.color",
    version: 1,
    createdAt: o.createdAt ?? new Date().toISOString(),
    look,
    cameraRules,
    clipRules,
    officialLuts,
    clips: results,
  });
  // Left alone when nothing changed: the review copies are made again when this file is newer than they are.
  if (prev && !o.createdAt && JSON.stringify({ ...prev, createdAt: "" }) === JSON.stringify({ ...plan, createdAt: "" })) plan = prev;
  else await writeFile(out, `${JSON.stringify(plan, null, 2)}\n`);
  emit({ type: "stage", stage: "done", message: out });
  return { plan, path: out };
}
