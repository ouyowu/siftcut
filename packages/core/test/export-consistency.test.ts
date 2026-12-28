import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { buildTimeline, type ExportMedia, type Timeline } from "../src/export/timeline.ts";
import { toFcpxml } from "../src/export/fcpxml.ts";
import { toXmeml } from "../src/export/xmeml.ts";
import { toOtio } from "../src/export/otio.ts";
import { toMarkersEdl } from "../src/export/markers-edl.ts";
import { framesToSeconds, rat, secondsToFrames, toNumber } from "../src/time/rational.ts";

const rates = [rat(24000n, 1001n), rat(24n), rat(25n), rat(30000n, 1001n), rat(30n), rat(50n), rat(60000n, 1001n), rat(60n)];
const source = (clipId: string, path: string, fps: ExportMedia["fps"], startFrame = 0n): ExportMedia => ({
  clipId, path, fps, frames: 20_000n, startFrame, dropFrame: false, width: 1920, height: 1080,
  audioChannels: 2, audioRate: 48000, color: "rec709",
});
const segment = (clipId: string, start: number, end: number, extra = {}) => ({ clipId, start, end, sentenceIds: [clipId], reason: "test", confidence: 1, review: false, alternatives: [], ...extra });
const plan = (segments: ReturnType<typeof segment>[], extra = {}) => ({ segments, params: { aspect: "landscape" }, ...extra }) as never;

/** One main clip as a file format has it: where it is on the timeline (frames), and the seconds into the file it starts at. */
interface Cut { start: number; length: number; from: number }
const seconds = (s: string) => { const [n, d = "1"] = s.replace("s", "").split("/"); return Number(n) / Number(d); };
const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];

function fcpxmlCuts(xml: string, fps: number): Cut[] {
  const assetStart = new Map([...xml.matchAll(/<asset [^>]*>/g)].map(([tag]) => [attr(tag, "id"), seconds(attr(tag, "start")!)]));
  const spine = /<spine>([\s\S]*)<\/spine>/.exec(xml)![1]!;
  // Only what sits in the spine itself: a connected clip has a lane.
  return [...spine.matchAll(/<asset-clip [^>]*>/g)].map(([tag]) => tag).filter((tag) => !attr(tag, "lane"))
    .map((tag) => ({ start: seconds(attr(tag, "offset")!) * fps, length: seconds(attr(tag, "duration")!) * fps, from: seconds(attr(tag, "start")!) - assetStart.get(attr(tag, "ref"))! }));
}

function xmemlCuts(xml: string, fps: number): Cut[] {
  // No cutaways in these timelines, so every picture clip is on the main track.
  return [...xml.matchAll(/<clipitem id="clipitem-v[\s\S]*?<\/clipitem>/g)].map(([clip]) => {
    const n = (name: string) => Number(new RegExp(`<${name}>(-?\\d+)</${name}>`).exec(clip)![1]);
    expect(n("out") - n("in"), "in to out is as long as start to end").toBe(n("end") - n("start"));
    return { start: n("start"), length: n("end") - n("start"), from: n("in") / fps };
  });
}

/** As DaVinci Resolve reads it: footage of another rate starts on the whole timeline frame below the value (sourceTime in otio.ts). */
function otioCuts(json: string, media: readonly ExportMedia[], fps: number): Cut[] {
  let at = 0;
  const cuts: Cut[] = [];
  for (const c of JSON.parse(json).tracks.children[0].children) {
    if (c.OTIO_SCHEMA === "Transition.1") continue;
    const { start_time: s, duration: d } = c.source_range;
    const m = media[cuts.length]!;
    const offset = s.value - toNumber(framesToSeconds(m.startFrame, m.fps)) * s.rate;
    const otherRate = Math.abs(toNumber(m.fps) - fps) > 1e-6;
    cuts.push({ start: at, length: d.value, from: otherRate ? Math.floor(offset + 1e-6) / fps : offset / fps });
    at += d.value;
  }
  return cuts;
}

