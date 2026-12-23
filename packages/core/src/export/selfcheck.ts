/**
 * The self-check in decisions.md: three things counted on the laid-out timeline that a viewer feels and a plan does not
 * show — the same shot size (or a dissolve) three times running, a picture held longer than LONG_HOLD_SEC, and how the
 * cuts sit on the beats and whether a stretch plays twice. It only says so: nothing here changes what the user or the
 * AI director decided. Lines someone speaks are left out of the first two: a talking spine stays on one framing and
 * runs as long as the sentence does.
 */
import { UNUSABLE_AT, type Content } from "../content/index.ts";
import type { ClipSummary } from "../director/schema.ts";
import type { Clip } from "../manifest/schema.ts";
import { framesToSeconds, toNumber } from "../time/rational.ts";
import { offBeatMs, type BeatOffset } from "./delivery.ts";
import type { Seam } from "./seams.ts";
import type { Piece, Timeline } from "./timeline.ts";

/** This many shots of one size (or dissolves) in a row are named. */
export const SAME_RUN = 3;
/** A picture without a spoken line held longer than this is named. */
export const LONG_HOLD_SEC = 4;

export interface SelfCheck {
  /** Runs of SAME_RUN or more picture shots of one size: 1-based piece numbers, seconds into the cut. */
  framingRuns: { from: number; to: number; at: number; framing: string }[];
  /** Runs of SAME_RUN or more dissolves: 1-based cut numbers (as in seams.json). */
  dissolveRuns: { from: number; to: number; at: number }[];
  longHolds: { at: number; sec: number; clipId: string; track: "main" | "b-roll" }[];
  /** Pieces whose shot size is known, of those that are picture only. */
  framed: { known: number; of: number };
  beats: { cuts: number; medianMs: number; maxMs: number; off: number } | null;
  /** Cuts (1-based) into a stretch of a clip the cut has already shown. */
  reused: number[];
}

/** Picture only: no line is spoken over it (footage without speech, or a muted shot). */
const pictureOnly = (p: Piece) => !p.speech || p.media.audioChannels === 0;

/**
 * The shot size of a stretch of a clip: the AI director's tag for the shot that covers most of it, else what most of
 * the local model's usable frames in it say (more than half; frames of the scene around its middle when none falls
 * inside, since scan keeps few frames per scene), else null.
 */
export function framingFinder(clips: readonly Clip[], shots: ReadonlyMap<string, ClipSummary["shots"]> | undefined, content: Pick<Content, "clips"> | null) {
  return (clipId: string, start: number, end: number): string | null => {
    const overlap = (s: { start: number; end: number }) => Math.min(s.end, end) - Math.max(s.start, start);
    const tagged = (shots?.get(clipId) ?? []).filter((s) => overlap(s) > 0).sort((a, b) => overlap(b) - overlap(a))[0];
    if (tagged) return tagged.framing;
    const frames = (content?.clips.find((c) => c.clipId === clipId)?.frames ?? []).filter((f) => f.unusable < UNUSABLE_AT);
    const mid = (start + end) / 2;
    const scene = clips.find((c) => c.id === clipId)?.scenes.find((s) => mid >= s.start && mid < s.end);
    const inside = frames.filter((f) => f.time >= start && f.time < end);
    const seen = inside.length ? inside : scene ? frames.filter((f) => f.time >= scene.start && f.time < scene.end) : [];
    const votes = new Map<string, number>();
    for (const f of seen) votes.set(f.framing.id, (votes.get(f.framing.id) ?? 0) + 1);
    return [...votes].find(([, n]) => n * 2 > seen.length)?.[0] ?? null;
  };
}

/** Runs of `n` or more equal, non-null neighbours: [first, last] indexes. */
function runs<T>(keys: readonly (T | null)[], n: number): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let i = 1; i <= keys.length; i++)
    if (i === keys.length || keys[i] !== keys[from]) {
      if (keys[from] !== null && i - from >= n) out.push([from, i - 1]);
      from = i;
    }
  return out;
}

