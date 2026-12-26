import { nearestStandardRate } from "../media/probe.ts";
import type { CutPlan, CutSegment, Cutaway, Zoom } from "../plan/schema.ts";
import { add, cmp, div, framesToSeconds, fromSecondsFloat, mul, parseRational, rat, secondsToFrames, sub, toNumber, type Rational } from "../time/rational.ts";

/** A source file as the timeline refers to it. */
export interface ExportMedia {
  clipId: string;
  /** Absolute path: the original, or its constant-frame-rate proxy. */
  path: string;
  fps: Rational;
  /** Whole frames in the file. */
  frames: bigint;
  /** Frame number of the file's start timecode (0 without one). NLEs count source time from it. */
  startFrame: bigint;
  dropFrame: boolean;
  /** Size as shown, after rotation. */
  width: number;
  height: number;
  /** 0 = no audio. */
  audioChannels: number;
  audioRate: number;
  color: "rec709" | "hlg" | "pq";
  /** Level of its sound in dB (speech brought to SPEECH_LUFS); absent = as recorded. */
  gainDb?: number;
  /** The same where it only lies under the music (a segment's `ambient`). */
  ambientDb?: number;
}

/** Marker colours both OTIO and DaVinci Resolve have. FCPXML cannot colour markers. */
export type MarkerColor = "RED" | "YELLOW" | "GREEN" | "CYAN" | "BLUE" | "PURPLE" | "PINK";

export interface TimelineMarker {
  /** Frames from the start of the piece. */
  at: bigint;
  title: string;
  note: string;
  review: boolean;
  /** Default: red for review, green otherwise. */
  color?: MarkerColor;
  /** Added after a segment's own marker (`moreMarkers`), so not where a segment starts. */
  extra?: true;
}

/** A continuous range of one file. All counts are timeline frames, except `sourceFrame`. */
export interface Piece {
  media: ExportMedia;
  /** First frame, in frames of the file, counted from its beginning (not from its timecode). */
  sourceFrame: bigint;
  offset: bigint;
  duration: bigint;
  /** Length of the audio fade at each end; 0 without audio. */
  fade: bigint;
  /** Fill the frame and crop the sides (landscape footage in a vertical or square timeline) instead of fitting it. */
  fill: boolean;
  /** Instead of `fill`: fitted whole over a blurred, enlarged copy of itself (the segment's `fit: "blur"`). */
  blur: boolean;
  /** With `fill`: the centre of the kept part across the file, 0–1 (the segment's frameX); 0.5 = the middle. */
  frameX: number;
  /** A slow push in or pull out across the piece (the segment's `motion`). */
  motion: "in" | "out" | null;
  /** Scaled by PUNCH_SCALE throughout: every second piece of a run of jump cuts. */
  punchIn?: true;
  /** Pushes in on moments of the piece and back out (the plan's `zooms`), in frames from its start, in order. */
  zooms?: { at: bigint; end: bigint; in: bigint; out: bigint; scale: number }[];
  /** A dissolve from the previous piece, in timeline frames (even, centred on the cut); 0n = a hard cut. */
  dissolveIn: bigint;
  /** Plays sentences (not footage without speech): its cuts must not clip words. */
  speech: boolean;
  /** Its own sound is only the place's, low under the music (the segment's `ambient`). */
  ambient?: true;
  markers: TimelineMarker[];
}

/** A song under a montage, on the audio track at `at`; a long montage plays several back to back. */
export interface TimelineMusic {
  /** Where it starts on the timeline, in frames. */
  at: bigint;
  /** Absolute path; never copied. */
  path: string;
  /** Where it starts playing, in timeline frames from the song's beginning. */
  start: bigint;
  /** Timeline frames of it that play: the cut's length, or what is left of the song if shorter. */
  duration: bigint;
  /** The song's length in timeline frames. */
  available: bigint;
  channels: number;
  sampleRate: number;
  /** Its level in dB; 0 = as recorded. */
  gainDb: number;
  /** A talking cut's bed: frames it fades in over (it starts inside the song) and out over (it stops before it ends). */
  fadeIn?: bigint;
  fadeOut?: bigint;
  /** A bed that comes up where nobody is heard: its level in dB at frames from its start, in order, straight lines between them. Absent: `gainDb` throughout. */
  levels?: { at: bigint; db: number }[];
}

