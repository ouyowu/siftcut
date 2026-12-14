import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PACING_TABLE, createEditBrief } from "../src/presets/render.ts";
import { measureFilmPacing, measurePauses, pacingFromFilm } from "../src/presets/like.ts";
import type { FilmPacing } from "../src/presets/schema.ts";

// `brief --like`: a finished film's pauses set the pause limit; its shot length goes to the director.

const film = (p90Sec: number): FilmPacing => ({ file: "film.mp4", durationSec: 60, pauses: { count: 20, medianSec: p90Sec / 2, p90Sec }, shots: { count: 12, medianSec: 4.2 }, notes: [] });

describe("pacing from a finished film", () => {
  it("counts only pauses between lines, and needs enough of them", () => {
    const gaps = Array.from({ length: 10 }, (_, i) => ({ start: 1 + i * 2, end: 1.3 + i * 2 }));
    const edges = [{ start: 0, end: 0.5 }, { start: 59, end: 60 }, { start: 30, end: 35 }, { start: 40, end: 40.05 }];
    expect(measurePauses([...gaps, ...edges], 60)).toEqual({ count: 10, medianSec: 0.3, p90Sec: 0.3 });
    expect(measurePauses(gaps.slice(0, 7), 60)).toBeNull();
  });

  it("takes the film's pause limit and the closest pacing for the handles", () => {
    expect(pacingFromFilm(film(0.3), PACING_TABLE)).toEqual({ pacing: "tight", maxPauseSec: 0.3 });
    expect(pacingFromFilm(film(0.62), PACING_TABLE)).toEqual({ pacing: "standard", maxPauseSec: 0.6 });
    expect(pacingFromFilm(film(3), PACING_TABLE)).toEqual({ pacing: "relaxed", maxPauseSec: 1.5 });
    expect(pacingFromFilm({ ...film(0.3), pauses: null }, PACING_TABLE)).toBeNull();
  });

  it("writes it into the brief: limits, the pacing answer and the director's rhythm", () => {
    const brief = createEditBrief("explainer", { topic: "Tripods", audience: "beginner", pacing: "relaxed" }, { createdAt: "2026-12-02T00:00:00Z", like: film(0.3) });
    expect(brief.params).toMatchObject({ pacing: "tight", maxPauseSec: 0.3, padSec: PACING_TABLE.tight.padSec });
    expect(brief.answers.pacing).toBe("tight");
    expect(brief.like?.file).toBe("film.mp4");
    expect(brief.prompt).toContain("The user's own finished film keeps pauses between lines of about 0.15 s, rarely longer than 0.30 s and changes the picture about every 4.2 s.");
    expect(brief.prompt).toContain("at most about 0.30 s");
    // A film whose pauses could not be measured changes nothing but the prompt's shot length.
    const unmeasured = createEditBrief("explainer", { topic: "Tripods", audience: "beginner" }, { like: { ...film(0.3), pauses: null } });
    expect(unmeasured.params.maxPauseSec).toBe(PACING_TABLE.standard.maxPauseSec);
    expect(unmeasured.prompt).toContain("changes the picture about every 4.2 s");
  });

  describe("on a video file", () => {
    let dir: string;
    let file: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "siftcut-like-"));
      file = join(dir, "film.mp4");
      // 11 "lines" of 1 s with 0.3 s pauses between them; 7 shots of a solid colour.
      const colours = ["red", "blue", "green", "white", "black", "yellow", "purple"];
      const inputs = colours.flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:s=320x180:r=25:d=2.043`]);
      const concat = `${colours.map((_, i) => `[${i}:v]`).join("")}concat=n=${colours.length}:v=1:a=0[v]`;
      execFileSync("ffmpeg", ["-v", "error", "-y", ...inputs, "-f", "lavfi", "-i", "aevalsrc=0.3*sin(2*PI*440*t)*lt(mod(t\\,1.3)\\,1.0):s=16000:d=14.3",
        "-filter_complex", concat, "-map", "[v]", "-map", `${colours.length}:a`, "-c:v", "libx264", "-c:a", "aac", "-shortest", file]);
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    it("measures pauses and picture changes, and leaves nothing behind", async () => {
      const m = await measureFilmPacing(file, { tmpDir: dir });
      expect(m.pauses?.count).toBeGreaterThanOrEqual(9);
      expect(m.pauses?.p90Sec).toBeCloseTo(0.3, 1);
      expect(m.shots?.count).toBe(7);
      expect(m.shots?.medianSec).toBeCloseTo(2, 0);
      expect(m.notes).toEqual([]);
      expect(pacingFromFilm(m, PACING_TABLE)?.pacing).toBe("tight");
      const { readdirSync } = await import("node:fs");
      expect(readdirSync(dir)).toEqual(["film.mp4"]);
    });
  });
});
