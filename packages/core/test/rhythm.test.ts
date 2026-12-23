import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIKE_MAX_SEC, MIN_SHOT_SEC, beatSlots } from "../src/montage/index.ts";
import { dissolves, hardCuts, measureRhythm, pictureChanges, quantile } from "../src/presets/rhythm.ts";
import { resolveToolPaths } from "../src/tools.ts";

// `--like`: where a finished film's picture changes, and a montage with its shot lengths.

describe("picture changes of a film", () => {
  it("takes a peak for a cut: high anywhere, lower only when it stands out", () => {
    const at = (scores: number[]) => scores.map((score, i) => ({ time: i / 25, score }));
    const quiet = Array<number>(20).fill(0.5);
    expect(hardCuts(at([...quiet, 25, 7, ...quiet]))).toEqual([20 / 25]); // the frame after it is its echo
    expect(hardCuts(at([...quiet, 8, ...quiet]))).toEqual([20 / 25]);
    const shaky = Array.from({ length: 40 }, (_, i) => 4 + (i % 3));
    expect(hardCuts(at(shaky))).toEqual([]);
  });

  it("tells a dissolve from a light turned up and a fade to black", () => {
    const px = 100;
    const a = Array.from({ length: px }, (_, p) => 40 + ((p * 37) % 120));
    const b = Array.from({ length: px }, (_, p) => 40 + ((p * 71 + 50) % 160));
    const film = (to: number[]) => {
      const mix = (w: number) => a.map((x, p) => x + (to[p]! - x) * w);
      const frames = [...Array(20).fill(0), ...Array.from({ length: 11 }, (_, i) => (i + 1) / 12), ...Array(20).fill(1)] as number[];
      return dissolves(Uint8Array.from(frames.flatMap(mix)), frames.map((_, i) => i / 25), [], px);
    };
    expect(film(b)).toHaveLength(1);
    expect(film(b)[0]!).toBeCloseTo(25 / 25, 1);
    expect(film(a.map((x) => x * 1.5))).toEqual([]);
    expect(film(a.map(() => 0))).toEqual([]);
  });

  it("sets the cuts on the beat against chance", () => {
    const beats = Array.from({ length: 80 }, (_, i) => ({ time: i * 0.5 }));
    const cuts = Array.from({ length: 19 }, (_, i) => (i + 1) * 2);
    expect(measureRhythm({ cuts, dissolves: [] }, 40, { bpm: 120, beats })).toMatchObject({ shots: 20, shotSec: { p25: 2, median: 2, p75: 2 }, beats: { onBeat: 1, chance: 0.28, cutToMusic: true, perShot: 4 } });
    expect(measureRhythm({ cuts: cuts.map((c) => c + 0.2), dissolves: [] }, 40, { bpm: 120, beats })!.beats).toMatchObject({ onBeat: 0, cutToMusic: false });
    expect(measureRhythm({ cuts: [1, 2, 3], dissolves: [] }, 40, null)).toBeNull();
  });

  describe("in a file", () => {
    let dir: string;
    beforeAll(async () => void (dir = await mkdtemp(join(tmpdir(), "siftcut-rhythm-"))));
    afterAll(() => rm(dir, { recursive: true, force: true }));
    it("finds short shots, which scan's 2 frames a second miss, and a dissolve", async () => {
      const file = join(dir, "film.mp4");
      const src = ["testsrc=", "smptebars=", "yuvtestsrc=", "rgbtestsrc=", "testsrc2=", "smptehdbars="];
      // Shots of 0.4 s, then the last two dissolving into each other over 0.4 s.
      const inputs = src.flatMap((s, i) => ["-f", "lavfi", "-t", i < 4 ? "0.4" : "2", "-i", `${s}s=320x180:r=25`]);
      execFileSync("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex",
        `${src.map((_, i) => `[${i}:v]format=yuv420p,setsar=1,settb=1/25,fps=25[v${i}]`).join(";")};[v4][v5]xfade=duration=0.4:offset=1.6[x];[v0][v1][v2][v3][x]concat=n=5:v=1[v]`, "-map", "[v]", file]);
      const found = await pictureChanges(file, dir, resolveToolPaths());
      expect(found.cuts.map((c) => Math.round(c * 10) / 10)).toEqual([0.4, 0.8, 1.2, 1.6]);
      expect(found.dissolves).toHaveLength(1);
      expect(found.dissolves[0]!).toBeCloseTo(1.6 + 1.8, 0);
    });
  });
});

describe("a montage like a film", () => {
  const beats = Array.from({ length: 240 }, (_, i) => ({ time: (i + 1) * 0.5, energy: i % 80 < 20 ? 0.1 : i % 80 < 60 ? 0.5 : 0.9 }));
  const lengths = (like: { p25: number; median: number; p75: number }) => beatSlots({ beats, durationSec: 120 }, 120, 0, { like }).map((s) => s.end - s.start);

  it("takes the film's short, middle and long shots, on this song's beats", () => {
    for (const like of [{ p25: 1, median: 2, p75: 4 }, { p25: 3, median: 4, p75: 8 }]) {
      const got = lengths(like);
      expect([quantile(got, 0.1), quantile(got, 0.9)]).toEqual([like.p25, like.p75]);
      for (const d of got) expect(Number.isInteger(d * 2), `${d} s is whole beats`).toBe(true);
    }
  });

  it("keeps the longer shots in a cut of the song's loudest stretch", () => {
    // 20 s in which every beat is loud for the whole song.
    const loud = Array.from({ length: 160 }, (_, i) => ({ time: (i + 1) * 0.5, energy: i < 120 ? 0.1 : 0.8 + (i % 40) / 400 }));
    const got = beatSlots({ beats: loud, durationSec: 80 }, 20, 60, { like: { p25: 1, median: 2, p75: 4 } }).map((s) => s.end - s.start);
    expect(new Set(got)).toEqual(new Set([4, 2, 1]));
  });

  it("gives each length its share where single beats jump about, as in a real song", () => {
    // Loud and soft beats in turn, over a slow swell: hardly a four-beat mean is as loud as the loudest quarter of beats.
    const real = Array.from({ length: 160 }, (_, i) => ({ time: (i + 1) * 0.5, energy: 0.5 + 0.35 * (i % 2 ? 1 : -1) + 0.1 * Math.sin(i / 12) }));
    const got = beatSlots({ beats: real, durationSec: 80 }, 80, 0, { like: { p25: 1, median: 2, p75: 4 } }).map((s) => s.end - s.start);
    const played = (sec: number) => got.filter((d) => d === sec).reduce((a, d) => a + d, 0) / 80;
    for (const sec of [1, 4]) expect(played(sec), `${sec} s shots`).toBeGreaterThan(0.12);
    expect([quantile(got, 0.25), quantile(got, 0.5)]).toEqual([1, 2]);
  });

  it("goes below 2 s only because the film does, and never to a flash or a standstill", () => {
    for (const d of lengths({ p25: 0.2, median: 0.3, p75: 0.4 }).slice(0, -1)) expect(d).toBeGreaterThanOrEqual(MIN_SHOT_SEC);
    for (const d of lengths({ p25: 20, median: 30, p75: 60 })) expect(d).toBeLessThanOrEqual(LIKE_MAX_SEC);
  });
});
