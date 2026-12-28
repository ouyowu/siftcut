import { savePlan } from "../plan/save.ts";
import type { DownloadEvent } from "../util/model.ts";
import { localRecordingTime } from "../media/creation-time.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CONTENT_FILE, MAX_FRAMES, decodeEmbedding, loadReframer, readContent, windowWidth, type Content, type Reframer } from "../content/index.ts";
import type { Clip } from "../manifest/schema.ts";
import { SHAKY, shakeOf } from "../media/shake.ts";
import { basename } from "node:path";
import { MUSIC_FILE, readPlaylist, type Music } from "../music/index.ts";
import { CUT_PLAN_BACKUP_FILE, CUT_PLAN_FILE, loadContext, sortClips } from "../plan/index.ts";
import { CutPlanSchema, type CutPlan, type Song } from "../plan/schema.ts";
import { validateCutPlan } from "../plan/validate.ts";
import { EDIT_BRIEF_FILE, PACING_TABLE, readEditBrief } from "../presets/index.ts";
import { quantile } from "../presets/rhythm.ts";
import type { EditParams, FilmPacing, FilmRhythm, Pacing } from "../presets/schema.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { probeColor } from "../color/detect.ts";
import { rotationMarkUnsure } from "../media/rotation.ts";
import { resolveToolPaths } from "../tools.ts";

/**
 * `siftcut montage` (M5, first version): shots cut to a song, by rules. The AI director can do better; this is what the
 * footage numbers alone give, and the fallback without an AI client.
 *
 * - Shots: each scene of each clip, without clips scan flagged as bad. Stretches scan measured nearly black become
 *   shots of their own, `flagged`, used only when no other shot fits. A shot whose middle lies in a stretch
 *   `siftcut tag` found unusable is `doubtful`: it loses DOUBT points against the others of its part of the shoot, so a
 *   comparable shot wins, but it is never held back. Held back (REPORT-JAPAN), they cost about a hundred good shots:
 *   only 12 of 114 stretches were right. Not used at all (REPORT-JAPAN-2), they put 5 of the 9 bad shots into the two
 *   cuts: 12 % of the shots picked from them were bad, 4 % of the others.
 * - Slots: cut points on the song's beats; a shot lasts 2 beats where the song is loud, 4 in between, 8 where it is
 *   quiet, loud and quiet relative to the song itself (its loudest and quietest quarter of beats), kept between
 *   MIN_SLOT_SEC and MAX_SHOT_SEC. An evenly loud song (lofi) would otherwise be cut every 2 beats from start to end.
 *   A short cut (SHORT_CUT_SEC or less) goes one step faster. Never under 2 s: the first Japan cut, with 1.2 s shots,
 *   read as random flashes; a last slot that short joins the one before.
 * - Picks, in the order of the trip: the shoot falls into moments (recording gaps of NEW_PLACE_MIN or more: another
 *   place or time of day). A cut shows a few moments properly, about PER_MOMENT shots each, rather than a glimpse of
 *   every one: the first version spread single shots over the whole shoot and nothing followed from anything. The
 *   moments are spread over the trip (split into runs of about equal weight, each moment counting by the square root
 *   of its usable shots, so a busy hour counts more but not ten times more) and the strongest of each run is taken.
 *   Within a moment: its best shots, one per clip and no look-alikes (CLIP similarity above LOOKS_ALIKE) while there
 *   are others, the widest first (it shows where we are), the rest in recording order. Look-alikes are only avoided,
 *   never dropped: on real frames, different clips of one event reached 0.89 and neighbouring frames of one shot
 *   0.71–0.90, so similarity cannot say "duplicate" (a real-footage test).
 * - Within a shot, the middle (camera moves settle after the start), unless another stretch of it is clearly steadier.
 * - Shake (scan's `measures.video.shake`) lowers a shot's score: from 0.1 (steady) to half at SHAKY, a third beyond.
 *   The finished Concat cut of the Chiang Mai footage was steadier mainly by leaving shaky clips out
 *   (REPORT-CONCAT-COMPARE: 5 shots over 0.2 against 11).
 */
export const MIN_SHOT_SEC = 0.8;
export const MIN_SLOT_SEC = 2;
/** Shots a moment of the shoot gives the cut. */
export const PER_MOMENT = 4;
const FRAMING_RANK: Record<string, number> = { wide: 0, medium: 1, close: 2 };
export const MAX_SHOT_SEC = 5;
const LOOKS_ALIKE = 0.85;
/**
 * A long shot may show again later in its moment: MAX_STRETCHES in all, MIN_STRETCH_GAP_SEC apart, never right after
 * itself. Without limits set-small's 10 minutes were 77 % such stretches: up to 16 of one clip, 85 jump cuts, 53 of
 * them skipping under 0.3 s, which plays like dropped frames (REPORT-STRETCH). What this leaves unfilled is cut off.
 */
export const MAX_STRETCHES = 2;
export const MIN_STRETCH_GAP_SEC = 5;
const DOUBT = 0.5;
/** A second with this much shake (% of the frame per 1/30 s) is a camera swung about, everything blurred (REPORT-STRETCH-2). */
export const SWINGING = 1.5;
const LOUD = 0.66;
const QUIET = 0.33;

export interface Shot {
  clipId: string;
  start: number;
  end: number;
  /** 0–1: picture quality from scan. */
  score: number;
  framing: string | null;
  tag: string | null;
  /** Mean CLIP vector of its frames, unit length; null without frames. */
  look: Float32Array | null;
  /** Camera shake of the shot (`media/shake.ts`); absent when not measured. */
  shake?: number;
  /** Recording order. */
  order: [number, number];
  /** Nearly black as scan measured it, the camera swinging, or the picture not upright (why): used only when
   * no other shot fits, and the cut is shortened rather than filled with it. */
  flagged?: string;
  /** Its middle lies in a stretch `tag` found unusable (why): picked only over clearly weaker shots. */
  doubtful?: string;
  /** Which moment of the shoot it belongs to (recording gaps of NEW_PLACE_MIN); absent: all one moment. */
  moment?: number;
}

const unit = (v: Float32Array) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
};
const cosine = (a: Float32Array | null, b: Float32Array | null) => (a && b ? a.reduce((s, x, k) => s + x * b[k]!, 0) : 0);
const most = (xs: string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** The clips turned by a rotation mark their camera is known to get wrong (`rotationMarkUnsure`); `cameraOf` reads a file's camera name. */
export async function doubtedTurns(clips: readonly Clip[], cameraOf: (file: string) => Promise<string | null>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const c of clips) if (c.video?.rotation && rotationMarkUnsure(await cameraOf(c.file).catch(() => null))) out.add(c.id);
  return out;
}