export function selfCheck(t: Timeline, o: { framingOf: (clipId: string, start: number, end: number) => string | null; beats: readonly BeatOffset[]; seams: readonly Seam[] }): SelfCheck {
  const sec = (f: bigint, fps = t.fps) => toNumber(framesToSeconds(f, fps));
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const framings = t.pieces.map((p) => {
    if (!pictureOnly(p)) return null;
    const start = sec(p.sourceFrame, p.media.fps);
    return o.framingOf(p.media.clipId, start, start + sec(p.duration));
  });
  const holds = (pieces: readonly Piece[], track: "main" | "b-roll") =>
    pieces.filter((p) => pictureOnly(p) && sec(p.duration) > LONG_HOLD_SEC).map((p) => ({ at: r1(sec(p.offset)), sec: r1(sec(p.duration)), clipId: p.media.clipId, track }));
  const sizes = o.beats.map((b) => Math.abs(b.offsetMs)).sort((a, b) => a - b);
  return {
    framingRuns: runs(framings, SAME_RUN).map(([a, b]) => ({ from: a + 1, to: b + 1, at: r1(sec(t.pieces[a]!.offset)), framing: framings[a]! })),
    // Cut k (1-based) is the one into piece k (0-based).
    dissolveRuns: runs(t.pieces.map((p, i) => (i > 0 && p.dissolveIn > 0n ? true : null)), SAME_RUN).map(([a, b]) => ({ from: a, to: b, at: r1(sec(t.pieces[a]!.offset)) })),
    longHolds: [...holds(t.pieces, "main"), ...holds(t.overlays ?? [], "b-roll")].sort((a, b) => a.at - b.at),
    framed: { known: framings.filter((f) => f !== null).length, of: t.pieces.filter(pictureOnly).length },
    beats: sizes.length ? { cuts: sizes.length, medianMs: sizes[Math.floor(sizes.length / 2)]!, maxMs: sizes.at(-1)!, off: sizes.filter((s) => s > offBeatMs(t)).length } : null,
    reused: o.seams.filter((s) => s.flags.includes("reused")).map((s) => s.n),
  };
}

/** The decisions.md section. */
export function selfCheckSection(c: SelfCheck, name: (clipId: string) => string, clock: (sec: number) => string): string[] {
  const list = (nums: number[]) => (nums.length > 12 ? `${nums.slice(0, 12).join(", ")} and ${nums.length - 12} more` : nums.join(", "));
  const out = ["## Self-check", "", "Counted on the timeline as laid out. These are things to look at, not errors: nothing was changed because of them.", ""];
  // 1. The same shot size, or a dissolve, three times running.
  if (!c.framed.of) out.push(`1. Same shot size ${SAME_RUN}+ times running: not checked, every piece has a spoken line.`);
  else if (!c.framed.known) out.push(`1. Same shot size ${SAME_RUN}+ times running: not checked, no shot size is known (run \`siftcut tag\`, or let the AI director tag the shots).`);
  else if (!c.framingRuns.length) out.push(`1. Same shot size ${SAME_RUN}+ times running: none (shot size known for ${c.framed.known} of ${c.framed.of} picture-only pieces).`);
  else
    out.push(
      `1. Same shot size ${SAME_RUN}+ times running: ${c.framingRuns.length} ${c.framingRuns.length === 1 ? "run" : "runs"} (shot size known for ${c.framed.known} of ${c.framed.of} picture-only pieces). A change of size between shots reads as a new look; the same size again and again reads flat.`,
      "",
      "   | From | Pieces | Shot size |",
      "   |---|---|---|",
      ...c.framingRuns.map((r) => `   | ${clock(r.at)} | ${r.from}–${r.to} (${r.to - r.from + 1}) | ${r.framing} |`),
      "",
    );
  out.push(
    c.dissolveRuns.length
      ? `   Dissolves ${SAME_RUN}+ times running: ${c.dissolveRuns.map((r) => `cuts ${r.from}–${r.to} from ${clock(r.at)}`).join("; ")}.`
      : `   Dissolves ${SAME_RUN}+ times running: none.`,
  );
  // 2. A picture held long.
  if (!c.longHolds.length) out.push(`2. A picture without a spoken line held over ${LONG_HOLD_SEC} s: none.`);
  else
    out.push(
      `2. A picture without a spoken line held over ${LONG_HOLD_SEC} s: ${c.longHolds.length}. Fine for a shot that earns it (a move, something happening); otherwise trim it or cut away.`,
      "",
      "   | In the cut | Held | Clip | Track |",
      "   |---|---|---|---|",
      ...c.longHolds.map((h) => `   | ${clock(h.at)} | ${h.sec.toFixed(1)} s | ${name(h.clipId)} | ${h.track} |`),
      "",
    );
  // 3. Beats and reuse.
  out.push(
    c.beats
      ? `3. Cuts meant for the beat: ${c.beats.cuts}, median ${c.beats.medianMs} ms from it, at most ${c.beats.maxMs} ms; ${c.beats.off ? `${c.beats.off} further than a frame (listed under "Delivery check")` : "none further than a frame"}.`
      : "3. Cuts meant for the beat: none (no song to cut to, or no beats for it).",
    c.reused.length ? `   A stretch of a clip shown twice: at ${c.reused.length === 1 ? "cut" : "cuts"} ${list(c.reused)} (see "Seams").` : "   A stretch of a clip shown twice: none.",
    "",
  );
  return out;
}
