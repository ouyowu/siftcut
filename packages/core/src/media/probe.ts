import type { ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import { parseRational, rat, toNumber, toString, type Rational } from "../time/rational.ts";

export interface ProbeInfo {
  durationSec: number;
  formatName: string;
  formatTags: Record<string, string>;
  video: {
    durationSec?: number;
    codec: string;
    width: number;
    height: number;
    rFrameRate: string; // as reported, e.g. "30000/1001"
    avgFrameRate: string;
    nominalFps: string; // rate we treat the clip as having (rational string)
    vfr: boolean;
    vfrEvidence: string[];
    timecode: string | null;
    rotation: number;
    /** ffprobe color_transfer ("arib-std-b67" = HLG, "smpte2084" = PQ), null when untagged. */
    colorTransfer: string | null;
    colorRange: "legal" | "full";
    tags: Record<string, string>;
  } | null;
  audio: { codec: string; sampleRate: number; channels: number; tags: Record<string, string> } | null;
}

interface RawStream {
  duration?: string;
  codec_type: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  color_transfer?: string;
  color_range?: string;
  sample_rate?: string;
  channels?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
  disposition?: { attached_pic?: number };
}

const STANDARD_RATES: Rational[] = [
  rat(24000, 1001), rat(24), rat(25), rat(30000, 1001), rat(30), rat(50), rat(60000, 1001), rat(60), rat(120000, 1001), rat(120),
];

/** Snap a measured frame rate (e.g. 29.83 from a VFR phone clip) to the nearest broadcast rate. */
export function nearestStandardRate(fps: number): Rational {
  let best = STANDARD_RATES[0]!;
  for (const r of STANDARD_RATES) if (Math.abs(toNumber(r) - fps) < Math.abs(toNumber(best) - fps)) best = r;
  return best;
}

/**
 * Decide VFR from packet timestamps (sorted, so B-frame reordering doesn't matter).
 * VFR when more than 2% of frame intervals deviate >25% from the median interval.
 */
export function detectVfrFromPts(pts: number[]): { vfr: boolean; irregularRatio: number } {
  const sorted = pts.filter(Number.isFinite).sort((a, b) => a - b);
  const deltas: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i]! - sorted[i - 1]!;
    if (d > 1e-6) deltas.push(d);
  }
  if (deltas.length < 10) return { vfr: false, irregularRatio: 0 };
  const median = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)]!;
  const irregular = deltas.filter((d) => d > median * 1.25 || d < median * 0.75).length;
  const irregularRatio = irregular / deltas.length;
  return { vfr: irregularRatio > 0.02, irregularRatio };
}

export async function probeMedia(file: string, tools: Pick<ToolPaths, "ffprobe">): Promise<ProbeInfo> {
  const r = await run(tools.ffprobe, ["-v", "error", "-show_format", "-show_streams", "-of", "json", file]);
  const data = JSON.parse(r.stdout) as { streams?: RawStream[]; format?: { duration?: string; format_name?: string; tags?: Record<string, string> } };
  const streams = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const durationSec = Number(data.format?.duration ?? NaN);

  let video: ProbeInfo["video"] = null;
  if (v) {
    const rRate = parseRational(v.r_frame_rate ?? "") ?? rat(0);
    const avgRate = parseRational(v.avg_frame_rate ?? "") ?? rRate;
    const rNum = toNumber(rRate);
    const avgNum = toNumber(avgRate);
    const evidence: string[] = [];
    if (rNum > 0 && avgNum > 0 && Math.abs(rNum - avgNum) / rNum > 0.01) {
      evidence.push(`r_frame_rate ${toString(rRate)} != avg_frame_rate ${toString(avgRate)}`);
    }
    // Cheap timestamp check: reads packets only, no decoding.
    const pk = await run(tools.ffprobe, ["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#600", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { check: false });
    const pts = pk.stdout.split("\n").map((l) => Number(l.split(",")[0])).filter((x) => !Number.isNaN(x));
    const jitter = detectVfrFromPts(pts);
    if (jitter.vfr) evidence.push(`${(jitter.irregularRatio * 100).toFixed(1)}% irregular frame intervals`);

    // Nominal rate: trust r_frame_rate when the clip is CFR and the value is sane, or when a VFR
    // phone clip still reports a standard rate (the usual case: "30/1" with a lower average).
    // Otherwise snap the measured average to the nearest standard rate.
    const sane = rNum > 0 && rNum <= 240;
    const isStandard = STANDARD_RATES.some((s) => toNumber(s) === rNum);
    const vfr = evidence.length > 0;
    const nominal = sane && (!vfr || isStandard) ? rRate : nearestStandardRate(avgNum > 0 ? avgNum : rNum);

    const rotation = v.side_data_list?.find((s) => typeof s.rotation === "number")?.rotation ?? Number(v.tags?.rotate ?? 0);
    video = {
      ...(Number(v.duration) > 0 && { durationSec: Number(v.duration) }),
      codec: v.codec_name ?? "unknown",
      width: v.width ?? 0,
      height: v.height ?? 0,
      rFrameRate: toString(rRate),
      avgFrameRate: toString(avgRate),
      nominalFps: toString(nominal),
      vfr,
      vfrEvidence: evidence,
      timecode: v.tags?.timecode ?? data.format?.tags?.timecode ?? null,
      rotation,
      colorTransfer: v.color_transfer && v.color_transfer !== "unknown" ? v.color_transfer : null,
      colorRange: v.color_range === "pc" ? "full" : "legal",
      tags: v.tags ?? {},
    };
  }

  return {
    durationSec,
    formatName: data.format?.format_name ?? "unknown",
    formatTags: data.format?.tags ?? {},
    video,
    audio: a ? { codec: a.codec_name ?? "unknown", sampleRate: Number(a.sample_rate ?? 0), channels: a.channels ?? 0, tags: a.tags ?? {} } : null,
  };
}
