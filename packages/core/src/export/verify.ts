/**
 * A last look at preview.mp4 by machine: does it decode, has it the frames the timeline has, how loud is it, and one
 * sheet of stills from the places a cut most often goes wrong — the first frame, each side of the first cuts, the
 * middle of the longest held piece, and the end before it fades. Frames next to each other across a cut, as FredTalk's
 * delivery check and the seam sheets do, but few enough to look at in one glance.
 *
 * Stills picked by a machine do not replace watching and listening to the whole cut: they show that it rendered and
 * where to start looking, not that it plays well.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildContactSheet } from "../media/vision.ts";
import { fromSecondsFloat, parseRational, secondsToFrames, toNumber, type Rational } from "../time/rational.ts";
import type { ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import { measureLoudness, PEAK_DBTP, type Loudness } from "./loudness.ts";
import { grabFrames } from "./seams.ts";
import { END_FADE_SEC, type Timeline } from "./timeline.ts";

export const VERIFY_FILE = "verify-stills.jpg";
export const VERIFY_NOTE = "Stills picked by a machine do not replace watching and listening to the whole cut.";
export const VERIFY_NOTE_ZH = "机器挑的静帧不能代替把整条粗剪从头到尾看一遍、听一遍。";
/** Cuts shown, each with the frame before it and the frame after. */
const CUTS_SHOWN = 4;
const COLUMNS = 4;

/** What the stills are picked from: the cut's length and where its cuts are, in frames. */
export interface CutLayout {
  fps: Rational;
  frames: number;
  /** First frame of every piece but the first, ascending. */
  cuts: number[];
}

export const layoutOf = (t: Timeline): CutLayout => ({ fps: t.fps, frames: Number(t.duration), cuts: t.pieces.slice(1).map((p) => Number(p.offset)) });

export interface VerifyTile {
  label: string;
  frame: number;
  /** Seconds into the cut. */
  at: number;
}

/** The frames to show, in reading order. */
export function verifyTiles(l: CutLayout): VerifyTile[] {
  const last = Math.max(0, l.frames - 1);
  const fps = toNumber(l.fps);
  const tile = (label: string, frame: number): VerifyTile => {
    const f = Math.min(last, Math.max(0, Math.round(frame)));
    return { label, frame: f, at: Math.round((f / fps) * 1000) / 1000 };
  };
  const edges = [0, ...l.cuts, l.frames];
  const longest = edges.slice(1).reduce((best, end, i) => (end - edges[i]! > best.end - best.start ? { start: edges[i]!, end } : best), { start: 0, end: edges[1]! });
  // The cut fades to black over its last second (a quarter of a shorter one): the last frame with a full picture.
  const fade = Math.ceil(Math.min(END_FADE_SEC, l.frames / fps / 4) * fps);
  return [
    tile("first frame", 0),
    ...l.cuts.slice(0, CUTS_SHOWN).flatMap((c, i) => [tile(`cut ${i + 1}: last frame before`, c - 1), tile(`cut ${i + 1}: first frame after`, c)]),
    tile(`longest piece (${((longest.end - longest.start) / fps).toFixed(1)} s), its middle`, (longest.start + longest.end) / 2),
    tile("end, before the fade to black", l.frames - fade - 1),
  ];
}

export interface VerifyResult {
  /** The sheet; null when its frames could not be read. */
  file: string | null;
  tiles: VerifyTile[];
  /** Video frames that decoded. */
  frames: number;
  /** Frames the timeline has; null when only the file is known (`siftcut check` on an earlier export). */
  expectedFrames: number | null;
  /** What the decoder complained about; empty when nothing. */
  decodeErrors: string[];
  loudness: Loudness;
  /** It decoded without complaint, and has the timeline's frames (one either way). */
  ok: boolean;
}