/** The level of a song `frame` frames into it, its fades aside. */
export function levelAt(m: TimelineMusic, frame: bigint): number {
  const ls = m.levels ?? [];
  const k = ls.findIndex((l) => l.at >= frame);
  if (k < 0) return ls.at(-1)?.db ?? m.gainDb;
  if (k === 0) return ls[0]!.db;
  const [a, b] = [ls[k - 1]!, ls[k]!];
  return a.db + ((b.db - a.db) * Number(frame - a.at)) / Number(b.at - a.at);
}

/** A short sound as a caption appears (the plan's `titleSounds`). */
export interface TimelineSound {
  at: bigint;
  duration: bigint;
  path: string;
  channels: number;
  sampleRate: number;
  gainDb: number;
}

/** Text the editor draws (an FCPXML title): SiftCut only says what, where and how it looks. */
export interface TimelineCaption {
  /** Subtitles and titles are connected one above the other. */
  kind: "subtitle" | "title";
  at: bigint;
  duration: bigint;
  /** Parts in their own colour and size (× `size`). */
  runs: { text: string; color: string; scale: number }[];
  /** Font size and the middle's height above the frame's centre, in % of the frame's height. */
  size: number;
  y: number;
  font: string;
  /** Springs up (a little larger, then back) as it appears. */
  pop: boolean;
}

export interface Timeline {
  name: string;
  music?: TimelineMusic[];
  sounds?: TimelineSound[];
  captions?: TimelineCaption[];
  /** B-roll on a second video track (the plan's cutaways), picture only, in timeline order, never overlapping. */
  overlays?: Piece[];
  /** Rendered titles (clips with alpha) on a third video track, in timeline order, never overlapping. */
  titles?: Piece[];
  fps: Rational;
  width: number;
  height: number;
  duration: bigint;
  pieces: Piece[];
}

/** "30000/1001", "25", or the usual decimals such as 23.976, 29.97 and 59.94. */
export function parseFps(s: string): Rational {
  const wrong = () => new Error(`"${s}" is not a frame rate; use for example 29.97, 25 or 30000/1001`);
  // Below one frame a second the timecode counts wrong; above 240 it is a mistyped number (probe.ts doubts those too).
  const exact = parseRational(s);
  if (exact) {
    if (toNumber(exact) < 1 || toNumber(exact) > 240) throw wrong();
    return exact;
  }
  const n = Number(s);
  if (Number.isInteger(n) && n >= 1 && n <= 240) return rat(BigInt(n)); // "15.0"
  const standard = nearestStandardRate(n);
  if (!(n > 0) || Math.abs(toNumber(standard) - n) > 0.02) throw wrong();
  return standard;
}

/** Frame number of an SMPTE timecode. `;` before the frames means drop-frame, which skips numbers, not frames. */
export function parseTimecode(tc: string | null, fps: Rational): { frame: bigint; dropFrame: boolean } {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})([:;.])(\d{2,3})$/.exec(tc ?? "");
  if (!m) return { frame: 0n, dropFrame: false };
  const [h, min, s, f] = [m[1], m[2], m[3], m[5]].map((x) => BigInt(x!)) as [bigint, bigint, bigint, bigint];
  const perSecond = secondsToFrames(rat(1), fps);
  const dropFrame = m[4] !== ":" && fps.den === 1001n && perSecond % 30n === 0n;
  let frame = ((h * 60n + min) * 60n + s) * perSecond + f;
  if (dropFrame) {
    const minutes = h * 60n + min;
    frame -= (perSecond / 15n) * (minutes - minutes / 10n);
  }
  return { frame, dropFrame };
}

