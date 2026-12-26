import { run } from "../util/exec.ts";
import type { ToolPaths } from "../tools.ts";

/** Speech level of a finished film: −16 LUFS, as the Concat cut of the Chiang Mai footage (REPORT-CONCAT-COMPARE). */
export const SPEECH_LUFS = -16;
/**
 * A song in a talking cut (under the teaser; BED_GAIN_DB lower under the lines): −17 LUFS, as Concat's teaser. Played
 * as mastered (often −8 LUFS) it was 12 LU over the speech and clipped (REPORT-3 §2.4). A montage plays its song as is.
 */
export const MUSIC_LUFS = -17;
/**
 * The place's own sound under the music, where nobody speaks (a segment's `ambient`): 10 LU below the music, as the
 * maintainer's underwater film has it (28 of its 33 shots; none of the four films of that trip has a silent one). Knocks
 * on the housing peak 20 dB over the water, so they are held down too.
 */
export const AMBIENT_LUFS = MUSIC_LUFS - 10;
export const AMBIENT_PEAK_DBTP = -12;
/** Highest true peak the gain may raise speech to, in dBTP. */
export const PEAK_DBTP = -1;
/**
 * The same where a song plays under the cut: its bed (−32 LUFS, peaks around −20.5 dBTP) adds to the speech. On EP2 a
 * line at −1.0 dBTP over a bed at −20.8 made −0.6 (REPORT-EP2-PEAK).
 */
export const PEAK_OVER_MUSIC_DBTP = -2;
const MAX_GAIN_DB = 12;

export interface Loudness {
  /** Integrated, gated (EBU R128), LUFS; NaN when too quiet or short to measure. */
  integrated: number;
  /** Highest true peak, dBTP (-Infinity for silence). */
  truePeak: number;
  /** Loudness range, LU. */
  range: number;
}

/** ffmpeg's EBU R128 meter over a file, or `from`–`to` seconds of it. */
export async function measureLoudness(file: string, tools: Pick<ToolPaths, "ffmpeg">, from?: number, to?: number): Promise<Loudness> {
  const part = from === undefined || to === undefined ? [] : ["-ss", from.toFixed(3), "-t", (to - from).toFixed(3)];
  const { stderr } = await run(tools.ffmpeg, ["-nostdin", "-hide_banner", ...part, "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], { check: false });
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const num = (re: RegExp) => {
    const m = re.exec(summary)?.[1];
    return m === "-inf" ? -Infinity : Number(m);
  };
  return { integrated: num(/I:\s+(-?[\d.]+) LUFS/), truePeak: num(/Peak:\s+(-?[\d.]+|-inf) dBFS/), range: num(/LRA:\s+(-?[\d.]+) LU/) };
}

/**
 * The gain (dB, in 0.5 dB steps) that brings the sound between `start` and `end` of a file to `target`, as
 * ffmpeg's EBU R128 meter measures it (integrated, gated, so pauses do not count), with its true peak at or under
 * `maxPeak`: the loudness step is 0 when within 1 dB already, or too quiet or short to measure; the peak cap is rounded
 * down and also lowers a clip that is near the target but peaks over it (EP1 / EP2 previews peaked at −0.8 to −0.5 dBTP).
 */
export async function speechGain(file: string, start: number, end: number, tools: Pick<ToolPaths, "ffmpeg">, target = SPEECH_LUFS, maxPeak = PEAK_DBTP): Promise<number> {
  const { integrated: loudness, truePeak: peak } = await measureLoudness(file, tools, start, end);
  if (!Number.isFinite(loudness) || loudness < -60) return 0;
  const toTarget = Math.round(Math.max(-MAX_GAIN_DB, Math.min(target - loudness, MAX_GAIN_DB)) * 2) / 2;
  const cap = Number.isFinite(peak) ? Math.floor((maxPeak - peak) * 2) / 2 : Infinity;
  return Math.max(-MAX_GAIN_DB, Math.min(Math.abs(toTarget) < 1 ? 0 : toTarget, cap)) + 0;
}
