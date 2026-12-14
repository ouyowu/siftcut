import { describe, expect, it } from "vitest";
import { buildGroundTruth, clock, reviewList, type Sources } from "../build-ground-truth.ts";

const sources = (): Sources => ({
  project: {
    media: [
      { id: "m1", path: "/footage/A.MP4" },
      { id: "m2", path: "/footage/B.MP4" },
    ],
    clips: [
      { id: "t1", kind: "text", mediaId: "", start: 0, duration: 2, sourceStart: 0, speed: 1 },
      { id: "c2", kind: "video", mediaId: "m1", start: 10, duration: 5, sourceStart: 20, speed: 1 },
      { id: "c1", kind: "video", mediaId: "m2", start: 0, duration: 10, sourceStart: 3, speed: 1 },
    ],
  },
  plan: [
    { name: "B.MP4", in: 3, out: 13, why: "讲解：开始" },
    { name: "A.MP4", in: 20, out: 25, why: "画面（重头戏 留5s）·选最清楚的一段" },
  ],
  built: [
    { clip: "c1", name: "B.MP4", in: 3, tl_start: 0, len: 10 },
    { clip: "c2", name: "A.MP4", in: 20, tl_start: 10, len: 5 },
  ],
  cards: [{ start: 10, big: "Dance", note: "opening" }],
  asr: { "B.MP4": [{ start: 4, end: 6, text: "in" }, { start: 12, end: 16, text: "mostly out" }] },
  clips: [
    { name: "A.MP4", dur: 60 },
    { name: "B.MP4", dur: 30 },
    { name: "C.MP4", dur: 5 },
  ],
});
const paths = { project: "/p.json", footageDir: "/footage" };

describe("ground truth draft", () => {
  it("maps film segments, sentences and chapter cards back to the source clips", () => {
    const gt = buildGroundTruth(sources(), paths);
    const [a, b, c] = gt.clips;
    expect(a!.used).toEqual([{ start: 20, end: 25, filmStart: 10, filmEnd: 15, why: "画面（重头戏 留5s）·选最清楚的一段" }]);
    expect(b!.sentences.map((s) => [s.label, s.inFilm])).toEqual([["keep", 1], ["drop", 0.25]]);
    expect(c).toMatchObject({ usable: null, used: [], sentences: [] });
    expect(gt.keyMoments).toEqual([{ label: "Dance", detail: "opening", filmStart: 10, file: "A.MP4", time: 20.5 }]);
  });

  it("stops when the project was edited after the plan was built", () => {
    const s = sources();
    s.project.clips[1]!.sourceStart = 21;
    expect(() => buildGroundTruth(s, paths)).toThrow(/c2/);
  });

  it("lists only automatically picked segments", () => {
    const { count, markdown } = reviewList(buildGroundTruth(sources(), paths));
    expect(count).toBe(1);
    expect(markdown).toContain("| 1 | A.MP4 | 0:20.0–0:25.0 | 0:10.0–0:15.0 | 5.0 |");
    expect(markdown).not.toContain("B.MP4");
  });

  it("formats times without rounding to 60 seconds", () => {
    expect([clock(0), clock(59.96), clock(65.25), clock(637.78)]).toEqual(["0:00.0", "1:00.0", "1:05.3", "10:37.8"]);
  });
});
