import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import type { CutPlan } from "../src/plan/schema.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_LABELS, tagContent, type ClipModel, type Content } from "../src/content/index.ts";
import { exportCutPlan } from "../src/export/index.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { MAX_SHOT_SEC, MAX_STRETCHES, MIN_SHOT_SEC, MIN_SLOT_SEC, PER_MOMENT, TURNED_WHY, beatSlots, chapterStarts, createMontage, doubtedTurns, montageShots, pickShots, planTransitions, playlistSlots, songSection, steadiest, steadiness, stretchStarts, type Shot } from "../src/montage/index.ts";
import { clampCenter, placeWindow, windowWidth } from "../src/content/reframe.ts";
import { setMusic, type Music } from "../src/music/index.ts";
import { checkCutPlan, readCutPlan } from "../src/plan/index.ts";
import { getCandidates, getMontage, replaceShots } from "../src/director/montage.ts";
import { scanFolder } from "../src/scan.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

const beatsAt = (bpm: number, seconds: number, energy: (t: number) => number) =>
  Array.from({ length: Math.floor((seconds * bpm) / 60) }, (_, i) => ({ time: ((i + 1) * 60) / bpm, energy: energy(((i + 1) * 60) / bpm) }));

describe("beat slots", () => {
  it("cut on beats: 8 beats when quiet, 4 in between, 2 when loud, never under 2 s", () => {
    const beats = beatsAt(120, 30, (t) => (t < 10 ? 0.1 : t < 20 ? 0.5 : 0.9));
    const slots = beatSlots({ beats, durationSec: 30 }, 30);
    for (const s of slots) expect(Math.round(s.end * 2), `${s.end} is a beat`).toBe(s.end * 2);
    const lengths = (from: number, to: number) => [...new Set(slots.filter((s) => s.start >= from && s.end <= to).map((s) => s.end - s.start))];
    expect(lengths(0.5, 9)).toEqual([4]); // 8 beats of 0.5 s
    expect(lengths(11, 19)).toEqual([2]);
    expect(lengths(21, 30)).toEqual([2]); // 2 beats would be 1 s: too short to see
    // A last slot too short to see joins the one before.
    const odd = beatSlots({ beats: beatsAt(120, 31, () => 0.9), durationSec: 31 }, 31);
    expect(odd.at(-1)).toMatchObject({ end: 31 });
    expect(odd.at(-1)!.end - odd.at(-1)!.start).toBeGreaterThanOrEqual(MIN_SLOT_SEC);
    expect(slots.at(-1)!.end).toBe(30);
    expect(slots[0]!.start).toBe(0);
  });

  it("judge loud and quiet against the song itself, and cut a short one step faster", () => {
    // An evenly loud song (lofi): every beat between 0.7 and 0.95. Its quietest quarter gets 8 beats; the rest 4 (2
    // beats, its loudest quarter's, would be under 2 s). A short cut: 4 throughout.
    const beats = beatsAt(120, 120, (t) => 0.7 + 0.25 * ((Math.sin(t / 7) + 1) / 2));
    const lengths = new Set(beatSlots({ beats, durationSec: 120 }, 120).slice(0, -1).map((s) => Math.round((s.end - s.start) / 0.5)));
    expect([...lengths].sort()).toEqual([4, 8]);
    const fast = new Set(beatSlots({ beats, durationSec: 120 }, 120, 0, { fast: true }).slice(0, -1).map((s) => Math.round((s.end - s.start) / 0.5)));
    expect([...fast].sort()).toEqual([4]);
    // A song with no loud or quiet part at all: 4 beats throughout.
    const flat = beatSlots({ beats: beatsAt(100, 30, () => 0.5), durationSec: 30 }, 30);
    expect(new Set(flat.slice(0, -1).map((s) => Math.round((s.end - s.start) / 0.6)))).toEqual(new Set([4]));
  });

  it("hold longer when relaxed and shorter when tight, at every tempo and length; standard is what no pace gives", () => {
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    for (const bpm of [70, 100, 128, 160]) for (const seconds of [60, 180]) {
      const song: Music = { schema: "siftcut.music", version: 1, file: "song.mp3", durationSec: 200, bpm, beats: beatsAt(bpm, 200, (t) => 0.5 + 0.4 * Math.sin(t / 9)) };
      const cut = (pace?: "relaxed" | "standard" | "tight") => playlistSlots([song], seconds, undefined, pace);
      expect(cut("standard")).toEqual(cut());
      const beats = new Set(song.beats.map((b) => b.time.toFixed(2)));
      const lengths = (pace: "relaxed" | "standard" | "tight") => {
        const { songs, slots } = cut(pace);
        for (const s of slots.slice(0, -1)) expect(beats.has((s.end + songs[0]!.start).toFixed(2)), `${pace} ${bpm} ${s.end} is a beat`).toBe(true);
        expect(slots.at(-1)!.end, `${pace} ${bpm} fills the cut`).toBeGreaterThan(seconds - 1);
        return slots.map((s) => s.end - s.start);
      };
      const [relaxed, standard, tight] = [lengths("relaxed"), lengths("standard"), lengths("tight")];
      expect(median(relaxed), `${bpm} BPM, ${seconds} s`).toBeGreaterThan(median(standard) * 1.2);
      expect(median(standard), `${bpm} BPM, ${seconds} s`).toBeGreaterThan(median(tight) * 1.2);
      expect(Math.min(...tight)).toBeGreaterThanOrEqual(MIN_SHOT_SEC);
    }
  });

  it("do not end on a flash: a last slot too short to stand and too long to join takes beats from the one before", () => {
    const slots = beatSlots({ beats: beatsAt(100, 20, (t) => (t < 10.3 ? 0.1 : 0.9)), durationSec: 20 }, 10.2);
    expect(slots.map((s) => [s.start, s.end])).toEqual([[0, 4.8], [4.8, 7.8], [7.8, 10.2]]);
    for (const s of slots) expect(s.end - s.start).toBeGreaterThanOrEqual(MIN_SLOT_SEC);
      });

  it("stay between the shortest and longest shot, whatever the tempo", () => {
    for (const bpm of [60, 180]) {
      const slots = beatSlots({ beats: beatsAt(bpm, 40, () => (bpm === 60 ? 0.1 : 0.95)), durationSec: 40 }, 40);
      for (const s of slots.slice(0, -1)) {
        expect(s.end - s.start).toBeGreaterThanOrEqual(MIN_SLOT_SEC - 0.001);
        expect(s.end - s.start).toBeLessThanOrEqual(MAX_SHOT_SEC + 0.001);
      }
    }
  });
});