/** Why a whole clip cannot be used in a montage, or null. */
export function unusableClip(c: Clip): string | null {
  if (c.status === "rejected") return `Rejected by scan: ${c.rejectReasons.join(", ")}.`;
  if (!c.video) return "No picture.";
  const bad = (["blurry", "overexposed", "underexposed", "black"] as const).filter((f) => c.flags[f]);
  return bad.length ? `Scan flagged it ${bad.join(", ")}.` : null;
}

/** How much of a shot's score its shake leaves: all up to 0.1, half at SHAKY, at least 0.3. */
export const steadiness = (shake: number | null) => (shake === null ? 1 : Math.max(0.3, Math.min(1, 1 - ((shake - 0.1) * 0.5) / (SHAKY - 0.1))));

/** Where a stretch of `d` seconds starts in a shot: its middle, unless a stretch of it is steadier by 0.05 or more. */
export function steadiest(perSecond: readonly number[], shot: { start: number; end: number }, d: number): number {
  const middle = Math.min(Math.max(shot.start, (shot.start + shot.end) / 2 - d / 2), shot.end - d);
  if (!perSecond.length || shot.end - shot.start - d < 1) return middle;
  const there = shakeOf(perSecond, middle, middle + d) ?? 0;
  let best = { at: middle, shake: there };
  for (let at = shot.start; at <= shot.end - d + 0.0005; at += 0.5) {
    const shake = shakeOf(perSecond, at, at + d) ?? 0;
    if (shake <= there - 0.05 && shake < best.shake) best = { at, shake };
  }
  return best.at;
}

/**
 * Where each of several stretches of one shot starts: in order, evenly spaced, MIN_STRETCH_GAP_SEC apart where the shot
 * is long enough, none overlapping. The space is never
 * under 0: stretches that fill the shot to the millisecond fell back to its middle, all on the same picture.
 */
export function stretchStarts(shot: { start: number; end: number }, lengths: number[]): number[] {
  const free = Math.max(0, shot.end - shot.start - lengths.reduce((a, x) => a + x, 0));
  const inner = lengths.length - 1;
  const gap = inner ? Math.max(free / (inner + 2), Math.min(MIN_STRETCH_GAP_SEC, free / inner)) : 0;
  const edge = (free - gap * inner) / 2;
  return lengths.map((_, k) => shot.start + edge + gap * k + lengths.slice(0, k).reduce((a, x) => a + x, 0));
}

/** Why a shot of a clip whose rotation mark is doubted is only a last resort. */
export const TURNED_WHY = "a rotation mark this camera often gets wrong, so the picture may lie on its side";

/** Usable shots of every clip, in recording order. `turned`: clips whose rotation mark is doubted (`doubtedTurns`). */
export function montageShots(content: Content | null, clips: Clip[], turned: ReadonlySet<string> = new Set()): Shot[] {
  const shots: Shot[] = [];
  clips.forEach((clip, order) => {
    if (unusableClip(clip)) return;
    const tagged = content?.clips.find((c) => c.clipId === clip.id);
    const perSecond = clip.measures.video?.shake ?? [];
    // Nearly black stretches scan measured (a black room between two thumbnails), seconds in which the camera
    // swings, and stretches `tag` saw lying on their side or upside down.
    const bad = [
      ...(clip.measures.video?.dark ?? []).map((d) => ({ ...d, why: "nearly black" })),
      ...perSecond.flatMap((x, i) => (x > SWINGING ? [{ start: i, end: i + 1, why: "the camera swings" }] : [])),
      ...(tagged?.turned ?? []).map((t) => ({ start: t.start, end: t.end, why: `the picture is not upright (turning it ${t.turn}° clockwise would put it right)` })),
    ];
    const quality = (clip.quality.sharpness ?? 1) * (clip.quality.exposure ?? 1);
    const scenes = clip.scenes.length ? clip.scenes : [{ start: 0, end: clip.durationSec, frames: [] }];
    for (const scene of scenes) {
      // The scene split at those stretches; those parts are flagged.
      let parts: { start: number; end: number; flagged?: string }[] = [{ start: scene.start, end: scene.end, ...(turned.has(clip.id) && { flagged: TURNED_WHY }) }];
      for (const u of bad)
        parts = parts.flatMap((p) =>
          p.flagged || u.end <= p.start || u.start >= p.end
            ? [p]
            : [{ start: p.start, end: u.start }, { start: Math.max(p.start, u.start), end: Math.min(p.end, u.end), flagged: u.why }, { start: u.end, end: p.end }],
        ).filter((x) => x.end - x.start >= MIN_SHOT_SEC);
      for (const p of parts) {
        const frames = (tagged?.frames ?? []).filter((f) => f.time >= p.start && f.time <= p.end);
        const look = frames.length ? unit(frames.map((f) => decodeEmbedding(f.embedding)).reduce((a, v) => a.map((x, k) => x + v[k]!))) : null;
        const mid = (p.start + p.end) / 2;
        const doubt = tagged?.unusable.find((u) => u.start <= mid && mid < u.end);
        const shake = shakeOf(perSecond, p.start, p.end);
        shots.push({
          clipId: clip.id, start: r3(p.start), end: r3(p.end), score: r3(quality * steadiness(shake)), ...(shake !== null && { shake }),
          framing: most(frames.map((f) => f.framing.id)), tag: most(frames.map((f) => f.tags[0]?.id ?? "")),
          look, order: [order, p.start], ...(p.flagged && { flagged: p.flagged }),
          ...(!p.flagged && doubt && { doubtful: doubt.why }),
        });
      }
    }
  });
  return shots;
}

/**
 * Where in the song a cut of `length` seconds should start: on the beat that begins its loudest stretch (the mean
 * energy of the beats inside), so a short version plays the chorus or the drop, not the intro. 0 when the song is not
 * longer than the cut.
 */
export function songSection(music: Pick<Music, "beats" | "durationSec">, length: number): number {
  if (music.durationSec <= length + 0.001) return 0;
  let best = { start: 0, energy: -1 };
  for (const [i, b] of [{ time: 0, energy: 0 }, ...music.beats].entries()) {
    if (b.time + length > music.durationSec + 0.001) break;
    const inside = music.beats.filter((x) => x.time >= b.time && x.time < b.time + length);
    const energy = inside.reduce((s, x) => s + x.energy, 0) / Math.max(1, inside.length);
    // Strictly louder: on a tie the earlier start wins, which keeps more of the build-up.
    if (energy > best.energy + 1e-9) best = { start: i === 0 ? 0 : b.time, energy };
  }
  return best.start;
}

/** A cut this short (a reel, a short) is cut one step faster: 2 beats unless the song is quiet, then 4. */
export const SHORT_CUT_SEC = 90;

