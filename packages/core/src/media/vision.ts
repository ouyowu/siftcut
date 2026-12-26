import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import type { Interval } from "./analyze.ts";

/**
 * Picture analysis from the per-frame metadata that `analyzeMedia` prints
 * (blurdetect, signalstats, scdet on a downscaled, frame-decimated copy), plus
 * scene splitting and contact sheets built from the thumbnails of that same decode.
 */

export interface FrameStat {
  /** Index of the sampled frame = index of its thumbnail file. */
  index: number;
  time: number;
  /** blurdetect: higher = blurrier. null on flat frames (no edges to measure). */
  blur: number | null;
  /** signalstats YAVG on 8-bit luma (limited range 16–235 for most footage). */
  luma: number | null;
  /** scdet score 0–100 against the previous sampled frame. */
  sceneScore: number | null;
}

const num = (s: string | undefined): number | null => {
  if (s === undefined || s === "") return null;
  const x = Number(s);
  return Number.isFinite(x) ? x : null;
};

/** Parse `metadata=mode=print` lines from ffmpeg's log. */
export function parseFrameMetadata(stderr: string): FrameStat[] {
  const frames: FrameStat[] = [];
  let cur: FrameStat | null = null;
  for (const line of stderr.split("\n")) {
    const f = /\] frame:(\d+)\s+pts:\S+\s+pts_time:(\S+)/.exec(line);
    if (f) {
      cur = { index: Number(f[1]), time: num(f[2]) ?? 0, blur: null, luma: null, sceneScore: null };
      frames.push(cur);
      continue;
    }
    const kv = /\] lavfi\.(blur|signalstats\.YAVG|scd\.score)=(\S*)/.exec(line);
    if (!kv || !cur) continue;
    if (kv[1] === "blur") cur.blur = num(kv[2]);
    else if (kv[1] === "signalstats.YAVG") cur.luma = num(kv[2]);
    else cur.sceneScore = num(kv[2]);
  }
  return frames;
}

export interface VisionSettings {
  blurThreshold: number;
  overexposedLuma: number;
  underexposedLuma: number;
  badFrameCoverage: number;
}

export interface VisionSummary {
  sampledFrames: number;
  blurMedian: number | null;
  lumaMedian: number | null;
  /** Share of measurable frames with blur >= blurThreshold. */
  blurryRatio: number;
  overexposedRatio: number;
  underexposedRatio: number;
}

/**
 * Nearly black: 8-bit luma below this, about a tenth of the way from black (16) to white (235). On 200 real travel
 * clips a dark room's lights-off moments measured 25–32, the darkest shots worth keeping 37 and more (a night street
 * 76). Used to keep such moments out of a montage unless nothing else fits; a fireworks shot can be this dark too.
 */
export const NEARLY_BLACK_LUMA = 35;
const NEARLY_BLACK_SEC = 1;

/** Runs of frames below NEARLY_BLACK_LUMA, from the first such frame to the next brighter one (or the end). */
export function darkStretches(frames: FrameStat[], durationSec: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i < frames.length; i++) {
    if (frames[i]!.luma === null || frames[i]!.luma! >= NEARLY_BLACK_LUMA) continue;
    const first = i;
    while (i + 1 < frames.length && frames[i + 1]!.luma !== null && frames[i + 1]!.luma! < NEARLY_BLACK_LUMA) i++;
    const end = frames[i + 1]?.time ?? durationSec;
    if (end - frames[first]!.time >= NEARLY_BLACK_SEC) out.push({ start: round3(frames[first]!.time), end: round3(end) });
  }
  return out;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function summarizeVision(frames: FrameStat[], s: VisionSettings): VisionSummary {
  const blurs = frames.flatMap((f) => (f.blur === null ? [] : [f.blur]));
  const lumas = frames.flatMap((f) => (f.luma === null ? [] : [f.luma]));
  const ratio = (xs: number[], pred: (x: number) => boolean) => (xs.length ? round3(xs.filter(pred).length / xs.length) : 0);
  const bm = median(blurs);
  const lm = median(lumas);
  return {
    sampledFrames: frames.length,
    blurMedian: bm === null ? null : round3(bm),
    lumaMedian: lm === null ? null : round3(lm),
    blurryRatio: ratio(blurs, (b) => b >= s.blurThreshold),
    overexposedRatio: ratio(lumas, (l) => l >= s.overexposedLuma),
    underexposedRatio: ratio(lumas, (l) => l <= s.underexposedLuma),
  };
}