describe("song section", () => {
  it("starts a short cut on the beat that begins the song's loudest stretch, a whole cut at 0", () => {
    const song = { beats: beatsAt(120, 60, (t) => (t < 30 ? 0.1 : 0.9)), durationSec: 60 };
    expect(songSection(song, 12)).toBe(30);
    expect(songSection(song, 60)).toBe(0);
    expect(songSection(song, 90)).toBe(0);
    // The slots then count from there: cut points are the song's beats minus the start.
    const slots = beatSlots(song, 12, 30);
    expect(slots[0]!.start).toBe(0);
    expect(slots.at(-1)!.end).toBe(12);
    for (const s of slots) expect(s.end - s.start).toBe(2); // loud: 2 beats, made 4 to last 2 s
  });
});

describe("vertical frames from landscape footage", () => {
  it("keep a window as wide as the target allows, inside the frame", () => {
    expect(windowWidth({ width: 3840, height: 2160 }, { width: 9, height: 16 })).toBeCloseTo(0.316, 3);
    expect(windowWidth({ width: 1920, height: 1080 }, { width: 1, height: 1 })).toBeCloseTo(0.5625, 4);
    expect(windowWidth({ width: 1080, height: 1920 }, { width: 9, height: 16 })).toBe(1);
    expect([clampCenter(0.05, 0.316), clampCenter(0.6, 0.316), clampCenter(0.99, 0.316)]).toEqual([0.158, 0.6, 1 - 0.158]);
  });

  it("follow a large, certain person, animal or dish on every frame; otherwise what the shot is of", async () => {
    const box = (label: string, score: number, xmin: number, xmax: number, ymin = 0.1, ymax = 0.9) => ({ label, score, xmin, xmax, ymin, ymax });
    const w = 0.316;
    const clip = async () => 0.4;
    // A dancer in the foreground among small people in the back.
    expect(await placeWindow([[box("person", 0.99, 0.55, 0.85), box("person", 0.95, 0.1, 0.14, 0.4, 0.5), box("umbrella", 0.99, 0, 0.5)]], w, clip)).toEqual({ x: 0.7, why: "follows the main subject" });
    // Only small people, an uncertain one, or no subject: CLIP's choice.
    for (const boxes of [[box("person", 0.99, 0.1, 0.15, 0.4, 0.6)], [box("person", 0.7, 0.2, 0.8)], [box("umbrella", 0.99, 0.2, 0.8)]])
      expect(await placeWindow([boxes], w, clip)).toEqual({ x: 0.4, why: "keeps what the shot is of" });
    // The subject on all frames: walking from 0.3 to 0.5 fits one window; from 0.2 to 0.8 does not.
    expect(await placeWindow([[box("person", 0.99, 0.25, 0.4)], [box("person", 0.99, 0.4, 0.55)]], w, clip)).toEqual({ x: 0.4, why: "follows the main subject" });
    expect(await placeWindow([[box("person", 0.99, 0.15, 0.3)], [box("person", 0.99, 0.7, 0.85)]], w, clip)).toMatchObject({ fit: "blur" });
    // A close-up wider than a vertical frame: cropped, it shows half a head.
    expect(await placeWindow([[box("person", 0.99, 0.2, 0.7)]], w, clip)).toMatchObject({ fit: "blur" });
    // A second person at the edge of the window: moved so that nobody is cut in two, else the whole frame.
    const moved = await placeWindow([[box("person", 0.99, 0.45, 0.6), box("person", 0.98, 0.6, 0.72, 0.2, 0.6)]], w, clip);
    expect("x" in moved && moved.x).toBeGreaterThan(0.54); // the second person 87 % inside
    expect(await placeWindow([[box("person", 0.99, 0.3, 0.5), box("person", 0.98, 0.15, 0.3, 0.2, 0.6), box("person", 0.98, 0.5, 0.65, 0.2, 0.6)]], w, clip)).toMatchObject({ fit: "blur" });
  });
});

describe("long videos: a playlist", () => {
  const song = (file: string, seconds: number, energy = 0.5): Music => ({ schema: "siftcut.music", version: 1, file, durationSec: seconds, bpm: 120, confidence: 4, beats: beatsAt(120, seconds, () => energy) });

  it("plays the songs back to back, each cut on its own beats, the picture continuous across a song change", () => {
    const { songs, slots } = playlistSlots([song("a.mp3", 30), song("b.mp3", 20)], 40);
    expect(songs).toEqual([
      { file: "a.mp3", durationSec: 30, bpm: 120, start: 0, at: 0, length: 30 },
      { file: "b.mp3", durationSec: 20, bpm: 120, start: 0, at: 30, length: 10 },
    ]);
    slots.forEach((s, i) => expect(s.start).toBe(i ? slots[i - 1]!.end : 0));
    expect(slots.at(-1)!.end).toBe(40);
    expect(new Set(slots.filter((s) => s.start < 30).map((s) => s.song))).toEqual(new Set([0]));
    expect(new Set(slots.filter((s) => s.start >= 30).map((s) => s.song))).toEqual(new Set([1]));
    // The whole playlist when no length is asked for; a cut no longer than the first song plays its loudest stretch.
    expect(playlistSlots([song("a.mp3", 30), song("b.mp3", 20)]).slots.at(-1)!.end).toBe(50);
    const short = playlistSlots([{ ...song("a.mp3", 60), beats: beatsAt(120, 60, (t) => (t < 30 ? 0.1 : 0.9)) }, song("b.mp3", 20)], 12);
    expect(short.songs).toEqual([{ file: "a.mp3", durationSec: 60, bpm: 120, start: 30, at: 0 }]);
    // A tail too short for two shots is not started.
    expect(playlistSlots([song("a.mp3", 30), song("b.mp3", 20)], 31).songs.map((s) => s.file)).toEqual(["a.mp3"]);
  });

  it("dissolves where the next song begins, and starts chapters where the shoot moves on 20 minutes or more", () => {
    const shot = (clipId: string): Shot => ({ clipId, start: 0, end: 10, score: 1, framing: null, tag: null, look: null, order: [0, 0] });
    const picks = [{ shot: shot("a"), slot: { start: 0, end: 2, energy: 0.9, song: 0 } }, { shot: shot("b"), slot: { start: 2, end: 4, energy: 0.9, song: 1 } }];
    expect(planTransitions(picks, [{ start: 4, end: 6 }, { start: 4, end: 6 }], { bpm: () => 120 })[1]).toEqual({ type: "dissolve", sec: 0.5, why: "the next song begins" });
    const at: Record<string, number> = { a: Date.parse("2026-11-20T09:00:00Z"), b: Date.parse("2026-11-20T09:10:00Z"), c: Date.parse("2026-11-21T14:05:00Z") };
    expect(chapterStarts(["a", "b", "c", "c"], (id) => at[id] ?? null)).toEqual([{ segment: 0, title: "2026-11-20 09:00" }, { segment: 2, title: "2026-11-21 14:05" }]);
    expect(chapterStarts(["a", "c"], () => null)).toEqual([]);
    // Titled with the local time when there is one (a DJI file name), not the UTC one.
    expect(chapterStarts(["a", "b", "c", "c"], (id) => at[id] ?? null, undefined, (id) => (id === "c" ? "2026-11-21 21:05" : null))[1]).toEqual({ segment: 2, title: "2026-11-21 21:05" });
    // Each chapter lasts at least MIN_CHAPTER_SEC of the cut, and the longest gaps win: here the day between b and c,
    // not the 30 minutes between c and d, which would leave a 10 s chapter.
    at.d = at.c! + 30 * 60_000;
    expect(chapterStarts(["a", "b", "c", "d"], (id) => at[id] ?? null, [20, 20, 10, 20]).map((c) => c.segment)).toEqual([0, 2]);
    expect(chapterStarts(["a", "b", "c", "d"], (id) => at[id] ?? null, [10, 10, 10, 10]).map((c) => c.segment)).toEqual([0]);
    // A chapter starts only where all before is earlier and all after later: one late shot shown early gives its date to
    // nothing (set-small: 140 shots of other days stood under it).
    expect(chapterStarts(["a", "c", "a", "c"], (id) => at[id] ?? null, [40, 20, 40, 40]).map((c) => c.segment)).toEqual([0]);
    expect(chapterStarts(["a", "c", "a", "b", "c"], (id) => at[id] ?? null, [40, 40, 40, 40, 40]).map((c) => c.segment)).toEqual([0]);
    // Titled by its earliest shot, not the first one shown.
    expect(chapterStarts(["b", "a", "d", "c"], (id) => at[id] ?? null)).toEqual([{ segment: 0, title: "2026-11-20 09:00" }, { segment: 2, title: "2026-11-21 14:05" }]);
  });
});

