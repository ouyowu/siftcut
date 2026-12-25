import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { hardwareDecode, type ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import type { FilmRhythm } from "./schema.ts";

/**
 * The cutting rhythm of a finished film (`--like`): where its picture changes, how long its shots last, and whether it
 * is cut to its music. Every frame is looked at (scan's 2 frames a second miss short shots).
 *
 * Read for this: rea-video (JuneYaooo, Apache-2.0, Python/OpenCV), whose cut test against the frames around and whose
 * dissolve test ("the middle frame is a blend of the frames either side") are the ideas used here, written anew on
 * ffmpeg's scdet and small grey frames; not used directly, as SiftCut ships no Python. Its share of cuts on the beat
 * set against chance is used too.
 */
const [W, H] = [64, 36];
/** A scdet score this high is a cut whatever is around it; from WEAK on, when it stands out from the frames near it. */
const CUT = 10;
const WEAK = 5;
const STANDS_OUT = 4;
const NEAR_SEC = 0.25;
/** A cut and its echo in the next frame, or a flash, are one change. */
const MIN_SHOT = 0.12;
const MIN_SHOTS = 8;
/** A cut this close to a beat is on it. */
const ON_BEAT_SEC = 0.07;

const r2 = (x: number) => Math.round(x * 100) / 100;
export function quantile(xs: readonly number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))]!;
}

/**
 * Hard cuts from the per-frame scdet scores: the time of each first frame after a cut. A score is how much more this
 * frame changed than the one before, so a cut straight out of a picture already changing wildly is missed.
 */
export function hardCuts(frames: readonly { time: number; score: number }[]): number[] {
  const cuts: number[] = [];
  frames.forEach((f, i) => {
    if (f.score < WEAK) return;
    let around = 0;
    for (const step of [-1, 1])
      for (let j = i + step; frames[j] && Math.abs(frames[j]!.time - f.time) <= NEAR_SEC; j += step) around = Math.max(around, frames[j]!.score);
    if (f.score < around || (f.score < CUT && f.score < STANDS_OUT * around)) return;
    if (cuts.length && f.time - cuts.at(-1)! < MIN_SHOT) return;
    cuts.push(f.time);
  });
  return cuts;
}

/**
 * Dissolves: a frame that is a blend of the frames `k` before and after it, which show different pictures. A camera
 * move is no blend; the same picture getting brighter is one, so pictures that look alike apart from their brightness
 * do not count. On SiftCut's own montages (scripts/rhythm-check.ts) all 148 hard cuts were found, but 4 of 8 dissolves:
 * over moving pictures the middle is no clean blend, so the count is a lower limit.
 * `grey`: W × H bytes a frame. Returns the middle of each.
 */
export function dissolves(grey: Uint8Array, times: readonly number[], cuts: readonly number[], size = W * H): number[] {
  const n = Math.min(times.length, Math.floor(grey.length / size));
  if (n < 3) return [];
  const step = (times[n - 1]! - times[0]!) / (n - 1);
  const spans = [...new Set([0.12, 0.2, 0.3, 0.45].map((s) => Math.max(2, Math.round(s / step))))];
  const hits: { time: number; rest: number }[] = [];
  let next = 0;
  for (let i = spans[0]!; i < n; i++) {
    while (next < cuts.length && cuts[next]! < times[i]! - 0.5) next++;
    for (const k of spans) {
      if (i - k < 0 || i + k >= n) continue;
      const [from, to] = [times[i - k]!, times[i + k]!];
      if (cuts.slice(next, next + 8).some((c) => c > from && c <= to)) continue;
      let [dd, md, abs, a1, b1, aa, bb, ab] = [0, 0, 0, 0, 0, 0, 0, 0];
      for (let p = 0; p < size; p++) {
        const a = grey[(i - k) * size + p]!;
        const b = grey[(i + k) * size + p]!;
        const d = b - a;
        dd += d * d; md += (grey[i * size + p]! - a) * d; abs += Math.abs(d);
        a1 += a; b1 += b; aa += a * a; bb += b * b; ab += a * b;
      }
      // Fading to or from black, the film's end above all, is no change of picture.
      if (abs / size < 12 || Math.min(a1, b1) / size < 12) continue;
      const alpha = md / dd;
      if (alpha < 0.3 || alpha > 0.7) continue;
      const alike = (ab - (a1 * b1) / size) / Math.sqrt((aa - (a1 * a1) / size) * (bb - (b1 * b1) / size) || 1);
      if (alike > 0.7) continue;
      let rest = 0;
      for (let p = 0; p < size; p++) {
        const a = grey[(i - k) * size + p]!;
        const e = grey[i * size + p]! - a - alpha * (grey[(i + k) * size + p]! - a);
        rest += e * e;
      }
      rest = Math.sqrt(rest / dd);
      if (rest < 0.2) hits.push({ time: times[i]!, rest });
    }
  }
  // Hits close together are one dissolve, at its best blend.
  const out: { time: number; rest: number; last: number }[] = [];
  for (const h of hits.sort((a, b) => a.time - b.time)) {
    const o = out.at(-1);
    if (!o || h.time - o.last > 0.3) out.push({ ...h, last: h.time });
    else {
      o.last = h.time;
      if (h.rest < o.rest) [o.time, o.rest] = [h.time, h.rest];
    }
  }
  return out.map((o) => o.time);
}