/** Decodes every video frame of a file: how many there are, its frame rate, and what the decoder said. */
export async function decodeVideo(file: string, tools: Pick<ToolPaths, "ffprobe">): Promise<{ frames: number; fps: Rational | null; errors: string[] }> {
  const r = await run(tools.ffprobe, ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames,r_frame_rate", "-of", "json", file], { check: false });
  let stream: { nb_read_frames?: string; r_frame_rate?: string } | undefined;
  try {
    stream = (JSON.parse(r.stdout) as { streams?: (typeof stream)[] }).streams?.[0];
  } catch {
    stream = undefined;
  }
  return { frames: Number(stream?.nb_read_frames ?? 0), fps: parseRational(stream?.r_frame_rate ?? ""), errors: r.stderr.split("\n").map((l) => l.trim()).filter(Boolean) };
}

/**
 * Checks a rendered preview and writes the sheet of stills to `out`. `layout` null: an earlier export whose timeline
 * is not at hand, so the cuts come from `cutsAt` (seconds, as seams.json has them) and the length from the file.
 */
export async function verifyPreview(preview: string, layout: CutLayout | { cutsAt: number[] }, out: string, tools: Pick<ToolPaths, "ffmpeg" | "ffprobe">, loudness?: Loudness | null): Promise<VerifyResult> {
  const decoded = await decodeVideo(preview, tools);
  const known = "cuts" in layout;
  const fps = known ? layout.fps : decoded.fps;
  const l: CutLayout | null = known ? layout : fps && decoded.frames ? { fps, frames: decoded.frames, cuts: layout.cutsAt.map((s) => Number(secondsToFrames(fromSecondsFloat(s), fps))).filter((c) => c > 0 && c < decoded.frames) } : null;
  const tiles = l && decoded.frames ? verifyTiles({ ...l, frames: Math.min(l.frames, decoded.frames) }) : [];
  let file: string | null = null;
  if (tiles.length) {
    const tmp = await mkdtemp(join(dirname(out), ".verify-"));
    try {
      const wanted = [...new Set(tiles.map((x) => x.frame))].sort((a, b) => a - b);
      const got = await grabFrames(preview, wanted, join(tmp, "frames"), tools, 480);
      const fileOf = new Map(wanted.map((f, i) => [f, got[i]!]));
      if (got.every(Boolean)) {
        await buildContactSheet(tiles.map((x) => fileOf.get(x.frame)!), out, COLUMNS, join(tmp, "tiles"), tools, { width: 480, height: 270 });
        file = out;
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  const expectedFrames = known ? layout.frames : null;
  return {
    file,
    tiles,
    frames: decoded.frames,
    expectedFrames,
    decodeErrors: decoded.errors,
    loudness: loudness ?? (await measureLoudness(preview, tools)),
    ok: decoded.frames > 0 && !decoded.errors.length && (expectedFrames === null || Math.abs(decoded.frames - expectedFrames) <= 1),
  };
}

/** What the check found, a line each: for the console and decisions.md. */
export function verifyLines(v: VerifyResult, lang: "en" | "zh" = "en"): string[] {
  const l = v.loudness;
  if (lang === "zh") {
    const lufs = Number.isFinite(l.integrated) ? `${l.integrated.toFixed(1)} LUFS` : "太轻，量不出响度";
    const peak = l.truePeak === -Infinity ? "无声" : `${l.truePeak.toFixed(1)} dBTP${l.truePeak > PEAK_DBTP ? `（超过 ${PEAK_DBTP}，可能削波）` : ""}`;
    return [
      `解码：${v.decodeErrors.length ? `${v.decodeErrors.length} 处报错，第一处：${v.decodeErrors[0]}` : v.frames ? "每一帧都能解码" : "没有一帧能解码"}。`,
      `帧数：${v.frames}${v.expectedFrames === null ? "" : v.frames === v.expectedFrames ? "，和时间线一致" : `，时间线是 ${v.expectedFrames}${Math.abs(v.frames - v.expectedFrames) <= 1 ? "（差一帧是取整）" : "：两者不一致"}`}。`,
      `声音：${lufs}，真峰值 ${peak}。`,
    ];
  }
  const lufs = Number.isFinite(l.integrated) ? `${l.integrated.toFixed(1)} LUFS` : "too quiet to measure";
  const peak = l.truePeak === -Infinity ? "silent" : `${l.truePeak.toFixed(1)} dBTP${l.truePeak > PEAK_DBTP ? ` (over ${PEAK_DBTP}: it may clip)` : ""}`;
  return [
    `Decoding: ${v.decodeErrors.length ? `${v.decodeErrors.length} complaints, the first: ${v.decodeErrors[0]}` : v.frames ? "every video frame decoded" : "no video frame decoded"}.`,
    `Frames: ${v.frames}${v.expectedFrames === null ? "" : v.frames === v.expectedFrames ? ", as the timeline has" : `, the timeline has ${v.expectedFrames}${Math.abs(v.frames - v.expectedFrames) <= 1 ? " (one either way is rounding)" : ": they differ"}`}.`,
    `Sound: ${lufs}, true peak ${peak}.`,
  ];
}

/** The decisions.md section. */
export function verifySection(v: VerifyResult, clock: (sec: number) => string): string[] {
  return [
    "## Verify stills",
    "",
    v.file ? `\`${VERIFY_FILE}\`: ${v.tiles.length} frames of preview.mp4, ${COLUMNS} to a row, in this order:` : "The stills could not be read from preview.mp4.",
    "",
    ...(v.file ? [...v.tiles.map((x, i) => `${i + 1}. ${clock(x.at)} — ${x.label}`), ""] : []),
    ...verifyLines(v),
    "",
    `**${VERIFY_NOTE}** They show that it rendered and where to start looking.`,
    "",
  ];
}