describe("transitions", () => {
  const shot = (clipId: string, start: number, end: number): Shot => ({ clipId, start, end, score: 1, framing: null, tag: null, look: null, order: [0, 0] });
  const times: Record<string, number> = { a: 0, b: 5 * 60_000, c: 2 * 3600_000 };
  const recorded = (id: string) => times[id] ?? null;

  it("cut hard on the beat, except across a change of place or time and in the song's quiet passages", () => {
    const picks = [
      { shot: shot("a", 0, 10), slot: { start: 0, end: 2, energy: 0.9 } },
      { shot: shot("b", 0, 10), slot: { start: 2, end: 4, energy: 0.9 } }, // 5 min later, loud: hard
      { shot: shot("c", 0, 10), slot: { start: 4, end: 6, energy: 0.9 } }, // 2 h later: dissolve
      { shot: shot("d", 0, 10), slot: { start: 6, end: 8, energy: 0.1 } },
      { shot: shot("e", 0, 10), slot: { start: 8, end: 10, energy: 0.1 } }, // quiet on both sides: dissolve
    ];
    const segments = picks.map(() => ({ start: 4, end: 6 }));
    expect(planTransitions(picks, segments, { bpm: 120, recorded })).toEqual([
      null,
      null,
      { type: "dissolve", sec: 0.5, why: "new place or time (1.9 h later)" }, // 2 h after a, 1 h 55 min after b
      null,
      { type: "dissolve", sec: 0.5, why: "quiet passage of the song" },
    ]);
  });

  it("last a beat at most, a third of either shot, and need the footage on both sides", () => {
    const quiet = (id: string, s: Shot) => ({ shot: s, slot: { start: 0, end: 1, energy: 0.1 } });
    const fast = planTransitions([quiet("a", shot("a", 0, 10)), quiet("b", shot("b", 0, 10))], [{ start: 4, end: 6 }, { start: 4, end: 6 }], { bpm: 180 });
    expect(fast[1]).toMatchObject({ sec: 0.333 });
    const short = planTransitions([quiet("a", shot("a", 0, 10)), quiet("b", shot("b", 0, 10))], [{ start: 4, end: 4.6 }, { start: 4, end: 6 }], { bpm: 60 });
    expect(short[1]).toMatchObject({ sec: 0.2 });
    // Nor into the same clip: a double image of it.
    expect(planTransitions([quiet("a", shot("a", 0, 10)), quiet("a", shot("a", 0, 10))], [{ start: 1, end: 3 }, { start: 5, end: 7 }], { bpm: 120 })[1]).toBeNull();
    // The next shot is used from its very first frame: nothing to dissolve with.
    expect(planTransitions([quiet("a", shot("a", 0, 10)), quiet("b", shot("b", 4, 10))], [{ start: 4, end: 6 }, { start: 4, end: 6 }], { bpm: 120 })[1]).toBeNull();
  });
});

