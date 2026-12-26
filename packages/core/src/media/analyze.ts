import { basename, dirname, join } from "node:path";
import { hardwareDecode, type ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import { MOTION_FPS, MOTION_SIZE } from "./shake.ts";
import { parseFrameMetadata, type FrameStat } from "./vision.ts";

export interface Interval {
  start: number;
  end: number;
}

export interface AnalyzeOptions {
  /** Write 16 kHz mono PCM WAV here (skipped when the clip has no audio). Silence is measured from it afterwards. */
  wavPath?: string;
  hasAudio: boolean;
  hasVideo: boolean;
  durationSec: number;
  blackPixelThreshold: number; // 0..1, blackdetect pix_th
  minBlackSec: number;
  /** Frames per second sampled for all picture analysis; low values keep 4K cheap. */
  sampleFps: number;
  /** Long side, in pixels, of the frames blur/exposure/scenes are measured on. */
  analysisSize: number;
  /** One JPEG per sampled frame is written here as %06d.jpg (number = FrameStat.index). */
  thumbDir?: string;
  /** Long side of those thumbnails, in pixels. */
  thumbSize: number;
  /**
   * .cube LUT that turns HDR footage (HLG/PQ) into display Rec.709, so blur, exposure and black frames are
   * judged on the picture a viewer will see. Thumbnails are written after it too; scenes are found before it.
   */
  lutFile?: string;
  /** With thumbDir: the frames for the shake measurement (`shake.ts`) are written here, raw grey. */
  motionFile?: string;
}

export interface AnalyzeResult {
  blackSegments: Interval[];
  /** Per sampled frame: blur, luma, scene-change score. Empty without video. */
  frames: FrameStat[];
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function parseBlack(stderr: string): Interval[] {
  return [...stderr.matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g)].map((m) => ({ start: round3(Number(m[1])), end: round3(Number(m[2])) }));
}

const fit = (size: number) => `scale=${size}:${size}:force_original_aspect_ratio=decrease:force_divisible_by=2`;

/**
 * One decode pass per clip: extract the transcription WAV, and on a downscaled,
 * frame-decimated copy of the video measure blur, luma, scene changes and black
 * frames while writing a thumbnail of every sampled frame. Never re-encodes the picture.
 */
export async function analyzeMedia(file: string, tools: Pick<ToolPaths, "ffmpeg">, o: AnalyzeOptions): Promise<AnalyzeResult> {
  const args = ["-hide_banner", "-nostats", "-y", ...(o.hasVideo ? await hardwareDecode(tools) : []), "-i", file];
  if (o.hasAudio && o.wavPath) args.push("-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", o.wavPath);
  if (o.hasVideo) {
    const chain = [
      `fps=${o.sampleFps}`, fit(o.analysisSize),
      // Scenes are found on the picture as recorded, so they do not depend on the colour conversion. The pixel
      // format is pinned: lut3d needs RGB, and ffmpeg would otherwise convert before scdet and change its scores.
      o.lutFile ? "format=yuv420p10le" : "format=yuv420p", "scdet",
      // Passed by bare file name with cwd = its directory, so the path never needs filtergraph escaping.
      ...(o.lutFile ? [`lut3d=file=${basename(o.lutFile)}`, "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709"] : []),
      "format=yuv420p", // 8-bit luma, also for 10-bit sources
      "blurdetect", "signalstats",
      `blackdetect=d=${o.minBlackSec}:pix_th=${o.blackPixelThreshold}`,
      "metadata=mode=print",
    ];
    if (o.thumbDir) {
      const motion = `fps=${MOTION_FPS},scale=${MOTION_SIZE}:${MOTION_SIZE},format=gray`;
      args.push("-filter_complex", o.motionFile ? `[0:v:0]split[p][m];[p]${[...chain, fit(o.thumbSize)].join(",")}[thumbs];[m]${motion}[motion]` : `[0:v:0]${[...chain, fit(o.thumbSize)].join(",")}[thumbs]`);
      args.push("-map", "[thumbs]", "-q:v", "4", "-start_number", "0", join(o.thumbDir.replaceAll("%", "%%"), "%06d.jpg"));
      if (o.motionFile) args.push("-map", "[motion]", "-f", "rawvideo", o.motionFile);
    } else {
      args.push("-map", "0:v:0", "-an", "-vf", chain.join(","), "-f", "null", "-");
    }
  }
  if (args.length === 5) return { blackSegments: [], frames: [] };
  const r = await run(tools.ffmpeg, args, { cwd: o.lutFile ? dirname(o.lutFile) : undefined });
  const blackSegments = parseBlack(r.stderr);
  // blackdetect only closes a segment when a non-black frame follows; extend one reaching EOF.
  const last = blackSegments.at(-1);
  if (last && Number.isFinite(o.durationSec) && o.durationSec - last.end < 1 / o.sampleFps + 0.05) last.end = round3(o.durationSec);
  return { blackSegments, frames: o.hasVideo ? parseFrameMetadata(r.stderr) : [] };
}

export const totalLength = (xs: Interval[]) => xs.reduce((s, x) => s + Math.max(0, x.end - x.start), 0);