/** Beats a shot may last when a film sets the rhythm: whole numbers of the pairs beats come in, or one. */
const LIKE_BEATS = [1, 2, 4, 6, 8, 12, 16];
/** The longest a film's rhythm may hold a shot. */
export const LIKE_MAX_SEC = 10;

/**
 * Cut like a film (`--like`): its shorter shots (25th percentile) where the song is loud, its median in between, its
 * longer ones (75th) where it is quiet, each as the nearest number of beats of this song. In seconds, not in the
 * film's own beats: those are often found at half or double speed, and seconds are what a viewer feels. The user named
 * the film, so its rhythm moves the limits too: MIN_SLOT_SEC down to MIN_SHOT_SEC, MAX_SHOT_SEC up to LIKE_MAX_SEC.
 */
function likeLimits(shotSec: FilmRhythm["shotSec"], beatSec: number) {
  const beats = (sec: number) => LIKE_BEATS.reduce((a, n) => (Math.abs(Math.log((n * beatSec) / sec)) < Math.abs(Math.log((a * beatSec) / sec)) ? n : a));
  return {
    beats: { loud: beats(shotSec.p25), middle: beats(shotSec.median), quiet: beats(shotSec.p75) },
    min: Math.min(MIN_SLOT_SEC, Math.max(MIN_SHOT_SEC, shotSec.p25 * 0.75)),
    max: Math.min(LIKE_MAX_SEC, Math.max(MAX_SHOT_SEC, shotSec.p75 * 1.25)),
  };
}

/**
 * `--pace`: beats a shot holds, against the song's own rule (`standard`), and the limits in seconds that go with it. The
 * user asked for it, so tight may go under MIN_SLOT_SEC (never near MIN_SHOT_SEC) and relaxed over MAX_SHOT_SEC.
 */
const PACES: Record<Pacing, { beats: number; min: number; max: number }> = {
  relaxed: { beats: 2, min: 3.5, max: 8 },
  standard: { beats: 1, min: MIN_SLOT_SEC, max: MAX_SHOT_SEC },
  tight: { beats: 0.5, min: 1.1, max: 3 },
};

/** Slot lengths in seconds of the cut, each from one beat to a later one, for `length` seconds of the song from `from`. */
export function beatSlots(music: Pick<Music, "beats" | "durationSec">, length: number, from = 0, o: { fast?: boolean; like?: FilmRhythm["shotSec"]; pace?: Pacing } = {}): (Slot & { energy: number; inner: number[] })[] {
  const beats = music.beats.filter((b) => b.time > from && b.time <= from + length).map((b) => ({ ...b, time: r3(b.time - from) }));
  const slots: (Slot & { energy: number; inner: number[] })[] = [];
  // Loud and quiet for this song: its loudest and quietest quarter of beats. Like a film: of the stretch that plays, or
  // a short cut (the song's loudest stretch) would never get the film's longer shots; and of the same four-beat means
  // the slots are graded by, or nearly all of them would fall in the middle.
  const ahead4 = (k: number) => {
    const next = beats.slice(k, k + 4);
    return next.reduce((s, b) => s + b.energy, 0) / next.length;
  };
  const sorted = (o.like ? beats.map((_, k) => ahead4(k)) : music.beats.map((b) => b.energy)).sort((a, b) => a - b);
  const [quiet, loud] = [sorted[Math.floor(sorted.length / 4)] ?? 0, sorted[Math.floor((sorted.length * 3) / 4)] ?? 1];
  const beatSec = music.beats.length > 1 ? (music.beats.at(-1)!.time - music.beats[0]!.time) / (music.beats.length - 1) : 0;
  const like = o.like && beatSec > 0 ? likeLimits(o.like, beatSec) : null;
  const { min, max } = like ?? PACES[o.pace ?? "standard"];
  let at = 0;
  let i = 0;
  while (i < beats.length) {
    const energy = ahead4(i);
    let n = loud <= quiet ? 4 : energy >= loud ? 2 : energy > quiet ? 4 : 8;
    if (like) n = like.beats[n === 2 ? "loud" : n === 4 ? "middle" : "quiet"];
    else n = (o.fast ? (n === 8 ? 4 : 2) : n) * PACES[o.pace ?? "standard"].beats;
    // At least `min`, at most `max` (MIN_SLOT_SEC and MAX_SHOT_SEC unless a film or a pace moves them; one beat may already be longer at very slow tempos).
    while (i + n < beats.length && beats[i + n - 1]!.time - at < min) n++;
    while (n > 1 && beats[Math.min(i + n, beats.length) - 1]!.time - at > max) n--;
    const j = Math.min(i + n, beats.length) - 1;
    slots.push({ start: r3(at), end: r3(beats[j]!.time), energy: r3(energy), inner: beats.slice(i, j).map((b) => b.time) });
    at = beats[j]!.time;
    i = j + 1;
  }
  const out = slots.filter((s) => s.end - s.start > 0);
  const [before, last] = [out.at(-2), out.at(-1)];
  if (before && last && last.end - last.start < min && last.end - before.start <= max + 0.001) {
    before.inner.push(last.start, ...last.inner);
    before.end = last.end;
    out.pop();
  } else if (before && last && last.end - last.start < min) {
    // Too long together: the cut between them moves to an earlier beat, so the last shot does not flash by (0.9 s where
    // set-small's first song ends).
    const at = before.inner.filter((t) => t - before.start >= min && last.end - t >= min).at(-1);
    if (at !== undefined) {
      last.inner = [...before.inner.filter((t) => t > at), before.end, ...last.inner];
      before.inner = before.inner.filter((t) => t < at);
      last.start = before.end = at;
    }
  }
  return out;
}

export interface Slot {
  start: number;
  end: number;
  energy?: number;
  /** Which song of the playlist it is cut to. */
  song?: number;
  /** Beat times strictly inside, where the slot can be split when no shot is long enough. */
  inner?: number[];
}

/**
 * Fills every slot with a shot, so the picture never drifts from the song: the slots go in runs to moments of the shoot
 * in recording order (see the top of this file). A slot its moment cannot fill takes the nearest unused shot in the
 * shoot that fits; else another stretch of a long, steady shot of its moment (MAX_STRETCHES); else it is split at a beat; as a last resort a shot is used again (and says so).
 */