describe("picking shots", () => {
  const shot = (clipId: string, order: number, score: number, framing: string, more: Partial<Shot> = {}): Shot => ({
    clipId, start: 0, end: 4, score, framing, tag: "street", look: null, order: [order, 0], ...more,
  });
  const slots = (n: number, each = 2) => Array.from({ length: n }, (_, i) => ({ start: i * each, end: (i + 1) * each }));
  const ids = (picks: { shot: Shot }[]) => picks.map((p) => p.shot.clipId);

  it("shows a few moments of the trip in order, about four shots each: the widest first, then in recording order", () => {
    const moment = (m: number, score: number) =>
      ["close", "medium", "wide", "close", "medium"].map((f, i) => shot(`m${m}-${i}`, m * 10 + i, score - i * 0.01, f, { moment: m }));
    // Three moments; eight slots take two of them: the first, and the stronger of the other two.
    const picks = pickShots([...moment(0, 0.6), ...moment(1, 0.5), ...moment(2, 0.9)], slots(2 * PER_MOMENT));
    expect(ids(picks)).toEqual(["m0-2", "m0-0", "m0-1", "m0-3", "m2-2", "m2-0", "m2-1", "m2-3"]);
    expect(picks[0]!.why).toMatch(/^Opens a moment of the shoot: street, wide;/);
    expect(picks[1]!.why).not.toMatch(/Opens/);
  });

  it("takes a clip once and no look-alikes while a moment has others, and gives a short moment fewer slots", () => {
    const look = (v: number[]) => ({ look: Float32Array.from(v) });
    const a1 = shot("a", 0, 0.9, "wide", { moment: 0, ...look([1, 0]) });
    const a2 = shot("a", 0, 0.9, "medium", { moment: 0, start: 5, end: 9, order: [0, 5], ...look([0, 1]) });
    const b = shot("b", 1, 0.8, "close", { moment: 0, ...look([1, 0]) }); // looks like a1
    const c = shot("c", 2, 0.5, "medium", { moment: 0, ...look([0, 1]) });
    expect(ids(pickShots([a1, a2, b, c], slots(2)))).toEqual(["a", "c"]);
    // A moment of one shot fills one slot; the others go to the moment next to it.
    const lone = shot("x", 5, 0.9, "wide", { moment: 1 });
    expect(ids(pickShots([a1, b, c, lone], slots(4)))).toEqual(["a", "b", "c", "x"]);
  });

  it("uses nearly black stretches last and never to open; tag's doubts lose to comparable shots, never open", () => {
    const b = shot("b", 1, 0.5, "close", { end: 2 }), bad = shot("c", 2, 0.95, "close", { flagged: "nearly black" }); // no second stretch in b
    expect(ids(pickShots([bad, b], slots(1)))).toEqual(["b"]);
    const more = pickShots([b, bad], slots(2));
    expect(ids(more)).toEqual(["b", "c"]);
    expect(more[1]!.why).toMatch(/Measured: nearly black; no other shot fitted: check it\./);
    const doubted = shot("d", 1, 1, "wide", { doubtful: "wall" });
    expect(ids(pickShots([doubted, shot("c", 2, 0.8, "close"), shot("e", 3, 0.7, "close")], slots(2)))).toEqual(["c", "e"]);
    const picks = pickShots([doubted, shot("c", 2, 0.3, "close")], slots(2));
    expect(ids(picks)).toEqual(["c", "d"]);
    expect(picks[1]!.why).toMatch(/may be unusable \(wall\): check it\./);
  });

  it("fill every slot, so the picture never drifts from the song: elsewhere, then split at a beat, then used again", () => {
    const long = shot("long", 0, 0.5, "wide", { end: 2 });
    const short = (id: string, order: number) => shot(id, order, 0.5, "medium", { end: 1 });
    // A 4 s slot and only 1 s shots: it is split at its inner beats until they fit.
    const picks = pickShots([short("a", 1), short("b", 2), short("c", 3), short("d", 4)], [{ start: 2, end: 6, inner: [3, 4, 5] }]);
    expect(picks.map((p) => [p.slot.start, p.slot.end])).toEqual([[2, 3], [3, 4], [4, 5], [5, 6]]);
    // Not split to use up a short shot where a whole one fits: that flashed by (createMontage cuts shorter instead).
    expect(pickShots([long, short("a", 1)], [{ start: 0, end: 2, inner: [1] }, { start: 2, end: 4, inner: [3] }]).map((p) => p.slot.end - p.slot.start)).toEqual([2, 2]);
    // No inner beats and no unused shot: one is used again, and says so.
    const again = pickShots([long, short("a", 1)], [{ start: 0, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 4 }]);
    expect(ids(again)).toEqual(["long", "a", "long"]);
    expect(again[2]!.why).toMatch(/used again/);
    // Every shot used: a slot is used again whole, not split into beats, and the least used shot comes first.
    const whole = pickShots([long, shot("b", 1, 0.5, "medium", { end: 2 })], [0, 2, 4, 6, 8].map((t) => ({ start: t, end: t + 2, inner: [t + 1] })));
    expect(whole.map((p) => p.slot.end - p.slot.start)).toEqual([2, 2, 2, 2, 2]);
    expect(ids(whole)).toEqual(["long", "b", "long", "b", "long"]);
    // A long shot left with footage no pick has taken gives another stretch before anything is split or used again.
    const scene = shot("scene", 0, 0.5, "wide", { end: 10 });
    const stretch = pickShots([scene, shot("b", 1, 0.5, "medium", { end: 2 })], [0, 2, 4].map((t) => ({ start: t, end: t + 2, inner: [t + 1] })));
    expect(ids(stretch)).toEqual(["scene", "b", "scene"]);
    expect(stretch.map((p) => p.slot.end - p.slot.start)).toEqual([2, 2, 2]);
    expect(stretch.filter((p) => /another stretch/.test(p.why))).toHaveLength(1);
    expect(stretch.filter((p) => /used again/.test(p.why))).toEqual([]);
  });

  it("gives a moment as many slots as its footage fills, so the cut keeps the order of the trip", () => {
    // Little footage on the first and last day, long shots in between: those fill what the others cannot.
    const trip = [
      shot("a1", 0, 0.5, "wide", { moment: 0 }), shot("a2", 1, 0.5, "medium", { moment: 0 }),
      ...Array.from({ length: 4 }, (_, i) => shot(`b${i}`, 2 + i, 0.5, "wide", { moment: 1, end: 40 })),
      shot("c1", 6, 0.5, "wide", { moment: 2 }), shot("c2", 7, 0.5, "medium", { moment: 2 }),
    ];
    const picks = pickShots(trip, slots(12));
    expect(picks).toHaveLength(12);
    const moments = picks.map((p) => p.shot.moment!);
    expect(moments).toEqual([...moments].sort((a, b) => a - b));
    expect(new Set(moments).size).toBe(3);
    expect(picks.filter((p) => /used again/.test(p.why))).toEqual([]);
    // A long shot twice at most, never right after itself.
    for (const s of trip) expect(picks.filter((p) => p.shot === s).length).toBeLessThanOrEqual(MAX_STRETCHES);
    picks.slice(1).forEach((p, i) => expect(p.shot).not.toBe(picks[i]!.shot));
    // Asked for more, it says so rather than cut one shot into ever more pieces; a swinging camera is not shown twice.
    expect(pickShots(trip, slots(20)).filter((p) => /used again/.test(p.why)).length).toBeGreaterThan(0);
    expect(pickShots([shot("x", 0, 0.5, "wide", { end: 40, shake: 0.5 }), shot("y", 1, 0.5, "wide", { end: 2 })], slots(3)).some((p) => /another stretch/.test(p.why))).toBe(false);
  });

  it("runs a clip forward: a later scene of it neither opens nor plays before an earlier one", () => {
    const clip = [0, 10, 20].map((t, i) => shot("a", 0, 0.9 - i * 0.1, i === 2 ? "wide" : "close", { start: t, end: t + 4, order: [0, t] }));
    expect(pickShots(clip, slots(3)).map((p) => p.shot.start)).toEqual([0, 10, 20]);
  });

  it("spaces the stretches of one shot without overlap, also when they fill it exactly", () => {
    expect(stretchStarts({ start: 10, end: 44 }, [2, 2])).toEqual([20, 32]);
    expect(stretchStarts({ start: 10, end: 20 }, [2, 2])).toEqual([10.5, 17.5]); // 5 s apart before it is even
    expect(stretchStarts({ start: 0, end: 5.999 }, [2, 2, 2])).toEqual([0, 2, 4]);
  });
});