/** The three timelines say what the plan says: the same cuts, back to back, and nothing past the end of a file. */
function expectSameCuts(t: Timeline) {
  const fps = toNumber(t.fps);
  const media = t.pieces.map((p) => p.media);
  const planned = t.pieces.map((p) => ({ start: Number(p.offset), length: Number(p.duration), from: toNumber(framesToSeconds(p.sourceFrame, p.media.fps)) }));
  const total = Number(t.duration);
  for (const [name, cuts] of [["fcpxml", fcpxmlCuts(toFcpxml(t), fps)], ["xmeml", xmemlCuts(toXmeml(t), fps)], ["otio", otioCuts(toOtio(t), media, fps)]] as const) {
    expect(cuts.length, name).toBe(planned.length);
    let end = 0;
    cuts.forEach((c, i) => {
      const at = `${name} at ${fps} fps, clip ${i + 1}`;
      expect(c.start, `${at} starts where the one before ends`).toBeCloseTo(end, 6);
      expect(c.start, at).toBeCloseTo(planned[i]!.start, 6);
      expect(c.length, at).toBeCloseTo(planned[i]!.length, 6);
      expect(Math.abs(c.from - planned[i]!.from) * fps, `${at}, place in the file`).toBeLessThanOrEqual(1 + 1e-6);
      expect(c.from, at).toBeGreaterThanOrEqual(0);
      const fileSec = toNumber(framesToSeconds(media[i]!.frames, media[i]!.fps));
      // OTIO and Premiere XML can only name whole timeline frames for footage of another rate, so its start is rounded by up to half of one.
      const rounding = name === "fcpxml" ? 0 : 0.5 / fps;
      expect(c.from + c.length / fps, `${at} ends inside its file`).toBeLessThanOrEqual(fileSec + rounding + 1e-6);
      end = c.start + c.length;
    });
    expect(end, `${name}, whole length`).toBeCloseTo(total, 6);
  }
}

const rateName = (r: { num: bigint; den: bigint }) => toNumber(r).toFixed(3);
const cases = rates.flatMap((fps) => rates.map((other) => [rateName(fps), rateName(other), fps, other] as const));
it.each(cases)("a %s timeline with %s footage has the same cuts in all three formats", (_a, _b, fps, other) => {
  // The last clip runs to the last frame of a short file; the second file has a timecode of its own.
  const own = source("own", "/素材/片段 one & 'tag' #1.mov", fps);
  const tc = source("tc", "/素材/另一个.mov", other, 90_037n);
  const short = { ...source("short", "/素材/short.mov", other), frames: 100n };
  const end = toNumber(framesToSeconds(100n, other));
  const media = new Map([own, tc, short].map((m) => [m.clipId, m]));
  expectSameCuts(buildTimeline(plan([
    segment("own", 0, 1.25), segment("tc", 0.2, 1.4), segment("own", 3.337, 5.01, { transition: { sec: 0.4 } }), segment("short", end - 1.1, end),
  ]), media, { name: "cuts", fps }));
});