export function pickShots(shots: Shot[], slots: Slot[]): { shot: Shot; slot: Slot; why: string }[] {
  const picks: { shot: Shot; slot: Slot; why: string }[] = [];
  if (!shots.length || !slots.length) return picks;
  const len = (s: { start: number; end: number }) => s.end - s.start;
  const fits = (shot: Shot, slot: Slot) => len(shot) >= len(slot) - 0.001;
  const shortest = Math.min(...slots.map(len));
  const value = (s: Shot) => s.score - (s.doubtful ? DOUBT : 0);
  const index = new Map(shots.map((s, i) => [s, i]));
  const byTime = (a: Shot, b: Shot) => index.get(a)! - index.get(b)!;
  const moments: Shot[][] = [];
  shots.forEach((s, i) => (i === 0 || s.moment !== shots[i - 1]!.moment ? moments.push([s]) : moments.at(-1)!.push(s)));
  const usable = (m: Shot[]) => m.filter((s) => !s.flagged && len(s) >= shortest - 0.001);
  const candidates = moments.filter((m) => usable(m).length);
  // Spread over the trip: runs of about equal weight, the strongest moment of each (a moment with fewer than
  // PER_MOMENT shots is weaker: it cannot fill its share).
  const count = Math.max(1, Math.min(candidates.length, Math.round(slots.length / PER_MOMENT)));
  const strength = (m: Shot[]) => usable(m).map(value).sort((a, b) => b - a).slice(0, PER_MOMENT).reduce((a, x) => a + x, 0) / PER_MOMENT;
  const weights = candidates.map((m) => Math.sqrt(usable(m).length));
  const sum = weights.reduce((a, w) => a + w, 0) || 1;
  const runs: Shot[][][] = Array.from({ length: count }, () => []);
  candidates.reduce((at, m, i) => (runs[Math.min(count - 1, Math.floor(((at + weights[i]! / 2) / sum) * count))]!.push(m), at + weights[i]!), 0);
  const chosen = runs.flatMap((r) => r.sort((a, b) => strength(b) - strength(a)).slice(0, 1));
  // As many slots each, no more than a moment has shots; then no more than its shots' length gives as stretches (the rest
  // go to the others). Sharing the rest equally, whatever footage a moment had, sent small moments to other days for
  // shots (set-small at 10 min: 151 of 204 shots under a chapter title of another time).
  const sizes = chosen.map(() => 0);
  const mean = slots.reduce((a, s) => a + len(s), 0) / slots.length;
  // Steady, certain shots only: more of a misfire or a swinging camera is no help.
  const steady = (s: Shot) => !s.flagged && !s.doubtful && (s.shake ?? 0) < SHAKY;
  const stretchesIn = chosen.map((m) => usable(m).reduce((a, s) => a + (steady(s) && len(s) >= 2 * mean + MIN_STRETCH_GAP_SEC ? MAX_STRETCHES : 1), 0));
  for (let k = 0; k < slots.length; k++) {
    const under = (most: (j: number) => number) => sizes.map((n, j) => j).filter((j) => sizes[j]! < most(j));
    const whole = under((j) => usable(chosen[j]!).length);
    const open = whole.length ? whole : under((j) => stretchesIn[j]!);
    const j = (open.length ? open : sizes.map((n, j) => j)).sort((a, b) => sizes[a]! - sizes[b]! || a - b)[0];
    if (j !== undefined) sizes[j]!++;
  }
  const describe = (s: Shot, first = false) =>
    `${first ? "Opens a moment of the shoot: " : ""}${s.tag ? `${s.tag}, ` : ""}${s.framing ?? "shot"}; quality ${s.score.toFixed(2)}.${s.flagged ? ` Measured: ${s.flagged}; no other shot fitted: check it.` : s.doubtful ? ` The local model thought it may be unusable (${s.doubtful}): check it.` : ""}`;
  const used = new Set<Shot>();
  const uses = new Map<Shot, number>();
  // Seconds of each shot the picks take; what is left can be another stretch (set-small: 34 of its 50 scenes were
  // over 10 s, and a scene giving one 2–5 s shot made 18 minutes of footage fill 2 minutes).
  const booked = new Map<Shot, number>();
  const shown = new Map<Shot, number>();
  const room = (s: Shot) => len(s) - (booked.get(s) ?? 0) - MIN_STRETCH_GAP_SEC * ((shown.get(s) ?? 1) - 1);
  const queue: { slot: Slot; near: number; moment?: number; until?: number; shot?: Shot; why?: string }[] = [];
  let k = 0;
  chosen.forEach((m, j) => {
    const block = slots.slice(k, (k += sizes[j]!));
    // Its best shots: a clip each and no look-alikes first.
    const pool = usable(m).sort((a, b) => value(b) - value(a));
    const taken: Shot[] = [];
    for (const pass of [0, 1, 2])
      for (const s of pool) {
        if (taken.length >= block.length || taken.includes(s)) continue;
        const sameClip = taken.some((t) => t.clipId === s.clipId);
        if (pass < 2 && sameClip) continue;
        if (pass < 1 && taken.some((t) => cosine(t.look, s.look) > LOOKS_ALIKE)) continue;
        taken.push(s);
      }
    // The widest first, then in recording order.
    const rank = (s: Shot) => FRAMING_RANK[s.framing ?? ""] ?? 1;
    // Not a later scene of a clip that also gives an earlier one: that clip would run backwards.
    const later = (s: Shot) => taken.some((t) => t.clipId === s.clipId && t.start < s.start);
    const opener = taken.filter((s) => !s.doubtful && !later(s)).sort((a, b) => rank(a) - rank(b) || byTime(a, b))[0];
    const left = [...(opener ? [opener] : []), ...taken.filter((s) => s !== opener).sort(byTime)];
    block.forEach((slot, b) => {
      const i = left.findIndex((s) => fits(s, slot));
      const shot = i >= 0 ? left.splice(i, 1)[0] : undefined;
      if (shot) {
        used.add(shot);
        shown.set(shot, 1);
        booked.set(shot, len(slot)); // counted now: a stretch taken before its turn must leave this room
      }
      queue.push({ slot, near: index.get(m[0]!)!, moment: m[0]!.moment, until: chosen[j + 1]?.[0]!.moment, ...(shot && { shot, why: describe(shot, b === 0) }) });
    });
  });
  for (const slot of slots.slice(k)) queue.push({ slot, near: index.get(chosen.at(-1)?.[0] ?? shots[0]!)!, moment: chosen.at(-1)?.[0]!.moment });
  while (queue.length) {
    const q = queue.shift()!;
    if (q.shot) {
      picks.push({ shot: q.shot, slot: q.slot, why: q.why! });
      continue;
    }
    const prev = picks.at(-1)?.shot;
    const near = (a: Shot, b: Shot) => Math.abs(index.get(a)! - q.near) - Math.abs(index.get(b)! - q.near);
    const free = shots.filter((s) => fits(s, q.slot) && !used.has(s) && (picks.length || !s.doubtful));
    // The nearest in the shoot, not the clip just shown; nearly black shots only after all others.
    const best = (xs: Shot[]) => xs.filter((s) => !prev || s.clipId !== prev.clipId).sort(near)[0] ?? xs.sort(near)[0];
    // Unused shots that keep the cut in trip order (its moment up to the next chosen one) first, then another stretch of
    // a long shot of its moment, and only then shots from elsewhere (set-small: unused shots from the last day came in
    // early, and the chapters went back and forth); a nearly black shot last.
    const fresh = free.filter((s) => !s.flagged);
    const next = queue[0]?.shot;
    const spare = shots.filter((s) => used.has(s) && steady(s) && shown.get(s)! < MAX_STRETCHES && s.clipId !== prev?.clipId && s.clipId !== next?.clipId && room(s) >= len(q.slot) + MIN_STRETCH_GAP_SEC - 0.001);
    const between = (s: Shot) => q.moment === undefined || ((s.moment ?? 0) >= q.moment && (q.until === undefined || (s.moment ?? 0) < q.until));
    const here = (s: Shot) => s.moment === q.moment;
    const [kind, pick] = ([["new", best(fresh.filter(between))], ["more", best(spare.filter(here))], ["new", best(fresh)], ["new", picks.length ? best(free.filter((s) => s.flagged)) : undefined]] as const).find(([, s]) => s) ?? [];
    if (pick) {
      used.add(pick);
      shown.set(pick, (shown.get(pick) ?? 0) + 1);
      booked.set(pick, (booked.get(pick) ?? 0) + len(q.slot));
      picks.push({ shot: pick, slot: q.slot, why: kind === "new" ? describe(pick) : `${pick.tag ? `${pick.tag}, ` : ""}${pick.framing ?? "shot"}; another stretch of a long shot already in the cut, none of it shown before.` });
      continue;
    }
    // Split only when no shot fits it whole: splitting to use up short shots made them flash by a beat at a time
    // (set-small, 10 min: 774 shots, median 0.62 s; then 0.9 s of a tunnel between two rooms). createMontage shortens.
    if (q.slot.inner?.length && !shots.some((s) => fits(s, q.slot))) {
      const at = q.slot.inner[Math.floor(q.slot.inner.length / 2)]!;
      queue.unshift({ ...q, slot: { ...q.slot, end: at, inner: q.slot.inner.filter((t) => t < at) } }, { ...q, slot: { ...q.slot, start: at, inner: q.slot.inner.filter((t) => t > at) } });
      continue;
    }
    // The shot used least often, then the nearest; not the clip just shown.
    const often = (a: Shot, b: Shot) => (uses.get(a) ?? 0) - (uses.get(b) ?? 0) || near(a, b);
    const fit = shots.filter((s) => fits(s, q.slot) && !s.flagged);
    const again = (fit.filter((s) => !prev || s.clipId !== prev.clipId).sort(often)[0] ?? fit.sort(often)[0]) ?? shots.filter((s) => fits(s, q.slot))[0];
    if (again) uses.set(again, (uses.get(again) ?? 0) + 1);
    if (again) picks.push({ shot: again, slot: q.slot, why: `${again.tag ? `${again.tag}, ` : ""}${again.framing ?? "shot"}; used again: no other shot is long enough.` });
  }
  // A shot taken from another moment trades places with later ones until the cut follows the trip again, and the shots of
  // one clip until it runs forward, where both have the footage for the other's slot.
  const trades = (p: (typeof picks)[number], to: (typeof picks)[number]) =>
    !p.why.includes("used again") && room(p.shot) + len(p.slot) >= len(to.slot) - 0.001 && (to !== picks[0] || !(p.shot.doubtful || p.shot.flagged));
  for (let i = 0; i < picks.length; i++)
    for (let j = i + 1; j < picks.length; j++) {
      const [a, b] = [picks[i]!, picks[j]!];
      const backwards = (a.shot.moment ?? 0) > (b.shot.moment ?? 0) || (a.shot.clipId === b.shot.clipId && a.shot.start > b.shot.start);
      if (!backwards || !trades(a, b) || !trades(b, a)) continue;
      booked.set(a.shot, booked.get(a.shot)! - len(a.slot) + len(b.slot));
      booked.set(b.shot, booked.get(b.shot)! - len(b.slot) + len(a.slot));
      [picks[i], picks[j]] = [{ ...b, slot: a.slot }, { ...a, slot: b.slot }];
    }
  return picks;
}