describe("siftcut montage", () => {
  let workDir: string;
  let manifestPath: string;
  let manifest: Manifest;
  let song: string;
  let content: Content;
  let music: Music;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-montage-"));
    ({ manifest, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir }));
    // A stand-in for CLIP: frames after 3 s of a clip look unusable (someone's back). The montage only prefers other
    // shots to them: on real footage it was wrong 9 times in 10.
    const model: ClipModel = {
      embedText: async (t) => t.map(() => new Float32Array(2)),
      probs: () => [],
      classify: async (paths) =>
        paths.map((p) => {
          const late = Number(/t(\d{8})\.jpg$/.exec(p)![1]) / 1000 > 3;
          const probs = new Float32Array(ALL_LABELS.length);
          probs[ALL_LABELS.findIndex((l) => l.id === (late ? "back" : "street"))] = 1;
          return { embedding: Float32Array.of(1, 0), probs: [probs, Float32Array.of(1, 0, 0)] };
        }),
    };
    ({ content } = await tagContent(manifestPath, { model }));
    expect(content.clips.some((c) => c.unusable.length)).toBe(true); // the stand-in did mark some
    song = join(workDir, "drums120.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-y",
      "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.6:seed=1:sample_rate=44100:duration=20",
      "-f", "lavfi", "-i", "aevalsrc='0.9*sin(2*PI*(50+120*exp(-25*mod(t,0.5)))*t)*exp(-12*mod(t,0.5))':s=44100:d=20",
      "-filter_complex", "[0]volume='exp(-60*mod(t-0.25,0.5))*gte(t,0.25)':eval=frame,volume=0.5[hat];[hat][1]amix=inputs=2:normalize=0,volume='if(gte(t,8),1,0.15)':eval=frame[a]",
      "-map", "[a]", "-ac", "1", "-c:a", "aac", song]);
    ({ music } = await setMusic(manifestPath, song));
  }, 180_000);
  afterAll(() => rm(workDir, { recursive: true, force: true }));

  // The next four run one after the other on one work folder: each replaces the cut the one before left.
  // A stand-in for the detector and CLIP: every vertical frame sits a fifth of the way across.
  const reframer = { place: async (_images: string[], width: number) => ({ x: clampCenter(0.2, width), why: "follows the main subject" }) };
  const isLandscape = (s: CutPlan["segments"][number]) => { const v = manifest.clips.find((c) => c.id === s.clipId)!.video!; return v.width > v.height; };

  it("cuts usable shots on the beats, accounts for every clip, validates and exports", async () => {
    const { plan, warnings } = await createMontage(manifestPath, { length: 12, aspect: "9:16", createdAt: "2026-12-02T00:00:00Z", reframer });
    const landscape = plan.segments.filter(isLandscape);
    expect(landscape.length).toBeGreaterThan(0);
    for (const s of landscape) {
      expect(s.frameX).toBeCloseTo(0.2, 2);
      expect(s.reason).toMatch(/9:16 frame follows the main subject \(20% across\)\.$/);
    }
    // The generated footage has clips with camera-default recording times on purpose.
    expect(warnings).toEqual(["Some clips have no reliable recording time, so the shoot is ordered by file name."]);
    // The same cut asked for in Chinese says the same in Chinese.
    const zh = await createMontage(manifestPath, { length: 12, aspect: "9:16", createdAt: "2026-12-02T00:00:00Z", reframer, force: true, lang: "zh" });
    expect(zh.warnings).toEqual(["部分素材没有可靠的拍摄时间，所以按文件名排列拍摄顺序。"]);
    expect(zh.plan.segments).toEqual(plan.segments);
    // A pace is written into the plan; standard is the same cut as none, to the byte.
    const paced = async (pace: "standard" | "tight") => (await createMontage(manifestPath, { length: 12, aspect: "9:16", createdAt: "2026-12-02T00:00:00Z", reframer, force: true, pace })).plan;
    const tight = await paced("tight");
    expect(tight.params.pacing).toBe("tight");
    expect(tight.segments.length).toBeGreaterThan(plan.segments.length);
    expect(JSON.stringify(await paced("standard"))).toBe(JSON.stringify(plan));
    expect(plan).toMatchObject({ kind: "montage", music: [{ file: song, at: 0 }], params: { aspect: "9:16" } });
    expect(plan.music![0]!.bpm).toBeCloseTo(120, 0);
    // The song is quiet for 8 s: a 12 s cut starts where it gets loud.
    expect(plan.music![0]!.start).toBeGreaterThanOrEqual(7.5);
    expect(plan.music![0]!.start).toBeLessThanOrEqual(8.5);
    expect(plan.segments.length).toBeGreaterThan(2);
    let at = 0;
    for (const s of plan.segments) {
      at += s.end - s.start;
      // Every cut lands on a beat of the song.
      const song = plan.music![0]!.start + at;
      expect(Math.min(...music.beats.map((b) => Math.abs(b.time - song))), `cut at ${at}`).toBeLessThan(0.005); // times are kept to the millisecond
    }
    const flagged = manifest.clips.filter((c) => c.status === "rejected" || c.flags.blurry || c.flags.black);
    for (const c of flagged) expect(plan.dropped.find((d) => d.clipId === c.id)).toMatchObject({ badFootage: true });
    for (const c of manifest.clips) expect(plan.segments.some((s) => s.clipId === c.id) || plan.dropped.some((d) => d.clipId === c.id), c.id).toBe(true);
    expect((await checkCutPlan(manifestPath)).problems).toEqual([]);
    const { timeline, files } = await exportCutPlan(manifestPath);
    expect(timeline.height).toBeGreaterThan(timeline.width);
    // The song under the whole cut, the clips' own sound left out.
    expect(timeline.music).toMatchObject([{ path: song, at: 0n, duration: timeline.duration, channels: 1 }]);
    const fpsOf = Number(timeline.fps.num) / Number(timeline.fps.den);
    expect(Math.abs(Number(timeline.music![0]!.start) / fpsOf - plan.music![0]!.start)).toBeLessThanOrEqual(0.5 / fpsOf);
    for (const p of timeline.pieces) expect([p.media.audioChannels, p.fade]).toEqual([0, 0n]);
    // Rounded to frames from the running total: every cut within half a frame of where the plan put it.
    const fps = Number(timeline.fps.num) / Number(timeline.fps.den);
    let planned = 0;
    timeline.pieces.forEach((p, i) => {
      expect(Math.abs(Number(p.offset) / fps - planned), `cut ${i}`).toBeLessThanOrEqual(0.5 / fps + 1e-6);
      planned += plan.segments[i]!.end - plan.segments[i]!.start;
    });
    const read = (f: string) => readFileSync(files.find((x) => x.endsWith(f))!, "utf8");
    // The song at MUSIC_LUFS, fading with the cut's end; the picture fades to black (REPORT-RESOLVE: neither came through).
    expect(read("timeline.fcpxml")).toMatch(/<asset-clip ref="r\d+" lane="-1" offset="[^"]+" name="drums120" start="[^"]+" duration="[^"]+" audioRole="music">\s*<adjust-volume amount="[^"]+">/);
    expect(timeline.music![0]!.fadeOut).toBeGreaterThan(0n);
    expect(read("timeline.fcpxml")).toMatch(/<transition name="Cross Dissolve" offset="[^"]+" duration="[^"]+">\s*<filter-video [^>]+\/>\s*<\/transition>\s*<\/spine>/);
    const otio = JSON.parse(read("timeline.otio")) as { tracks: { children: { kind: string; children: { name: string; source_range: { start_time: { value: number } } }[] }[] } };
    const songClip = otio.tracks.children.find((tr) => tr.kind === "Audio")!.children;
    expect(songClip.map((c) => c.name)).toEqual(["drums120"]);
    expect(songClip[0]!.source_range.start_time.value).toBe(Number(timeline.music![0]!.start));
    expect(read("timeline.xml").match(/<clipitem id="clipitem-music-1-1">/g)).toHaveLength(1);
    // FCPXML moves each filled shot so the kept part is in the middle: (0.5 - 0.2) of a 16:9 file is 53.333 % of its height.
    expect(read("timeline.fcpxml")).toContain('<adjust-transform position="53.333 0"/>');
    // The preview plays the song: loud, as long as the cut.
    const preview = files.find((f) => f.endsWith("preview.mp4"))!;
    const vol = spawnSync("ffmpeg", ["-v", "info", "-i", preview, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    expect(Number(/mean_volume: (-?[\d.]+) dB/.exec(vol)![1])).toBeGreaterThan(-30);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", preview], { encoding: "utf8" })) as { format: { duration: string } };
    expect(Number(probe.format.duration)).toBeCloseTo(Number(timeline.duration) / fps, 0);
    // decisions.md measures it: every cut within a frame of a beat (cut and song start are each rounded), and the preview's loudness.
    const ledger = read("decisions.md");
    const counted = /Cuts on the beat: (\d+), (\d+) ms from the beat \(median\), at most (\d+) ms/.exec(ledger)!;
    expect(Number(counted[1])).toBe(timeline.pieces.length - 1);
    expect(Number(counted[3])).toBeLessThanOrEqual(Math.round(1000 / fps) + 1);
    expect(ledger).not.toContain("| Cut | In the cut | From the beat |");
    expect(ledger).toMatch(/Preview sound \(EBU R128, after AAC\): -\d+\.\d LUFS, loudness range [\d.]+ LU, true peak -?[\d.]+ dBTP/);
    await expect(createMontage(manifestPath)).rejects.toThrow(/already exists.*unchanged.*siftcut montage .*--force.*backup.json/i);
    // The picture fills the length asked for: no slot left empty.
    expect(plan.totalDurationSec).toBeGreaterThan(12 - 0.6);
    expect(plan.totalDurationSec).toBeLessThanOrEqual(12 + 0.001);
  }, 180_000);

  it("shows the whole frame over a blurred copy where a crop would cut someone in two, never cropped in any format", async () => {
    const previous = readFileSync(join(workDir, "cut_plan.json"));
    const blurred = await createMontage(manifestPath, { force: true, length: 12, aspect: "9:16", reframer: { place: async () => ({ fit: "blur" as const, why: "shows the whole frame over a blurred copy: any crop would cut someone in two" }) } });
    expect(readFileSync(blurred.backupPath!)).toEqual(previous);
    expect(blurred.plan.segments.some(isLandscape)).toBe(true);
    for (const s of blurred.plan.segments.filter(isLandscape)) expect([s.fit, s.frameX]).toEqual(["blur", undefined]);
    const bx = await exportCutPlan(manifestPath, { formats: ["fcpxml"] });
    expect(bx.timeline.pieces.filter((p) => p.blur).length).toBeGreaterThan(0);
    expect(readFileSync(bx.files.find((f) => f.endsWith(".fcpxml"))!, "utf8")).not.toContain('type="fill"');
    const edge = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.5", "-i", bx.files.find((f) => f.endsWith("preview.mp4"))!, "-frames:v", "1", "-vf", "crop=iw:ih/10:0:0,scale=8:2,format=gray", "-f", "rawvideo", "-"]);
    expect(Math.max(...edge)).toBeGreaterThan(20); // a picture above the fitted frame, not black bars
  }, 180_000);

  it("dissolves in a whole song's quiet passage, centred on the cut, in every format and the preview", async () => {
    // Quiet for its first 8 s.
    await rm(join(workDir, "content.json"));
    const usable: ClipModel = {
      embedText: async (t) => t.map(() => new Float32Array(2)),
      probs: () => [],
      classify: async (paths) => paths.map(() => { const probs = new Float32Array(ALL_LABELS.length); probs[0] = 1; return { embedding: Float32Array.of(1, 0), probs: [probs, Float32Array.of(1, 0, 0)] }; }),
    };
    await tagContent(manifestPath, { model: usable });
    const whole = await createMontage(manifestPath, { force: true, reframer });
    expect(whole.plan.totalDurationSec).toBeGreaterThan(music.durationSec - 1); // the whole song, no drift
    const dissolves = whole.plan.segments.filter((s) => s.transition);
    expect(dissolves.length).toBeGreaterThan(0);
    for (const s of dissolves) expect(s.reason).toMatch(/Dissolves in: quiet passage of the song\.$/);
    const out = await exportCutPlan(manifestPath);
    const pieces = out.timeline.pieces.filter((p) => p.dissolveIn > 0n);
    expect(pieces.length).toBe(dissolves.length);
    const file = (f: string) => readFileSync(out.files.find((x) => x.endsWith(f))!, "utf8");
    expect(file("timeline.fcpxml").match(/<transition name="Cross Dissolve"/g)).toHaveLength(dissolves.length + 1); // + the fade to black
    expect(file("timeline.xml").match(/<transitionitem>/g)).toHaveLength(dissolves.length);
    const video = (JSON.parse(file("timeline.otio")) as { tracks: { children: { kind: string; children: { OTIO_SCHEMA: string }[] }[] } }).tracks.children.find((tr) => tr.kind === "Video")!;
    expect(video.children.filter((c) => c.OTIO_SCHEMA === "Transition.1")).toHaveLength(dissolves.length);
    const length = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", out.files.find((f) => f.endsWith("preview.mp4"))!], { encoding: "utf8" })) as { format: { duration: string } };
    const tfps = Number(out.timeline.fps.num) / Number(out.timeline.fps.den);
    expect(Math.abs(Number(length.format.duration) - Number(out.timeline.duration) / tfps)).toBeLessThan(0.1); // overlaps keep the length

    // The dissolve itself, on two shots that look nothing alike: a flat card (clip20) into a test pattern (clip2).
    const card = manifest.clips.find((c) => c.relPath === "clip20_restart.mp4")!;
    const pattern = manifest.clips.find((c) => c.relPath === "clip2_2997.mp4")!;
    const hand: CutPlan = {
      ...whole.plan,
      segments: [
        { ...whole.plan.segments[0]!, clipId: card.id, start: 0.5, end: 2.5, frameX: undefined },
        { ...whole.plan.segments[0]!, clipId: pattern.id, start: 1, end: 3, frameX: undefined, transition: { type: "dissolve", sec: 0.5 } },
      ],
      dropped: manifest.clips.filter((c) => c !== card && c !== pattern).map((c) => ({ clipId: c.id, sentenceIds: [], reason: "Not in this test." })),
      totalDurationSec: 4,
    };
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify(hand));
    const two = await exportCutPlan(manifestPath, { formats: [] });
    const luma = (at: number) => {
      const frame = execFileSync("ffmpeg", ["-v", "error", "-ss", at.toFixed(3), "-i", two.files.find((f) => f.endsWith("preview.mp4"))!, "-frames:v", "1", "-vf", "scale=32:18,format=gray", "-f", "rawvideo", "-"]);
      return frame.reduce((s, x) => s + x, 0) / frame.length;
    };
    const [before, middle, after] = [luma(1.5), luma(2.0), luma(2.6)];
    expect(Math.abs(before - after)).toBeGreaterThan(10); // the two shots differ
    expect(middle).toBeGreaterThan(Math.min(before, after) + 0.2 * Math.abs(before - after));
    expect(middle).toBeLessThan(Math.max(before, after) - 0.2 * Math.abs(before - after));
  }, 180_000);

  it("plays a playlist song after song, and marks chapters", async () => {
    // The same 20 s song twice, cut to 30 s. Both songs on the timeline, the second where the first ends.
    await setMusic(manifestPath, [song, song]);
    const long = await createMontage(manifestPath, { force: true, length: 30, reframer });
    expect(long.plan.music!.map((m) => [m.at, m.length])).toEqual([[0, music.durationSec], [music.durationSec, expect.any(Number)]]);
    expect(long.plan.totalDurationSec).toBeGreaterThan(29);
    const lx = await exportCutPlan(manifestPath);
    expect(lx.timeline.music!.map((m) => m.at)).toEqual([0n, lx.timeline.music![0]!.duration]);
    const lfile = (f: string) => readFileSync(lx.files.find((x) => x.endsWith(f))!, "utf8");
    expect(lfile("timeline.fcpxml").match(/audioRole="music"/g)).toHaveLength(2);
    expect(lfile("timeline.xml").match(/<clipitem id="clipitem-music-\d-1">/g)).toHaveLength(2);
    const audio = (JSON.parse(lfile("timeline.otio")) as { tracks: { children: { kind: string; children: { OTIO_SCHEMA: string }[] }[] } }).tracks.children.find((tr) => tr.kind === "Audio")!;
    expect(audio.children.filter((c) => c.OTIO_SCHEMA === "Clip.2")).toHaveLength(2);
    const lp = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", lx.files.find((f) => f.endsWith("preview.mp4"))!], { encoding: "utf8" })) as { format: { duration: string } };
    expect(Math.abs(Number(lp.format.duration) - (Number(lx.timeline.duration) * Number(lx.timeline.fps.den)) / Number(lx.timeline.fps.num))).toBeLessThan(0.1);

    // Chapters (written by hand: the generated footage's recording times are unreliable on purpose) become yellow
    // markers on their first shots and a list in decisions.md.
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify({ ...long.plan, chapters: [{ segment: 0, title: "2026-11-20 09:00" }, { segment: 3, title: "2026-11-21 14:05" }] }));
    const cx = await exportCutPlan(manifestPath, { formats: ["otio"], preview: false });
    const markers = cx.timeline.pieces.flatMap((p) => p.markers.filter((m) => m.title.startsWith("Chapter")).map((m) => [m.title, m.color]));
    expect(markers).toEqual([["Chapter 1 · 2026-11-20 09:00", "YELLOW"], ["Chapter 2 · 2026-11-21 14:05", "YELLOW"]]);
    expect(readFileSync(join(workDir, "export", "decisions.md"), "utf8")).toMatch(/## Chapters\n\n.*\n\n1\. 0:00\.0 — 2026-11-20 09:00\n2\. \d+:\d\d\.\d — 2026-11-21 14:05/);
    expect(existsSync(join(workDir, "cut_plan.json"))).toBe(true);
  }, 180_000);

  it("is cut as long as the shots fill once, never the same shot again, when there is far more music than footage", async () => {
    await setMusic(manifestPath, Array.from({ length: 30 }, () => song));
    const short = await createMontage(manifestPath, { force: true, length: 600, reframer });
    expect(short.plan.segments.filter((s) => /used again/.test(s.reason))).toEqual([]);
    expect(short.plan.totalDurationSec).toBeLessThan(600);
    expect(short.warnings.filter((w) => /fills about \d+ s without showing a shot twice/.test(w))).toHaveLength(1);
    expect(short.warnings.filter((w) => /used more than once|usable shots fit|did not fit/.test(w))).toEqual([]);
    // Stretches of one shot never overlap.
    for (const id of new Set(short.plan.segments.map((s) => s.clipId))) {
      const sorted = short.plan.segments.filter((s) => s.clipId === id).sort((x, y) => x.start - y.start);
      sorted.slice(1).forEach((s, i) => expect(s.start).toBeGreaterThanOrEqual(sorted[i]!.end - 0.001));
    }
  }, 180_000);

  it("holds back clips turned by a rotation mark their camera often gets wrong", async () => {
    const [a, b, c] = manifest.clips.filter((x) => x.status === "candidate" && x.video && x.scenes.length);
    const marked = (x: typeof a, rotation: number) => ({ ...x!, video: { ...x!.video!, rotation } });
    const clips = [marked(a, -90), marked(b, 90), marked(c, 0)];
    const cameras: Record<string, string | null> = { [a!.file]: "DJI Osmo Nano", [b!.file]: "Apple iPhone 15 Pro", [c!.file]: "DJI Osmo Nano" };
    const asked: string[] = [];
    const turned = await doubtedTurns(clips, async (file) => (asked.push(file), cameras[file] ?? null));
    // Only the marked clip of the doubted camera; a clip without a mark is not even asked about.
    expect([...turned]).toEqual([a!.id]);
    expect(asked).toEqual([a!.file, b!.file]);
    // A camera that cannot be read is not doubted.
    expect((await doubtedTurns(clips, async () => { throw new Error("no ffprobe"); })).size).toBe(0);

    const shots = montageShots(null, clips, turned);
    expect(shots.filter((s) => s.clipId === a!.id).length).toBeGreaterThan(0);
    expect(shots.filter((s) => s.clipId === a!.id).every((s) => s.flagged === TURNED_WHY)).toBe(true);
    expect(shots.filter((s) => s.clipId !== a!.id && s.flagged === TURNED_WHY)).toEqual([]);
  });

  it("holds back shots in which the camera swings, however they are cut", () => {
    const clip = manifest.clips.find((c) => c.status === "candidate" && c.video && c.scenes.length === 1 && c.durationSec >= 4)!;
    const shaking = (perSecond: number[]) => montageShots(null, [{ ...clip, measures: { ...clip.measures, video: { ...clip.measures.video!, dark: [], shake: perSecond } } }]);
    const secs = Math.ceil(clip.durationSec);
    expect(shaking(Array(secs).fill(1.8)).every((s) => s.flagged === "the camera swings")).toBe(true);
    // One second of it: the rest of the shot stays, without that second.
    const parts = shaking(Array.from({ length: secs }, (_, i) => (i === 1 ? 3.5 : 0.1)));
    expect(parts.map((s) => [s.start, s.flagged ?? null])).toEqual([[0, null], [1, "the camera swings"], [2, null]]);
  }, 20_000);

  it("holds back the part of a shot that lies on its side or upside down", () => {
    const clip = manifest.clips.find((c) => c.status === "candidate" && c.video && c.scenes.length === 1 && c.durationSec >= 4)!;
    const calm = { ...clip, measures: { ...clip.measures, video: { ...clip.measures.video!, dark: [], shake: [] } } };
    const tagged = content.clips.find((c) => c.clipId === clip.id)!;
    const shots = (turned: { start: number; end: number; turn: number }[]) => montageShots({ ...content, clips: [{ ...tagged, unusable: [], turned }] }, [calm]);
    expect(shots([]).map((s) => s.flagged ?? null)).toEqual([null]);
    const parts = shots([{ start: 2, end: clip.durationSec, turn: 180 }]);
    expect(parts.map((s) => s.start)).toEqual([0, 2]);
    expect(parts[0]!.flagged).toBeUndefined();
    expect(parts[1]!.flagged).toMatch(/not upright \(turning it 180° clockwise/);
  }, 20_000);

  it("lets the director see the whole montage and swap shots, each keeping its slot's length", async () => {
    const reframer = { place: async () => ({ x: 0.5, why: "follows the main subject" }) };
    const { plan } = await createMontage(manifestPath, { force: true, length: 12, reframer });
    const m = await getMontage(manifestPath);
    expect(m.shots.map((s) => [s.clipId, s.start, s.end])).toEqual(plan.segments.map((s) => [s.clipId, s.start, s.end]));
    expect(m.shots[1]!.cutAt).toBeCloseTo(plan.segments[0]!.end - plan.segments[0]!.start, 3);
    expect(m.shots[0]!.framing).toBeTruthy();
    // One tile per shot, 8 across, in sheets of 40: fixture clips differ in size, and every tile is there.
    expect(m.sheets).toHaveLength(Math.ceil(plan.segments.length / 40));
    const size = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "json", m.sheets[0]!.path], { encoding: "utf8" })) as { streams: { width: number; height: number }[] };
    const shown = Math.min(40, plan.segments.length);
    expect(size.streams[0]!.width).toBe(Math.min(8, shown) * 244 + 4);
    expect(size.streams[0]!.height).toBe(Math.ceil(shown / 8) * 138 + 4);
    // Candidates are usable shots not in the cut that fill a slot, three pictures each, 3 across; the doubtful ones last.
    expect(m.candidateSheets).toBe(Math.ceil(m.candidates / 24));
    // All at once, as clients ask for them, and with the cut itself.
    const [pages] = await Promise.all([Promise.all(Array.from({ length: m.candidateSheets }, (_, i) => getCandidates(manifestPath, i + 1))), getMontage(manifestPath)]);
    const candidates = pages.flatMap((p) => p.candidates);
    expect(candidates).toHaveLength(m.candidates);
    expect(candidates.length).toBeGreaterThan(0);
    const shortest = Math.min(...plan.segments.map((s) => s.end - s.start));
    for (const c of candidates) {
      expect(plan.segments.some((s) => s.clipId === c.clipId && s.start < c.end && c.start < s.end)).toBe(false);
      expect(c.end - c.start).toBeGreaterThanOrEqual(shortest - 0.002);
      expect(c.pictures.length).toBeGreaterThan(0);
      if (c.pictures.length > 1) for (const t of c.pictures) expect(t >= c.start && t <= c.end, `${c.clipId} ${t}`).toBe(true);
    }
    const doubts = candidates.map((c) => !!c.doubt);
    expect(doubts).toEqual([...doubts].sort((a, b) => Number(a) - Number(b)));
    const page = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "json", pages[0]!.path], { encoding: "utf8" })) as { streams: { width: number; height: number }[] };
    expect(page.streams[0]).toMatchObject({ width: Math.min(3, pages[0]!.candidates.length) * 3 * 244 + 4, height: Math.ceil(pages[0]!.candidates.length / 3) * 138 + 4 });
    await expect(getCandidates(manifestPath, m.candidateSheets + 1)).rejects.toThrow(/sheets of candidates/);

    const unused = manifest.clips.find((c) => c.video && c.durationSec >= 3 && !plan.segments.some((s) => s.clipId === c.id))!;
    expect(unused).toBeDefined();
    const before = await readCutPlan(join(workDir, "cut_plan.json"));
    const slot = plan.segments[2]!.end - plan.segments[2]!.start;
    // Problems save nothing; checkOnly saves nothing either.
    expect((await replaceShots(manifestPath, [{ index: 999, clipId: unused.id, start: 0, reason: "x" }])).problems[0]!.message).toMatch(/no shot 999/);
    expect((await replaceShots(manifestPath, [{ index: 2, clipId: unused.id, start: unused.durationSec - 0.1, reason: "x" }])).problems[0]!.message).toMatch(/must start by/);
    expect((await replaceShots(manifestPath, [{ index: 2, clipId: unused.id, start: 0, reason: "Sharper." }], { checkOnly: true })).saved).toBe(false);
    expect(await readCutPlan(join(workDir, "cut_plan.json"))).toEqual(before);

    const done = await replaceShots(manifestPath, [{ index: 2, clipId: unused.id, start: 0, reason: "Sharper, and a new place." }]);
    expect(done.problems).toEqual([]);
    const after = await readCutPlan(join(workDir, "cut_plan.json"));
    expect(after.segments[2]).toMatchObject({ clipId: unused.id, start: 0, reason: "Chosen by the director: Sharper, and a new place." });
    expect(after.segments[2]!.end).toBeCloseTo(slot, 3);
    expect(after.totalDurationSec).toBeCloseTo(plan.totalDurationSec, 3); // still on the beats
    expect(after.dropped.some((d) => d.clipId === unused.id)).toBe(false);
    const old = plan.segments[2]!.clipId;
    if (!after.segments.some((s) => s.clipId === old)) expect(after.dropped.some((d) => d.clipId === old)).toBe(true);
    expect((await checkCutPlan(manifestPath)).problems).toEqual([]);
  }, 60_000);
});

describe("shake in a montage", () => {
  it("weighs a shot down by its shake and takes the steadiest stretch of it when that is clearly steadier", () => {
    expect([null, 0.05, 0.1, 0.35, 0.9].map(steadiness)).toEqual([1, 1, 1, 0.5, 0.3]);
    const shot = { start: 0, end: 10 };
    // Shaky in the middle, steady at the end: the end.
    expect(steadiest([0.1, 0.1, 0.5, 0.5, 0.5, 0.5, 0.5, 0.05, 0.05, 0.05], shot, 3)).toBe(7);
    // Barely steadier elsewhere: the middle.
    expect(steadiest([0.1, 0.1, 0.1, 0.12, 0.12, 0.12, 0.12, 0.1, 0.1, 0.1], shot, 3)).toBe(3.5);
    expect(steadiest([], shot, 3)).toBe(3.5);
  });
});