/** Every change of picture in a film, from one decode of it. `dir`: for the frames, which the caller deletes. */
export async function pictureChanges(file: string, dir: string, tools: Pick<ToolPaths, "ffmpeg">): Promise<{ cuts: number[]; dissolves: number[] }> {
  const raw = join(dir, "grey.raw");
  const { stdout } = await run(tools.ffmpeg, [
    "-nostdin", "-v", "error", "-y", ...(await hardwareDecode(tools)), "-i", file,
    "-filter_complex", `[0:v:0]scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p,scdet=t=0,metadata=mode=print:key=lavfi.scd.score:file=-,scale=${W}:${H},format=gray[g]`,
    "-map", "[g]", "-fps_mode", "passthrough", "-f", "rawvideo", raw,
  ]);
  const frames = [...stdout.matchAll(/pts_time:([\d.]+)\s+lavfi\.scd\.score=([\d.]+)/g)].map((m) => ({ time: Number(m[1]), score: Number(m[2]) }));
  const cuts = hardCuts(frames);
  // Frame numbers and scores must be the same frames, or the times below would be wrong.
  const same = (await stat(raw)).size === frames.length * W * H;
  return { cuts, dissolves: same ? dissolves(await readFile(raw), frames.map((f) => f.time), cuts) : [] };
}

/** `music`: the film's own beats; null when it has no sound or they could not be found. */
export function measureRhythm(changes: { cuts: number[]; dissolves: number[] }, durationSec: number, music: { bpm: number; beats: { time: number }[] } | null): FilmRhythm | null {
  const at = [...changes.cuts, ...changes.dissolves].sort((a, b) => a - b);
  const lengths = [0, ...at].map((t, i) => (at[i] ?? durationSec) - t).filter((d) => d > 0);
  if (lengths.length < MIN_SHOTS) return null;
  const beats = music?.beats.map((b) => b.time) ?? [];
  const cuts = changes.cuts.length;
  const on = changes.cuts.filter((c) => beats.some((b) => Math.abs(b - c) <= ON_BEAT_SEC)).length;
  const share = on / (cuts || 1);
  const chance = Math.min(1, (beats.length / durationSec) * 2 * ON_BEAT_SEC);
  const median = quantile(lengths, 0.5);
  return {
    shots: lengths.length, dissolves: changes.dissolves.length,
    shotSec: { p25: r2(quantile(lengths, 0.25)), median: r2(median), p75: r2(quantile(lengths, 0.75)) },
    beats: music && beats.length >= 8 && cuts >= MIN_SHOTS
      ? { bpm: music.bpm, onBeat: r2(share), chance: r2(chance), cutToMusic: share > Math.max(0.5, 1.8 * chance), perShot: Math.round((median * music.bpm) / 6) / 10 }
      : null,
  };
}