/**
 * The songs a cut plays and its slots. A cut no longer than the first song plays that song's loudest stretch. A longer
 * one (a long video) plays the songs back to back, each cut on its own beats; a song's last slot runs to the end of
 * what it plays, so the next song starts exactly where its picture does. The last song may be cut short.
 */
export function playlistSlots(songs: Music[], length?: number, like?: FilmRhythm["shotSec"], pace?: Pacing): { songs: Song[]; slots: (Slot & { energy: number; inner: number[]; song: number })[] } {
  const total = songs.reduce((s, m) => s + m.durationSec, 0);
  const want = Math.min(length ?? total, total);
  const first = songs[0]!;
  if (want <= first.durationSec + 0.001) {
    const from = songSection(first, want);
    return { songs: [{ file: first.file, durationSec: first.durationSec, bpm: first.bpm, start: from, at: 0 }], slots: beatSlots(first, want, from, { fast: want <= SHORT_CUT_SEC, like, pace }).map((s) => ({ ...s, song: 0 })) };
  }
  const out: { songs: Song[]; slots: (Slot & { energy: number; inner: number[]; song: number })[] } = { songs: [], slots: [] };
  let at = 0;
  for (const [k, song] of songs.entries()) {
    const use = Math.min(song.durationSec, want - at);
    if (use < MIN_SHOT_SEC * 2) break;
    const slots = beatSlots(song, use, 0, { like, pace });
    if (!slots.length) break;
    const last = slots.at(-1)!;
    if (use - last.end <= MAX_SHOT_SEC) last.end = r3(use);
    const played = last.end;
    out.slots.push(...slots.map((s) => ({ ...s, start: r3(s.start + at), end: r3(s.end + at), inner: s.inner.map((t) => r3(t + at)), song: k })));
    out.songs.push({ file: song.file, durationSec: song.durationSec, bpm: song.bpm, start: 0, at: r3(at), length: played });
    at += played;
  }
  return out;
}

/** A cut that moves 20 minutes or more in recording time is a change of place or time of day. */
const NEW_PLACE_MIN = 20;
const DISSOLVE_MAX_SEC = 0.5;