// Final Cut Pro refuses files that break Apple's DTD. It is Apple's file, so it is not in the repo (see export.test.ts).
const DTD = process.env.SIFTCUT_FCPXML_DTD;
it.skipIf(!DTD)("matches Apple's DTD at every frame rate (SIFTCUT_FCPXML_DTD)", () => {
  const dir = mkdtempSync(join(tmpdir(), "dtd-"));
  try {
    for (const fps of rates) {
      const a = source("a", "/素材/片段 one & 'tag' #1.mov", fps);
      const b = { ...source("b", "/素材/竖拍.mov", rat(25n), 90_037n), width: 1080, height: 1920 };
      const xml = toFcpxml(buildTimeline(plan([segment("a", 0, 4), segment("b", 1, 5, { transition: { sec: 0.4 }, fit: "blur" })],
        { cutaways: [{ clipId: "b", start: 1, end: 2, over: { clipId: "a", sentenceId: "a", at: 1 } }] }), new Map([["a", a], ["b", b]]), { name: "一致性 & 测试", fps }));
      const file = join(dir, "t.fcpxml");
      writeFileSync(file, xml);
      const version = /<fcpxml version="1\.(\d+)"/.exec(xml)![1];
      execFileSync("xmllint", ["--noout", "--nonet", "--dtdvalid", pathToFileURL(DTD!.replace(/v1_\d+/, `v1_${version}`)).href, file]);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it("keeps frame boundaries and cut positions consistent across all timeline rates", () => {
  for (const fps of rates) {
    const same = source("same", "/素材/片段 one & 'tag' #1.mov", fps, 0n);
    const different = source("different", "/素材/另一个.mov", rat(25n), 37n);
    const timeline = buildTimeline(plan([segment("same", 0, 1.25), segment("different", 0.2, 1.4)]), new Map([["same", same], ["different", different]]), { name: "一致性 测试", fps });
    const xml = toFcpxml(timeline);
    const xmeml = toXmeml(timeline);
    const otio = JSON.parse(toOtio(timeline));
    const edl = toMarkersEdl(timeline)!;
    expect(timeline.pieces[0]!.offset).toBe(0n);
    expect(timeline.pieces[1]!.offset).toBe(timeline.pieces[0]!.duration);
    expect(timeline.pieces.reduce((n, p) => n + p.duration, 0n)).toBe(timeline.duration);
    expect(xml).toContain("file:///%E7%B4%A0%E6%9D%90/%E7%89%87%E6%AE%B5%20one%20&amp;%20'tag'%20%231.mov");
    expect(xmeml).toContain("file://localhost/%E7%B4%A0%E6%9D%90/%E7%89%87%E6%AE%B5%20one%20&amp;%20'tag'%20%231.mov");
    expect(otio).toMatchObject({ OTIO_SCHEMA: "Timeline.1" });
    expect(JSON.stringify(otio)).toContain("/素材/片段 one & 'tag' #1.mov");
    expect(edl).toContain("一致性 测试");
    // FCPXML emits frame-aligned rational values for each spine clip and for the sequence duration.
    const spine = xml.match(/<spine>([\s\S]*?)<\/spine>/)?.[1] ?? "";
    const timeValues = [...spine.matchAll(/(?:offset|duration)="(\d+)\/(\d+)s"/g)].map((m) => [BigInt(m[1]!), BigInt(m[2]!)] as const);
    expect(timeValues.length).toBeGreaterThan(0);
    for (const [n, d] of timeValues) expect((n * fps.num) % (d * fps.den)).toBe(0n);
    // Both interchange formats carry exactly two main picture clips at adjacent record positions.
    expect((xmeml.match(/<clipitem id="clipitem-v/g) ?? []).length).toBe(2);
    expect(otio.tracks.children[0].children.filter((c: { OTIO_SCHEMA: string }) => c.OTIO_SCHEMA === "Clip.2")).toHaveLength(2);
    expect(secondsToFrames({ num: 5n, den: 4n }, fps)).toBe(timeline.pieces[0]!.duration);
  }
});

it("exports a dissolve, an overlay cutaway, and portrait footage", () => {
  const fps = rat(25n);
  const a = source("a", "/素材/主画面.mov", fps);
  const b = { ...source("b", "/素材/竖拍.mov", fps), width: 1080, height: 1920 };
  const timeline = buildTimeline(plan(
    [segment("a", 0, 4), segment("b", 1, 5, { transition: { sec: 0.4 }, fit: "blur" })],
    { cutaways: [{ clipId: "b", start: 1, end: 2, over: { clipId: "a", sentenceId: "a", at: 1 } }] },
  ), new Map([["a", a], ["b", b]]), { name: "overlays", fps });
  expect(timeline.pieces[1]!.dissolveIn).toBeGreaterThan(0n);
  expect(timeline.overlays).toHaveLength(1);
  expect(timeline.pieces[1]!.media.width).toBe(1080);
  expect(toFcpxml(timeline)).toContain("transition");
  expect(toXmeml(timeline)).toContain("transitionitem");
  expect(JSON.parse(toOtio(timeline))).toBeTruthy();
});
