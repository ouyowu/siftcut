import { hardwareDecode, type ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";

/**
 * Transcode a VFR clip to a constant-frame-rate proxy at `fps` (rational string,
 * e.g. "30000/1001"). Audio is resampled to stay locked to the new video timing.
 */
export async function makeCfrProxy(file: string, out: string, fps: string, tools: Pick<ToolPaths, "ffmpeg">, opts: { crf?: number; preset?: string } = {}) {
  await run(tools.ffmpeg, [
    "-hide_banner", "-nostats", "-v", "error", "-y", ...(await hardwareDecode(tools)), "-i", file,
    "-map", "0:v:0", "-map", "0:a?",
    "-vf", `fps=${fps}`, "-fps_mode", "cfr", "-r", fps,
    "-c:v", "libx264", "-preset", opts.preset ?? "fast", "-crf", String(opts.crf ?? 18), "-pix_fmt", "yuv420p",
    "-af", "aresample=async=1:first_pts=0", "-c:a", "aac", "-b:a", "192k",
    "-map_metadata", "0", "-movflags", "+faststart",
    out,
  ]);
}