/**
 * Hard cuts on the beat, except where a dissolve means something: a change of place or time (recording times
 * NEW_PLACE_MIN apart, when they are reliable) or the song's quiet passages (both slots below QUIET). A dissolve is
 * centred on the cut, as long as one beat, at most DISSOLVE_MAX_SEC and a third of either shot, and only where both
 * shots have the footage for it (half on each side); otherwise the cut stays hard.
 */
export function planTransitions(
  picks: { shot: Shot; slot: { start: number; end: number; energy?: number; song?: number } }[],
  segments: { start: number; end: number }[],
  /** `bpm`: the tempo at each cut (the song playing there). `chapters`: where chapters start; a change of place
   * dissolves only there (with many places in a short cut, a dissolve every few shots is too many). */
  o: { bpm: number | ((i: number) => number); recorded?: (clipId: string) => number | null; chapters?: Set<number> },
): ({ type: "dissolve"; sec: number; why: string } | null)[] {
  return picks.map((p, i) => {
    if (i === 0) return null;
    const prev = picks[i - 1]!;
    const [a, b] = [segments[i - 1]!, segments[i]!];
    const [ta, tb] = [o.recorded?.(prev.shot.clipId) ?? null, o.recorded?.(p.shot.clipId) ?? null];
    const gap = ta !== null && tb !== null ? Math.abs(tb - ta) / 60_000 : 0;
    const why =
      (p.slot.song ?? 0) !== (prev.slot.song ?? 0) ? "the next song begins"
      : gap >= NEW_PLACE_MIN && (!o.chapters || o.chapters.has(i)) ? `new place or time (${gap >= 90 ? `${(gap / 60).toFixed(1)} h` : `${Math.round(gap)} min`} later)`
      : (prev.slot.energy ?? 1) < QUIET && (p.slot.energy ?? 1) < QUIET ? "quiet passage of the song"
      : null;
    // Not into itself: a slow pan over its own frames a moment later is a double image.
    if (!why || prev.shot.clipId === p.shot.clipId) return null;
    const bpm = typeof o.bpm === "number" ? o.bpm : o.bpm(i);
    const sec = r3(Math.min(DISSOLVE_MAX_SEC, 60 / bpm, (a.end - a.start) / 3, (b.end - b.start) / 3));
    const fits = prev.shot.end - a.end >= sec / 2 - 0.0005 && b.start - p.shot.start >= sec / 2 - 0.0005;
    return fits && sec > 0.05 ? { type: "dissolve", sec, why } : null;
  });
}

export const MIN_CHAPTER_SEC = 30;

/**
 * Chapters of a montage: where the shoot moves on by NEW_PLACE_MIN or more (another day, place or time of day), the
 * longest gaps first, each chapter at least MIN_CHAPTER_SEC of the cut (`lengths`: each segment's seconds), so a
 * 3-minute cut of a 9-day trip gets a few chapters, not 37. Titled `title(clipId)` (the local recording time), else
 * the recording time in UTC. Empty without reliable recording times.
 */
export function chapterStarts(
  clipIds: string[],
  recorded: (clipId: string) => number | null,
  lengths: number[] = clipIds.map(() => MIN_CHAPTER_SEC),
  title: (clipId: string) => string | null = () => null,
): NonNullable<CutPlan["chapters"]> {
  const t = clipIds.map((id) => recorded(id));
  if (t[0] === null || t[0] === undefined) return [];
  const at = lengths.reduce<number[]>((a, l) => [...a, a.at(-1)! + l], [0]);
  // Only where everything before was recorded earlier and everything after later, or a title names a time its shots
  // are not from (set-small: one shot of the last day, shown early, gave its date to the 140 shots of other days after it).
  const known = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);
  const gaps = t
    .map((x, i) => ({ i, gap: i > 0 && x !== null ? Math.min(...known(t.slice(i))) - Math.max(...known(t.slice(0, i))) : 0 }))
    .filter((g) => g.gap >= NEW_PLACE_MIN * 60_000)
    .sort((a, b) => b.gap - a.gap);
  const starts = [0];
  for (const { i } of gaps) {
    const before = Math.max(...starts.filter((s) => s < i));
    const after = Math.min(clipIds.length, ...starts.filter((s) => s > i));
    if (at[i]! - at[before]! >= MIN_CHAPTER_SEC && at[after]! - at[i]! >= MIN_CHAPTER_SEC) starts.push(i);
  }
  // Titled by the earliest of its shots: the first one shown is the widest, not the first recorded.
  return starts.sort((a, b) => a - b).map((i, k) => {
    const first = t.reduce<number>((a, x, n) => (n >= i && n < (starts[k + 1] ?? t.length) && x !== null && x < t[a]! ? n : a), i);
    return { segment: i, title: title(clipIds[first]!) ?? new Date(t[first]!).toISOString().slice(0, 16).replace("T", " ") };
  });
}

export interface MontageOptions {
  lang?: string;
  /** Seconds; default: all the songs, one after another. */
  length?: number;
  /** Default: the brief's, else 16:9. */
  aspect?: EditParams["aspect"];
  /** Shot lengths from a finished film (`measureFilmPacing`); default: the brief's (`brief --like`), else the rules'. */
  like?: FilmPacing;
  /** How long the shots hold, the same choice of shots; goes before the brief's `like`. Not with `like`. */
  pace?: Pacing;
  /** Replace an existing cut_plan.json (backed up). */
  force?: boolean;
  /** Where the narrower frame goes on each shot (vertical from landscape); default: the local models. */
  reframer?: Reframer;
  modelsDir?: string;
  /** Told before a model is downloaded. */
  log?: (s: string) => void;
  /** A model downloaded on first use (the one that finds each shot's subject, for another shape than the footage's). */
  onDownload?: (e: DownloadEvent) => void;
  createdAt?: string;
}