/** SMPTE timecode of a frame number, the inverse of parseTimecode. */
export function formatTimecode(frame: bigint, fps: Rational, dropFrame: boolean): string {
  const perSecond = secondsToFrames(rat(1), fps);
  let n = frame;
  if (dropFrame) {
    const skip = perSecond / 15n;
    const perMinute = perSecond * 60n - skip;
    const perTen = perMinute * 10n + skip;
    const rest = n % perTen;
    n += skip * 9n * (n / perTen) + (rest > skip ? skip * ((rest - skip) / perMinute) : 0n);
  }
  const pad = (x: bigint) => String(x).padStart(2, "0");
  const s = n / perSecond;
  return `${pad(s / 3600n)}:${pad((s / 60n) % 60n)}:${pad(s % 60n)}${dropFrame ? ";" : ":"}${pad(n % perSecond)}`;
}

/** The frame rate that covers most of the cut, so most of it needs no conversion. */
export function mainFps(segments: Pick<CutSegment, "clipId" | "start" | "end">[], media: ReadonlyMap<string, ExportMedia>): Rational {
  const seconds = new Map<string, { fps: Rational; total: number }>();
  for (const s of segments) {
    const { fps } = media.get(s.clipId)!;
    const entry = seconds.get(String(toNumber(fps))) ?? { fps, total: 0 };
    entry.total += s.end - s.start;
    seconds.set(String(toNumber(fps)), entry);
  }
  return [...seconds.values()].reduce((a, b) => (b.total > a.total ? b : a)).fps;
}

/** The cut's last second fades out, picture and sound: in the preview, and as a fade to black and a music fade in the FCPXML. */
export const END_FADE_SEC = 1;

/** One frame up to 30 fps, two above: 33–42 ms, always less than the 80 ms or more around the speech. */
const fadeFrames = (fps: Rational) => (cmp(fps, rat(30)) <= 0 ? 1n : 2n);

function timelineSize(aspect: CutPlan["params"]["aspect"], media: ExportMedia): { width: number; height: number } {
  const short = Math.min(media.width, media.height);
  const long = Math.round((short * 16) / 9 / 2) * 2;
  if (aspect === "1:1") return { width: short, height: short };
  return aspect === "16:9" ? { width: long, height: short } : { width: short, height: long };
}

function marker(s: CutSegment, at: bigint): TimelineMarker {
  const others = s.alternatives.map((a) => `${a.clipId} ${a.sentenceIds.join(",")} at ${a.start.toFixed(2)}–${a.end.toFixed(2)}s (${a.score === null ? "not scored" : `score ${a.score.toFixed(2)}`})`);
  return {
    at,
    title: `${s.review ? "REVIEW" : "Keep"} (${s.confidence.toFixed(2)}): ${s.reason}`,
    note: [`${s.clipId}${s.sentenceIds.length ? ` ${s.sentenceIds.join(",")}` : ""}`, ...(others.length ? [`Other takes: ${others.join("; ")}`] : [])].join(". "),
    review: s.review,
  };
}

/** The segment a cutaway begins in: the one that plays its `at` (or comes next, where a pause there was cut), else its line's first. */
export function cutawayLine(segments: readonly CutSegment[], { over }: Pick<Cutaway, "over">): CutSegment | undefined {
  const line = segments.filter((s) => s.clipId === over.clipId && s.sentenceIds.includes(over.sentenceId));
  return (over.at === undefined ? undefined : line.find((s) => s.end > over.at!)) ?? line[0];
}

/**
 * Lays the plan's segments out on whole frames. Segments that touch in the same file are one piece, so there is no
 * cut (and no fade) between them. Source and timeline run at the same speed whatever their frame rates.
 */