/**
 * Split a clip at sampled frames whose scdet score reaches `threshold`.
 * Cuts closer than `minSceneSec` to the previous cut (or to either end) are ignored,
 * so a flash or a whip pan does not make one-frame scenes. Cut times are as precise
 * as the sampling rate (±1 sampled frame).
 */
export function detectScenes(frames: FrameStat[], durationSec: number, threshold: number, minSceneSec: number): Interval[] {
  const cuts: number[] = [];
  let last = 0;
  for (const f of frames) {
    if ((f.sceneScore ?? 0) < threshold) continue;
    if (f.time - last < minSceneSec || durationSec - f.time < minSceneSec) continue;
    cuts.push(f.time);
    last = f.time;
  }
  const bounds = [0, ...cuts, durationSec];
  return bounds.slice(0, -1).map((start, i) => ({ start: round3(start), end: round3(bounds[i + 1]!) }));
}

/** Seconds of scene per representative frame (1 frame below 2×, up to `max`). */
const SEC_PER_SCENE_FRAME = 4;

/**
 * Representative frames for one scene: the scene is split into k equal parts
 * (k = 1 … max by length) and each part contributes its sharpest frame.
 */
export function pickSceneFrames(frames: FrameStat[], scene: Interval, max: number): FrameStat[] {
  const inScene = frames.filter((f) => f.time >= scene.start && f.time < scene.end);
  if (!inScene.length) return [];
  const k = Math.max(1, Math.min(max, Math.floor((scene.end - scene.start) / SEC_PER_SCENE_FRAME), inScene.length));
  const picks: FrameStat[] = [];
  for (let p = 0; p < k; p++) {
    const part = inScene.slice(Math.floor((p * inScene.length) / k), Math.floor(((p + 1) * inScene.length) / k));
    const measurable = part.filter((f) => f.blur !== null);
    picks.push(
      measurable.length
        ? measurable.reduce((a, b) => (b.blur! < a.blur! ? b : a))
        : part[part.length >> 1]!, // flat frames: take the middle one
    );
  }
  return picks;
}

/** Evenly spaced subset of at most `max` items, always keeping the first and last. */
export function spread<T>(xs: T[], max: number): T[] {
  if (xs.length <= max) return xs;
  if (max <= 1) return xs.slice(0, max);
  return Array.from({ length: max }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (max - 1))]!);
}

/**
 * Tile `images` (in order) into one JPEG, `columns` wide. They must be the same size, unless `fit` is given: then each
 * is scaled into that box first, one at a time (ffmpeg restarts `tile` when the size changes mid-sequence).
 */
export async function buildContactSheet(images: string[], out: string, columns: number, tmpDir: string, tools: Pick<ToolPaths, "ffmpeg">, fit?: { width: number; height: number }) {
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  try {
    // tile reads a numbered sequence; copy the chosen thumbnails into one.
    const name = (i: number) => join(tmpDir, `${String(i).padStart(4, "0")}.jpg`);
    if (!fit) await Promise.all(images.map((img, i) => copyFile(img, name(i))));
    else
      for (let i = 0; i < images.length; i += 8)
        await Promise.all(images.slice(i, i + 8).map((img, k) => run(tools.ffmpeg, [
          "-hide_banner", "-nostats", "-v", "error", "-y", "-i", img,
          "-vf", `scale=${fit.width}:${fit.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${fit.width}:${fit.height}:(ow-iw)/2:(oh-ih)/2:color=0x202020`,
          "-q:v", "3", name(i + k),
        ])));
    const cols = Math.min(columns, images.length);
    const rows = Math.ceil(images.length / cols);
    await run(tools.ffmpeg, [
      "-hide_banner", "-nostats", "-v", "error", "-y",
      "-start_number", "0", "-i", join(tmpDir.replaceAll("%", "%%"), "%04d.jpg"),
      "-vf", `tile=${cols}x${rows}:padding=4:margin=4:color=0x202020`,
      "-frames:v", "1", "-q:v", "3", out,
    ]);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