/** Plans a montage from manifest.json, content.json and music.json, and writes it as cut_plan.json. */
export async function createMontage(manifestPath: string, o: MontageOptions = {}) {
  const workDir = manifestDir(manifestPath);
  const planPath = join(workDir, CUT_PLAN_FILE);
  if (!existsSync(join(workDir, MUSIC_FILE))) throw new Error("No music.json: run `siftcut music <folder> <song>` first.");
  if (existsSync(planPath) && !o.force) throw new Error(`${planPath} already exists. Your cut is unchanged. To replace it, run siftcut montage ${JSON.stringify(manifestPath)} --force (backs up the current cut to ${CUT_PLAN_BACKUP_FILE}).`);
  const manifest = await readManifest(manifestPath);
  const playlist = await readPlaylist(join(workDir, MUSIC_FILE));
  const content = existsSync(join(workDir, CONTENT_FILE)) ? await readContent(join(workDir, CONTENT_FILE)) : null;
  const brief = existsSync(join(workDir, EDIT_BRIEF_FILE)) ? await readEditBrief(join(workDir, EDIT_BRIEF_FILE)) : null;
  const params: EditParams = {
    ...(brief?.params ?? { pacing: "standard", ...PACING_TABLE.standard, dropRetakes: false, keepFillers: true, order: "time", targetDurationSec: null, aspect: "16:9" }),
    ...(o.aspect && { aspect: o.aspect }),
    ...(o.pace && { pacing: o.pace, ...PACING_TABLE[o.pace] }),
  };
  const warnings: string[] = [];
  const zh = o.lang === "zh";
  /** One warning, in the language asked for. */
  const warn = (en: string, cn: string) => warnings.push(zh ? cn : en);
  if (!content) warn("No content.json: run `siftcut tag` first, or shots are picked without knowing what they show.", "没有 content.json：请先运行 `siftcut tag`，否则选镜头时不知道画面里是什么。");
  for (const m of playlist) if (m.beats.length < 4) warn(`No steady beat was found in ${basename(m.file)}: cuts will not follow the music.`, `${basename(m.file)} 里没有找到稳定的节拍：切点不会跟着音乐走。`);
  const { clips, fellBack } = sortClips(manifest.clips, "time");
  if (fellBack) warn("Some clips have no reliable recording time, so the shoot is ordered by file name.", "部分素材没有可靠的拍摄时间，所以按文件名排列拍摄顺序。");

  const turned = await doubtedTurns(clips, async (file) => (await probeColor(file, resolveToolPaths())).camera);
  if (turned.size)
    warn(`${turned.size} clip${turned.size === 1 ? " carries" : "s carry"} a rotation mark from a camera that often gets it wrong, so the picture may lie on its side: ${[...turned].slice(0, 6).join(", ")}${turned.size > 6 ? ", …" : ""}. They are used only where nothing else fits; look at them before using them.`,
      `${turned.size} 段素材带着旋转标记，而这类相机的标记常常是错的，画面可能是侧躺的：${[...turned].slice(0, 6).join("、")}${turned.size > 6 ? "……" : ""}。只在没有别的镜头可用时才会用到它们，用之前请先看一眼。`);
  const shots = montageShots(content, clips, turned);
  const recorded = (clipId: string) => {
    const t = manifest.clips.find((c) => c.id === clipId)?.creationTime;
    return !fellBack && t?.valid && t.value ? Date.parse(t.value) : null;
  };
  // Moments: recording gaps of NEW_PLACE_MIN; without recording times, every PER_MOMENT clips in file-name order.
  let [moment, clipsIn] = [0, 1];
  shots.forEach((s, i) => {
    const prev = shots[i - 1];
    if (prev && prev.clipId !== s.clipId) {
      const [a, b] = [recorded(prev.clipId), recorded(s.clipId)];
      if (a !== null && b !== null ? b - a >= NEW_PLACE_MIN * 60_000 : clipsIn >= PER_MOMENT) [moment, clipsIn] = [moment + 1, 0];
      clipsIn++;
    }
    s.moment = moment;
  });
  const film = o.pace ? o.like : o.like ?? brief?.like;
  if (o.pace && brief?.like && !o.like) warn("Explicit --pace takes precedence over the brief's --like.", "明写的 --pace 优先于简报里的 --like。");
  let like = film?.rhythm?.shotSec;
  if (film && like && like.median > LIKE_MAX_SEC) {
    warn(`${basename(film.file)} holds its shots ${like.median} s (median): a talking film's rhythm, not a montage's. Shot lengths follow the song only.`,
      `${basename(film.file)} 的镜头中位长度是 ${like.median} 秒：这是口播片的节奏，不是混剪的。镜头长度只跟着歌走。`);
    like = undefined;
  }
  if (o.like && !o.like.rhythm) warn(`Too few picture changes were found in ${basename(o.like.file)} to take its rhythm: shot lengths follow the song only.`, `${basename(o.like.file)} 里找到的画面切换太少，学不到它的节奏：镜头长度只跟着歌走。`);
  let { songs, slots } = playlistSlots(playlist, o.length, like, o.pace);
  let picks = pickShots(shots, slots);
  // Shorter rather than the same shots again (the maintainer's choice, 2026-12-16: set-small, 33 clips cut to 10 min,
  // showed 158 of 207 shots twice or more, and its chapters jumped back and forth between days). Each try asks for as
  // long as the shots shown once filled.
  const again = (p: typeof picks) => p.filter((x) => x.why.includes("used again") || x.shot.flagged);
  const asked = picks.reduce((s, p) => s + p.slot.end - p.slot.start, 0);
  for (let tries = 0, ask = asked, now = picks; tries < 40 && again(picks).length; tries++) {
    const once = now.reduce((s, p) => s + (again([p]).length ? 0 : p.slot.end - p.slot.start), 0);
    // A shorter cut can need a shot again where a longer one did not (other slots), so it goes on, not stopping there.
    ask = Math.min(once, ask - MIN_SLOT_SEC);
    if (ask < MIN_SHOT_SEC * 2) break;
    const shorter = playlistSlots(playlist, ask, like, o.pace);
    now = pickShots(shots, shorter.slots);
    if (!now.length) break;
    if (again(now).length >= again(picks).length) continue;
    ({ songs, slots } = shorter);
    picks = now;
  }
  const shortened = picks.reduce((s, p) => s + p.slot.end - p.slot.start, 0) < asked - 1;
  const shakes = new Map(clips.map((c) => [c.id, c.measures.video?.shake ?? []]));
  // A shot taken more than once (not "used again") shows its stretches in cut order, evenly spaced, none overlapping.
  const once = picks.map((p, i) => (p.why.includes("used again") ? -1 : i)).filter((i) => i >= 0);
  const stretches = new Map<Shot, number[]>();
  for (const i of once) stretches.set(picks[i]!.shot, [...(stretches.get(picks[i]!.shot) ?? []), i]);
  const segments: CutPlan["segments"] = picks.map(({ shot, slot, why }, i) => {
    const d = slot.end - slot.start;
    const mine = stretches.get(shot) ?? [];
    const k = mine.indexOf(i);
    const start = mine.length > 1 && k >= 0
      ? stretchStarts(shot, mine.map((j) => picks[j]!.slot.end - picks[j]!.slot.start))[k]!
      : steadiest(shakes.get(shot.clipId) ?? [], shot, d);
    return { clipId: shot.clipId, sentenceIds: [], start: r3(start), end: r3(start + d), reason: why, confidence: 0.7, takeRank: null, alternatives: [], review: false };
  });
  const local = (clipId: string) => {
    const c = manifest.clips.find((x) => x.id === clipId);
    return c ? localRecordingTime(c.file, c.creationTime) : null;
  };
  const chapters = chapterStarts(picks.map((p) => p.shot.clipId), recorded, segments.map((s) => s.end - s.start), local);
  const bpm = (i: number) => playlist[(picks[i]?.slot as Slot | undefined)?.song ?? 0]?.bpm ?? playlist[0]!.bpm;
  planTransitions(picks, segments, { bpm, recorded, chapters: new Set(chapters.map((c) => c.segment)) }).forEach((t, i) => {
    if (!t) return;
    segments[i]!.transition = { type: t.type, sec: t.sec };
    segments[i]!.reason += ` Dissolves in: ${t.why}.`;
  });
  // A frame narrower than the footage follows each shot's subject, judged on the thumbnails of the part used (else the
  // nearest one); where a crop would cut the subject or someone in two, the whole frame over a blurred copy.
  const target = { 16: { width: 16, height: 9 }, 9: { width: 9, height: 16 }, 1: { width: 1, height: 1 } }[Number(params.aspect.split(":")[0]) as 16 | 9 | 1];
  let reframer = o.reframer;
  for (const s of segments) {
    const clip = manifest.clips.find((c) => c.id === s.clipId)!;
    const turned = Math.abs(clip.video!.rotation) % 180 === 90;
    const shown = turned ? { width: clip.video!.height, height: clip.video!.width } : { width: clip.video!.width, height: clip.video!.height };
    const width = windowWidth(shown, target);
    if (width >= 0.999 || shown.width <= shown.height) continue;
    const frames = content?.clips.find((c) => c.clipId === s.clipId)?.frames ?? [];
    const middle = (s.start + s.end) / 2;
    const inside = frames.filter((f) => f.time >= s.start && f.time <= s.end);
    const nearest = frames.reduce<(typeof frames)[number] | undefined>((a, f) => (!a || Math.abs(f.time - middle) < Math.abs(a.time - middle) ? f : a), undefined);
    const use = inside.length ? inside.filter((_, i) => inside.length <= MAX_FRAMES || [0, Math.floor(inside.length / 2), inside.length - 1].includes(i)) : nearest ? [nearest] : [];
    if (!use.length) continue;
    reframer ??= await loadReframer({ modelsDir: o.modelsDir, log: o.log, onDownload: o.onDownload });
    const placed = await reframer.place(use.map((f) => join(workDir, f.file)), width);
    if ("fit" in placed) {
      s.fit = placed.fit;
      s.reason += ` ${params.aspect}: ${placed.why}.`;
    } else {
      s.frameX = Math.round(placed.x * 1000) / 1000;
      s.reason += ` ${params.aspect} frame ${placed.why} (${Math.round(placed.x * 100)}% across).`;
    }
  }
  if (shortened) {
    const cut = picks.reduce((s, p) => s + p.slot.end - p.slot.start, 0);
    warnings.push(o.lang === "zh"
      ? `不重复使用镜头时可剪约 ${cut.toFixed(0)} 秒，短于${o.length ? `目标 ${o.length}` : `配乐时长 ${asked.toFixed(0)}`} 秒。要剪得更长，请补充素材。`
      : `The usable footage fills about ${cut.toFixed(0)} s without showing a shot twice, so the cut is that long, not ${o.length ? `the ${o.length} s asked for` : `the ${asked.toFixed(0)} s of music`}: add footage for a longer cut.`);
  } else if (songs.length < playlist.length) warn(`${playlist.length - songs.length} of the ${playlist.length} songs did not fit the length asked for.`, `${playlist.length} 首歌里有 ${playlist.length - songs.length} 首放不进要求的时长。`);
  const repeats = picks.filter((p) => p.why.includes("used again")).length;
  if (repeats) warn(`${repeats} shot${repeats === 1 ? " is" : "s are"} used more than once: the usable footage is short for this length. Use --length, or a shorter song.`, `有 ${repeats} 个镜头用了不止一次：可用素材撑不起这个时长。请用 --length 缩短，或换一首短一点的歌。`);
  const total = segments.reduce((s, x) => s + x.end - x.start, 0);
  const songsSec = playlist.reduce((s, m) => s + m.durationSec, 0);
  if (o.length && total < o.length - 1 && !shortened)
    if (songsSec < o.length - 1) warn(`The songs last ${songsSec.toFixed(1)} s in all, short of the ${o.length} s asked for: add a song for a longer cut.`, `这些歌一共 ${songsSec.toFixed(1)} 秒，短于要求的 ${o.length} 秒：要剪得更长，请再加一首歌。`);
    else warn(`Only ${total.toFixed(1)} s of usable shots fit the beats, short of the ${o.length} s asked for.`, `能卡上节拍的可用镜头只有 ${total.toFixed(1)} 秒，短于要求的 ${o.length} 秒。`);
  const used = new Set(segments.map((s) => s.clipId));
  const dropped: CutPlan["dropped"] = manifest.clips
    .filter((c) => !used.has(c.id))
    .map((c) => {
      const why = unusableClip(c);
      const own = shots.filter((s) => s.clipId === c.id);
      const allBad = !why && own.length > 0 && own.every((s) => s.flagged);
      return {
        clipId: c.id, sentenceIds: [],
        reason: why ?? (allBad ? `Measured: ${[...new Set(own.map((s) => s.flagged))].join(", ")} throughout.` : "Not picked: other shots fit the song better."),
        ...((why || allBad) && { badFootage: true }),
      };
    });
  const plan = CutPlanSchema.parse({
    schema: "siftcut.cut_plan", version: 1, createdAt: o.createdAt ?? new Date().toISOString(), briefPresetId: brief?.presetId ?? "montage",
    params, targetDurationSec: o.length ?? null, segments, dropped, keepPauses: [], pauses: [], totalDurationSec: r3(total),
    kind: "montage", music: songs, ...(chapters.length > 1 && { chapters }),
  } satisfies CutPlan);
  const problems = validateCutPlan(plan, await loadContext(manifestPath));
  if (problems.length) throw new Error(`The montage is not valid, so nothing was written (this is a bug):\n${problems.map((p) => `  ${p.at}: ${p.message}`).join("\n")}`);
  const backupPath = o.force && existsSync(planPath) ? join(workDir, CUT_PLAN_BACKUP_FILE) : null;
  await savePlan(planPath, plan, { backup: backupPath });
  const lengths = segments.map((x) => x.end - x.start);
  const rhythm = film && like && lengths.length ? { film: film.file, wanted: like, got: { p25: quantile(lengths, 0.25), median: quantile(lengths, 0.5), p75: quantile(lengths, 0.75) } } : null;
  return { plan, planPath, backupPath, warnings, shots: shots.length, rhythm };
}