export function buildTimeline(
  plan: Pick<CutPlan, "segments" | "params"> & Partial<Pick<CutPlan, "cutaways" | "zooms">>,
  media: ReadonlyMap<string, ExportMedia>,
  /** `markerFor`: another marker for each segment (the rejects timeline, review.ts); `moreMarkers`: markers to add after it. */
  /**
   * `onTotal`: round each piece's end from the running total of the plan's times, not piece by piece, so the cuts of
   * a montage stay within half a frame of the beats they were planned on however many there are.
   */
  o: { name: string; fps?: Rational; markerFor?: (s: CutSegment, at: bigint) => TimelineMarker; moreMarkers?: (s: CutSegment) => Omit<TimelineMarker, "at">[]; onTotal?: boolean; cutawayLead?: (c: Cutaway, line: CutSegment) => number },
): Timeline {
  if (!plan.segments.length) throw new Error("The cut plan has no segments, so there is nothing to export.");
  for (const s of plan.segments) if (!media.has(s.clipId)) throw new Error(`No media for clip "${s.clipId}".`);
  const fps = o.fps ?? mainFps(plan.segments, media);
  const groups: CutSegment[][] = [];
  for (const s of plan.segments) {
    const last = groups.at(-1)?.at(-1);
    if (last && last.clipId === s.clipId && last.end === s.start && !last.muted === !s.muted && !last.ambient === !s.ambient && !s.transition && last.motion === s.motion && last.frameX === s.frameX && last.fit === s.fit) groups.at(-1)!.push(s);
    else groups.push([s]);
  }

  // The size most of the cut is shot in, not its first shot's (REPORT-RESOLVE: a 1080p opener made a mostly 4K montage 1080p).
  const seconds = new Map<ExportMedia, number>();
  for (const s of plan.segments) {
    const m = media.get(s.clipId)!;
    const same = [...seconds.keys()].find((k) => Math.min(k.width, k.height) === Math.min(m.width, m.height)) ?? m;
    seconds.set(same, (seconds.get(same) ?? 0) + s.end - s.start);
  }
  const size = timelineSize(plan.params.aspect, [...seconds].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
  let offset = 0n;
  let planned = rat(0);
  const startOf = new Map<CutSegment, bigint>();
  const pieces = groups.map((group): Piece => {
    const found = media.get(group[0]!.clipId)!;
    // A muted (teaser) piece plays without its own sound, or with it low under the music.
    const ambient = !!group[0]!.ambient && found.audioChannels > 0;
    const m = ambient ? { ...found, gainDb: found.ambientDb } : group[0]!.muted ? { ...found, audioChannels: 0 } : found;
    const start = fromSecondsFloat(group[0]!.start);
    const end = fromSecondsFloat(group.at(-1)!.end);
    // The last frame that still leaves a whole timeline frame, which can be several frames of the file.
    const perFrame = div(m.fps, fps);
    const latest = m.frames - (perFrame.num + perFrame.den - 1n) / perFrame.den;
    const lastFrame = latest > 0n ? latest : 0n;
    const rounded = secondsToFrames(start, m.fps);
    const sourceFrame = rounded < 0n ? 0n : rounded > lastFrame ? lastFrame : rounded;
    const from = framesToSeconds(sourceFrame, m.fps);
    // Never longer than the file: round down there, to the nearest frame otherwise.
    const available = mul(sub(framesToSeconds(m.frames, m.fps), from), fps);
    const most = available.num / available.den;
    planned = add(planned, sub(end, start));
    const wanted = o.onTotal ? secondsToFrames(planned, fps) - offset : secondsToFrames(sub(end, from), fps);
    const duration = wanted > most ? (most > 0n ? most : 1n) : wanted > 0n ? wanted : 1n;
    const fade = m.audioChannels ? [fadeFrames(fps), duration / 2n].reduce((a, b) => (b < a ? b : a)) : 0n;
    const piece: Piece = {
      media: m,
      sourceFrame,
      offset,
      duration,
      fade,
      fill: m.width > m.height && size.width <= size.height && group[0]!.fit !== "blur",
      blur: m.width > m.height && size.width <= size.height && group[0]!.fit === "blur",
      frameX: group[0]!.frameX ?? 0.5,
      motion: group[0]!.motion ?? null,
      dissolveIn: 0n,
      speech: group.some((s) => s.sentenceIds.length > 0),
      ...(ambient && { ambient }),
      markers: group.flatMap((s, i) => {
        const at = i === 0 ? 0n : secondsToFrames(sub(fromSecondsFloat(s.start), from), fps);
        startOf.set(s, offset + at);
        const clamp = (f: bigint) => (f < duration ? f : duration - 1n);
        // DaVinci Resolve keeps one marker per frame, so each further marker goes a frame later.
        return [(o.markerFor ?? marker)(s, clamp(at)), ...(o.moreMarkers?.(s) ?? []).map((m, k) => ({ ...m, at: clamp(at + BigInt(k + 1)), extra: true as const }))];
      }),
    };
    offset += duration;
    return piece;
  });
  // Dissolves, where both files have half of one on their side of the cut (rounding can cost the last frame).
  groups.forEach((group, i) => {
    const t = group[0]!.transition;
    if (!t || i === 0) return;
    const [a, b] = [pieces[i - 1]!, pieces[i]!];
    const frames = secondsToFrames(fromSecondsFloat(t.sec), fps);
    const half = frames / 2n;
    const spareA = mul(sub(framesToSeconds(a.media.frames - a.sourceFrame, a.media.fps), framesToSeconds(a.duration, fps)), fps);
    const spareB = mul(framesToSeconds(b.sourceFrame, b.media.fps), fps);
    if (half > 0n && spareA.num / spareA.den >= half && spareB.num / spareB.den >= half && half * 2n < a.duration && half * 2n < b.duration) b.dissolveIn = half * 2n;
  });
  // B-roll: from where its line starts or the moment it names (`cutawayLead` into its segment), as long as planned, within its file and the cut, cut short by the next one; up to a cut that is only a flash away.
  const overlays: Piece[] = [];
  for (const c of plan.cutaways ?? []) {
    const line = cutawayLine(plan.segments, c);
    const found = media.get(c.clipId);
    if (!line || !found) continue;
    const m = { ...found, audioChannels: 0 };
    const sourceFrame = secondsToFrames(fromSecondsFloat(c.start), m.fps);
    const left = mul(framesToSeconds(m.frames - sourceFrame, m.fps), fps);
    const at = startOf.get(line)! + secondsToFrames(fromSecondsFloat(o.cutawayLead?.(c, line) ?? 0), fps);
    const duration = [secondsToFrames(fromSecondsFloat(c.end - c.start), fps), left.num / left.den, offset - at].reduce((a, b) => (b < a ? b : a));
    if (duration <= 0n || sourceFrame < 0n) continue;
    overlays.push({ media: m, sourceFrame, offset: at, duration, fade: 0n, fill: m.width > m.height && size.width <= size.height, blur: false, frameX: 0.5, motion: null, dissolveIn: 0n, speech: false, markers: [] });
  }
  overlays.sort((a, b) => (a.offset < b.offset ? -1 : a.offset > b.offset ? 1 : 0));
  overlays.forEach((v, i) => {
    const next = overlays[i + 1];
    if (next && v.offset + v.duration > next.offset) v.duration = next.offset - v.offset;
  });
  const placed = overlays.filter((v) => v.duration > 0n);
  closeFlashes(placed, [...pieces.map((p) => p.offset), offset], fps);
  // A jump cut (the same file on both sides, its own sound on both, no dissolve, no B-roll over it): every second piece
  // of a run is pushed in, so the speaker does not just twitch.
  pieces.forEach((p, i) => {
    const prev = pieces[i - 1];
    if (!prev || prev.media.clipId !== p.media.clipId || !p.speech || !p.media.audioChannels || !prev.media.audioChannels || p.motion || p.dissolveIn || prev.punchIn) return;
    if (placed.some((v) => v.offset <= p.offset && v.offset + v.duration > p.offset)) return;
    p.punchIn = true;
  });
  for (const p of pieces) if (!p.motion) placeZooms(p, plan.zooms ?? [], fps);
  return { name: o.name, fps, ...size, duration: offset, pieces, ...(placed.length && { overlays: placed }) };
}

/** The speaker seen for less than this between a cut and B-roll, or between two shots of B-roll, is a flash, not a look at them. */
export const MIN_FLASH_SEC = 0.5;

/**
 * B-roll that begins or ends within a flash of a cut takes it in, as far as its file goes on. It is placed on the line's
 * first word and a cut leaves a breath before it: in two finished vlogs with 28 shots of B-roll the speaker flashed up 11
 * times beside them, for 1–10 frames.
 */
function closeFlashes(shots: Piece[], cuts: readonly bigint[], fps: Rational): void {
  const isFlash = (frames: bigint) => frames > 0n && toNumber(framesToSeconds(frames, fps)) < MIN_FLASH_SEC;
  shots.forEach((v, i) => {
    const rest = mul(framesToSeconds(v.media.frames - v.sourceFrame, v.media.fps), fps);
    const lengthen = (frames: bigint) => {
      const most = rest.num / rest.den;
      v.duration = v.duration + frames < most ? v.duration + frames : most > v.duration ? most : v.duration;
    };
    const before = [...cuts, ...(i ? [shots[i - 1]!.offset + shots[i - 1]!.duration] : [])].filter((c) => c <= v.offset).reduce((a, b) => (b > a ? b : a), 0n);
    const lead = v.offset - before;
    if (isFlash(lead)) {
      v.offset = before;
      lengthen(lead);
    }
    const end = v.offset + v.duration;
    const after = [...cuts, ...shots.slice(i + 1, i + 2).map((n) => n.offset)].filter((c) => c >= end).reduce((a, b) => (b < a ? b : a));
    if (isFlash(after - end)) lengthen(after - end);
  });
}

/** The plan's zooms inside a piece: one it ends in does not move back out, one it begins in is there already. They take the place of a jump cut's punch-in. */
function placeZooms(p: Piece, zooms: readonly Zoom[], fps: Rational): void {
  const from = framesToSeconds(p.sourceFrame, p.media.fps);
  const frame = (sec: number) => secondsToFrames(sub(fromSecondsFloat(sec), from), fps);
  const length = (sec: number) => secondsToFrames(fromSecondsFloat(sec), fps);
  const own: NonNullable<Piece["zooms"]> = [];
  for (const z of zooms.filter((x) => x.clipId === p.media.clipId).sort((a, b) => a.start - b.start)) {
    const [a, b] = [frame(z.start), frame(z.end)];
    const at = [a, own.at(-1)?.end ?? 0n, 0n].reduce((x, y) => (y > x ? y : x));
    const end = b < p.duration ? b : p.duration;
    if (end - at < 4n) continue;
    // A frame off is rounding: the zoom begins or ends with the piece.
    const [there, stays] = [a < -1n, b > p.duration + 1n];
    // Both moves share its time; with one of them outside the piece, the other may take all of it (a slow push in).
    const room = there || stays ? end - at : (end - at) / 2n;
    const move = (sec: number) => [length(sec), room].reduce((x, y) => (y < x ? y : x)) || 1n;
    own.push({ at, end, in: there ? 0n : move(z.in), out: stays ? 0n : move(z.out), scale: z.scale });
  }
  if (!own.length) return;
  p.zooms = own;
  delete p.punchIn;
}

/** A piece's zooms as scale keyframes, in frames from its start. */
export function zoomKeys(p: Piece): [bigint, number][] {
  const keys: [bigint, number][] = [];
  for (const z of p.zooms ?? []) {
    if (z.in) keys.push([z.at, 1]);
    keys.push([z.at + z.in, z.scale]);
    keys.push([z.end - z.out, z.scale]);
    if (z.out) keys.push([z.end, 1]);
  }
  return keys.filter(([at], i) => i === 0 || at > keys[i - 1]![0]);
}

/** Where a piece starts in its file, in seconds counted from the file's timecode. */
export const sourceStart = (p: Piece) => framesToSeconds(p.media.startFrame + p.sourceFrame, p.media.fps);

/** Audio samples from the start of the timeline to `frame`; summing rounded piece lengths would drift. */
export const samplesAt = (frame: bigint, fps: Rational, sampleRate: number) => secondsToFrames(framesToSeconds(frame, fps), rat(sampleRate));

export const sameRate = (a: Rational, b: Rational) => cmp(a, b) === 0;
