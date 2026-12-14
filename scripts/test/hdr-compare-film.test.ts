import { describe, expect, it } from "vitest";
import { correlation, intercept, pickShots } from "../hdr-compare-film.ts";
import { compareToFilm, type RGB } from "../hdr-metrics.ts";

describe("shot selection", () => {
  const video = (mediaId: string, start: number, exposure?: number) => ({
    kind: "video", mediaId, start, duration: 10, sourceStart: 100, speed: 1,
    videoEffects: exposure === undefined ? undefined : [{ id: "concat.adjust", params: { exposure } }],
  });
  const text = (start: number, duration: number) => ({ kind: "text", mediaId: "", start, duration, sourceStart: 0, speed: 1 });
  const media = [
    { id: "h", path: "/f/hlg.mp4", colorSpace: "hlg", frameRate: 25 },
    { id: "s", path: "/f/sdr.mp4", frameRate: 25 },
  ];

  it("uses HLG shots only, near the middle, away from titles", () => {
    const { shots, skipped } = pickShots({ media, clips: [video("h", 0, 0.2), video("s", 10), video("h", 20), video("h", 30), text(24, 2), text(29, 12)] });
    expect(shots).toHaveLength(2);
    expect(shots[0]).toMatchObject({ name: "hlg.mp4", filmTime: 5, time: 105, exposure: 0.2 });
    expect(shots[1]!.exposure).toBeNull();
    expect(shots[1]!.time - 100).toBeCloseTo(shots[1]!.filmTime - 20);
    expect(shots[1]!.filmTime < 23.5 || shots[1]!.filmTime > 26.5).toBe(true);
    expect(skipped).toBe(1); // a title covers the whole last shot
  });
});

describe("statistics", () => {
  it("measures correlation and the value at zero", () => {
    expect(correlation([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
    expect(correlation([1, 2, 3], [3, 2, 1])).toBeCloseTo(-1);
    expect(intercept([1, 2, 3], [5, 3, 1])).toBeCloseTo(7);
  });

  it("compares pictures: nothing for identical ones, signed luma otherwise, skipped pixels ignored", () => {
    const film: RGB[] = [[0.5, 0.5, 0.5], [0.6, 0.3, 0.2], [0.9, 0.9, 0.9]];
    const nits = [50, 50, 400];
    expect(compareToFilm(film, film, nits)).toEqual({ median: 0, mid: 0, high: 0, hue: 0, dE: 0 });
    const darker = film.map((c) => c.map((v) => v - 0.1) as RGB);
    const d = compareToFilm(darker, film, nits);
    expect(d.mid).toBeCloseTo(-25.5);
    expect(d.high).toBeCloseTo(-25.5);
    expect(d.dE).toBeGreaterThan(0);
    expect(compareToFilm([film[0]!, film[1]!, [0, 0, 0]], film, nits, (i) => i === 2).dE).toBe(0);
  });
});
