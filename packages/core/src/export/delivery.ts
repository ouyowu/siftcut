/**
 * The delivery check in decisions.md: measured on the cut as laid out and rendered, not taken from the plan. How far
 * each cut meant to fall on a beat is from it (the plan puts them there; frames round them), and the loudness and true
 * peak of the preview. After lemo-opuscar's habit of checking a film by script before handing it over (its cue and
 * loudness checks); the rules here are SiftCut's own.
 */
import type { Song } from "../plan/schema.ts";
import { framesToSeconds, fromSecondsFloat, secondsToFrames, toNumber } from "../time/rational.ts";
import { PEAK_DBTP, type Loudness } from "./loudness.ts";
import type { Timeline } from "./timeline.ts";

export interface BeatOffset {
  /** 1-based, as in seams.json. */
  cut: number;
  /** Seconds into the cut. */
  at: number;
  /** Cut minus the nearest beat, in ms: positive = the cut comes after it. */
  offsetMs: number;
}

/**
 * The cuts that are meant to fall on a beat — every cut of a montage, a talking cut's teaser cuts (the songs played
 * at their own level; a bed, with a gainDb, is not cut to) — and how far each is from its song's nearest beat, where
 * the timeline plays it. Cuts where a song begins are left out: a song starts where its picture does.
 */
export function beatOffsets(t: Timeline, plan: { kind?: string; music?: Song[] }, beatsOf: (file: string) => readonly number[] | undefined): BeatOffset[] {
  const frames = (sec: number) => secondsToFrames(fromSecondsFloat(sec), t.fps);
  const sec = (f: bigint) => toNumber(framesToSeconds(f, t.fps));
  const songs = (plan.music ?? []).flatMap((s) => {
    if (plan.kind !== "montage" && s.gainDb !== undefined) return [];
    const played = t.music?.find((m) => m.path === s.file && m.at === frames(s.at));
    const beats = beatsOf(s.file);
    return played && beats?.length ? [{ played, beats }] : [];
  });
  const starts = new Set((t.music ?? []).map((m) => m.at));
  return t.pieces.slice(1).flatMap((p, i) => {
    if (starts.has(p.offset)) return [];
    const song = songs.find(({ played: m }) => p.offset > m.at && p.offset <= m.at + m.duration);
    if (!song) return [];
    const inSong = sec(song.played.start + p.offset - song.played.at);
    const beat = song.beats.reduce((a, b) => (Math.abs(b - inSong) < Math.abs(a - inSong) ? b : a));
    return [{ cut: i + 1, at: Math.round(sec(p.offset) * 1000) / 1000, offsetMs: Math.round((inSong - beat) * 1000) }];
  });
}

/**
 * Further than a frame plus a millisecond: not where the plan put it. The cut and the song's start are each rounded to
 * the nearest frame, so a cut on a beat can sit up to a frame from it.
 */
export const offBeatMs = (t: Pick<Timeline, "fps">) => Math.round(1000 * toNumber(framesToSeconds(1n, t.fps))) + 1;

/** The decisions.md section. `loudness`: the preview's, null when no preview was made. */
export function deliverySection(t: Timeline, beats: BeatOffset[], loudness: Loudness | null, clock: (sec: number) => string): string[] {
  const out = ["## Delivery check", ""];
  if (beats.length) {
    const sizes = beats.map((b) => Math.abs(b.offsetMs)).sort((a, b) => a - b);
    const limit = offBeatMs(t);
    const off = beats.filter((b) => Math.abs(b.offsetMs) > limit);
    out.push(`Cuts on the beat: ${beats.length}, ${sizes[Math.floor(sizes.length / 2)]} ms from the beat (median), at most ${sizes.at(-1)} ms (rounding to whole frames allows ${limit - 1} ms).`, "");
    if (off.length) out.push("| Cut | In the cut | From the beat |", "|---|---|---|", ...off.map((b) => `| ${b.cut} | ${clock(b.at)} | ${b.offsetMs > 0 ? "+" : ""}${b.offsetMs} ms |`), "");
  }
  if (loudness) {
    const lufs = Number.isFinite(loudness.integrated) ? `${loudness.integrated.toFixed(1)} LUFS` : "too quiet to measure";
    const peak = loudness.truePeak === -Infinity ? "silent" : `${loudness.truePeak.toFixed(1)} dBTP`;
    out.push(
      `Preview sound (EBU R128, after AAC): ${lufs}, loudness range ${Number.isFinite(loudness.range) ? `${loudness.range.toFixed(1)} LU` : "–"}, true peak ${peak}${loudness.truePeak > PEAK_DBTP ? `: over ${PEAK_DBTP} dBTP, it may clip on some players` : ""}.`,
      "Streaming sites turn films louder than about −14 LUFS down; YouTube does not turn quieter ones up. The final level is set in the editor.",
      "",
    );
  }
  return out.length > 2 ? out : [];
}
