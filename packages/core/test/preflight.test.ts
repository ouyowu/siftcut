import { describe, expect, it } from "vitest";
import { LANDING_SEC, beatLandings, preflight, preflightSection, type PreflightInput } from "../src/export/preflight.ts";
import { LONG_HOLD_SEC, framingFinder, selfCheck, selfCheckSection } from "../src/export/selfcheck.ts";
import { verifyLines, verifyTiles } from "../src/export/verify.ts";
import { clock } from "../src/export/review.ts";
import type { Seam } from "../src/export/seams.ts";
import type { Piece, Timeline } from "../src/export/timeline.ts";
import type { Clip, Manifest } from "../src/manifest/schema.ts";
import type { CutPlan, CutSegment } from "../src/plan/index.ts";

const seg = (clipId: string, start: number, end: number, more: Partial<CutSegment> = {}): CutSegment => ({ clipId, sentenceIds: [], start, end, reason: "Wide of the harbour at dusk.", confidence: 0.8, takeRank: null, alternatives: [], review: false, ...more });
const plan = (segments: CutSegment[], more: Partial<CutPlan> = {}) =>
  ({ segments, dropped: [], keepPauses: [], pauses: [], targetDurationSec: null, totalDurationSec: segments.reduce((s, x) => s + x.end - x.start, 0), ...more }) as CutPlan;
const manifest = { clips: ["a", "b", "c"].map((id) => ({ id, file: `/footage/${id}.mp4`, proxy: null })) } as unknown as Manifest;
const input = (p: CutPlan, more: Partial<PreflightInput> = {}): PreflightInput => ({ planName: "cut_plan.json", plan: p, problems: [], ctx: { manifest }, pathOf: (c) => c.file, beatsOf: () => undefined, exists: () => true, ...more });
const song = (more: Partial<NonNullable<CutPlan["music"]>[number]> = {}) => ({ file: "/music/song.mp3", durationSec: 60, bpm: 120, start: 0, at: 0, ...more });
const beats = Array.from({ length: 120 }, (_, i) => i * 0.5);

describe("preflight", () => {
  it("passes a plan whose every piece is bound", () => {
    const r = preflight(input(plan([seg("a", 0, 2), seg("b", 1, 3, { review: true })])));
    expect(r).toMatchObject({ schema: "siftcut.preflight", status: "pass", exitCode: 0, invalid: [], gaps: [], toReview: 1, checked: { segments: 2, clips: 2, songs: 0, beatCuts: 0 } });
    expect(preflightSection(r).join("\n")).toContain("**Pass** (exit code 0)");
  });

  it("calls a plan with open gaps a draft, and lists each one", () => {
    const p = plan([seg("a", 0, 2, { reason: "TODO" }), seg("b", 0, 2)], { kind: "montage", targetDurationSec: 600, music: [song()], dropped: [{ clipId: "c", sentenceIds: [], reason: "待补" }] });
    const r = preflight(input(p, { problems: [{ code: "wrong_total", at: "totalDurationSec", message: "is 9, but the segments add up to 4.000" }], beatsOf: () => beats }));
    expect(r).toMatchObject({ status: "draft", exitCode: 2, invalid: [] });
    expect(r.gaps.map((g) => [g.code, g.at])).toEqual([["wrong_total", "totalDurationSec"], ["placeholder_reason", "segments[0]"], ["placeholder_reason", "dropped[0]"], ["short_of_target", "totalDurationSec"]]);
    const text = preflightSection(r).join("\n");
    expect(text).toContain("**Draft** (exit code 2): 4 gaps are open. Nothing was made up to close them.");
    expect(text).toContain("| segments[0] | the reason is \"TODO\": say why it is there `placeholder_reason` |");
  });

  it("calls a plan that cannot be laid out invalid: a missing file or song, a blocking problem, nothing kept", () => {
    const p = plan([seg("a", 0, 2), seg("b", 0, 2), seg("a", 4, 6)], { music: [song()], cutaways: [{ over: { clipId: "a", sentenceId: "s1" }, clipId: "c", start: 0, end: 1, reason: "The boat." }] });
    const r = preflight(input(p, { exists: (path) => path === "/footage/b.mp4", problems: [{ code: "bad_range", at: "segments[1]", message: "0–2 is not a range within the clip (0–1)" }] }));
    expect(r).toMatchObject({ status: "invalid", exitCode: 1 });
    // Each missing file once, where it is first used.
    expect(r.invalid.map((x) => [x.code, x.at])).toEqual([["bad_range", "segments[1]"], ["missing_source", "segments[0]"], ["missing_source", "cutaways[0]"], ["missing_song", "music[0]"]]);
    expect(r.invalid[1]!.message).toContain("/footage/a.mp4 is missing");
    expect(preflight(input(plan([]))).invalid.map((x) => x.code)).toEqual(["empty"]);
  });

  it("checks a montage's cuts against the song's beats, in the plan's seconds", () => {
    // Cuts at 1 s (on a beat), 2.1 s (100 ms after one) and 3 s; the song plays from its 10th second.
    const p = plan([seg("a", 0, 1), seg("b", 0, 1.1), seg("c", 0, 0.9), seg("a", 5, 6)], { kind: "montage", music: [song({ start: 10 })] });
    expect(beatLandings(p, () => beats).map((l) => [l.segment, Math.round(l.offSec! * 1000)])).toEqual([[1, 0], [2, 100], [3, 0]]);
    const r = preflight(input(p, { beatsOf: () => beats }));
    expect(r.checked.beatCuts).toBe(3);
    expect(r.gaps).toEqual([{ code: "off_beat", at: "segments[2]", message: "its cut is 100 ms from the nearest beat of song.mp3" }]);
    expect(LANDING_SEC).toBeLessThan(0.1);
    // No beats for the song: one gap for the song, not one a cut.
    expect(preflight(input(p)).gaps.map((g) => [g.code, g.at])).toEqual([["no_beats", "music[0]"]]);
  });

  it("leaves out the cut where a song begins and the cuts over a talking cut's bed", () => {
    const segments = [seg("a", 0, 1), seg("b", 0, 1), seg("c", 0, 1.3), seg("a", 5, 6)];
    // A teaser song for 2 s, then the same song low under the talk: only the cut at 1 s is meant for the beat.
    const talk = plan(segments, { music: [song({ length: 2 }), song({ at: 2, gainDb: -15 })] });
    expect(beatLandings(talk, () => beats).map((l) => l.segment)).toEqual([1]);
    // A montage of two songs: the cut at 2 s is where the second begins; 3.3 s is 1.3 s into it, 200 ms before its beat at 1.5 s.
    const two = plan(segments, { kind: "montage", music: [song({ length: 2 }), song({ file: "/music/b.mp3", at: 2 })] });
    expect(beatLandings(two, () => beats).map((l) => [l.segment, l.song, Math.round(l.offSec! * 1000)])).toEqual([[1, 0, 0], [3, 1, 200]]);
  });
});

// 30 fps. A piece of `frames` frames; `speech` pieces have sound, the others are picture only.
const fps = { num: 30n, den: 1n };
function timeline(pieces: { clipId: string; frames: number; from?: number; speech?: boolean; dissolve?: boolean }[], overlays: { clipId: string; at: number; frames: number }[] = []): Timeline {
  let offset = 0n;
  const piece = (clipId: string, frames: number, at: bigint, from = 0, speech = false, dissolve = false) =>
    ({ media: { clipId, fps, audioChannels: speech ? 2 : 0 }, sourceFrame: BigInt(from), offset: at, duration: BigInt(frames), dissolveIn: dissolve ? 10n : 0n, speech }) as unknown as Piece;
  const main = pieces.map((p) => {
    const made = piece(p.clipId, p.frames, offset, p.from, p.speech, p.dissolve);
    offset += BigInt(p.frames);
    return made;
  });
  return { name: "t", fps, width: 1920, height: 1080, duration: offset, pieces: main, overlays: overlays.map((o) => piece(o.clipId, o.frames, BigInt(o.at))) } as Timeline;
}
const name = (id: string) => `${id}.mp4`;

describe("self-check", () => {
  it("names three shots of one size running, three dissolves running, and pictures held over four seconds", () => {
    const sizes: Record<string, string | null> = { w1: "wide", w2: "wide", w3: "wide", m1: "medium", c1: "close", talk: "medium", x: null };
    const t = timeline(
      [
        { clipId: "w1", frames: 60 }, { clipId: "w2", frames: 60, dissolve: true }, { clipId: "w3", frames: 150, dissolve: true }, { clipId: "m1", frames: 60, dissolve: true },
        // A spoken line breaks a run and is never a long hold; so does a shot of unknown size.
        { clipId: "talk", frames: 300, speech: true }, { clipId: "m1", frames: 60, from: 300 }, { clipId: "x", frames: 60 }, { clipId: "m1", frames: 60, from: 600 }, { clipId: "c1", frames: 121 },
      ],
      [{ clipId: "w1", at: 400, frames: 135 }],
    );
    const seams = [{ n: 5, flags: ["reused"] }, { n: 7, flags: ["jump_cut", "reused"] }, { n: 2, flags: [] }] as unknown as Seam[];
    const c = selfCheck(t, { framingOf: (id) => sizes[id]!, beats: [{ cut: 1, at: 2, offsetMs: 10 }, { cut: 2, at: 4, offsetMs: -40 }, { cut: 3, at: 9, offsetMs: 0 }], seams });
    expect(c.framingRuns).toEqual([{ from: 1, to: 3, at: 0, framing: "wide" }]);
    expect(c.dissolveRuns).toEqual([{ from: 1, to: 3, at: 2 }]);
    expect(c.longHolds).toEqual([{ at: 4, sec: 5, clipId: "w3", track: "main" }, { at: 13.3, sec: 4.5, clipId: "w1", track: "b-roll" }, { at: 27, sec: 4, clipId: "c1", track: "main" }]);
    expect(c.framed).toEqual({ known: 7, of: 8 });
    // A frame at 30 fps allows 34 ms: one cut is further.
    expect(c.beats).toEqual({ cuts: 3, medianMs: 10, maxMs: 40, off: 1 });
    expect(c.reused).toEqual([5, 7]);
    const text = selfCheckSection(c, name, clock).join("\n");
    expect(text).toContain("nothing was changed because of them");
    expect(text).toContain("| 0:00.0 | 1–3 (3) | wide |");
    expect(text).toContain("Dissolves 3+ times running: cuts 1–3 from 0:02.0.");
    expect(text).toContain(`held over ${LONG_HOLD_SEC} s: 3.`);
    expect(text).toContain("| 0:13.3 | 4.5 s | w1.mp4 | b-roll |");
    expect(text).toContain("3. Cuts meant for the beat: 3, median 10 ms from it, at most 40 ms; 1 further than a frame");
    expect(text).toContain("A stretch of a clip shown twice: at cuts 5, 7");
  });

  it("says what it could not check instead of calling it fine", () => {
    const talk = selfCheck(timeline([{ clipId: "a", frames: 300, speech: true }]), { framingOf: () => "medium", beats: [], seams: [] });
    expect(talk).toMatchObject({ framingRuns: [], longHolds: [], beats: null, reused: [], framed: { known: 0, of: 0 } });
    expect(selfCheckSection(talk, name, clock).join("\n")).toContain("not checked, every piece has a spoken line");
    const untagged = selfCheck(timeline([{ clipId: "a", frames: 60 }, { clipId: "b", frames: 60 }, { clipId: "c", frames: 60 }]), { framingOf: () => null, beats: [], seams: [] });
    const text = selfCheckSection(untagged, name, clock).join("\n");
    expect(text).toContain("not checked, no shot size is known");
    expect(text).toContain("held over 4 s: none");
    expect(text).toContain("Cuts meant for the beat: none");
  });

  it("takes a shot's size from the director's tag, else from most of the local model's usable frames", () => {
    const frame = (time: number, id: string, unusable = 0) => ({ time, framing: { id, score: 0.9 }, unusable, tags: [], why: "", file: "", embedding: "" });
    const clips = [{ id: "a", scenes: [{ start: 0, end: 10 }, { start: 10, end: 30 }] }] as unknown as Clip[];
    const content = { clips: [{ clipId: "a", unusable: [], frames: [frame(1, "wide"), frame(4, "wide"), frame(7, "close"), frame(8, "close", 0.9), frame(12, "medium"), frame(20, "close")] }] };
    const shots = new Map([["a", [{ start: 0, end: 3, framing: "long", subject: "harbour", action: "" }]]]) as unknown as Parameters<typeof framingFinder>[1];
    const of = framingFinder(clips, shots, content);
    expect(of("a", 0.5, 2.5)).toBe("long");
    // 3–9 s: wide at 4, close at 7 (the one at 8 is unusable): no majority.
    expect(of("a", 3, 9)).toBe(null);
    expect(of("a", 3, 6)).toBe("wide");
    // No frame inside 14–16 s: the frames of its scene (10–30 s) are medium and close, no majority; 11–13 s has one.
    expect(of("a", 14, 16)).toBe(null);
    expect(of("a", 11, 13)).toBe("medium");
    expect(framingFinder(clips, undefined, null)("a", 0, 5)).toBe(null);
  });
});

describe("verify stills", () => {
  it("picks the first frame, each side of the first four cuts, the middle of the longest piece and the end before the fade", () => {
    const tiles = verifyTiles({ fps, frames: 300, cuts: [30, 90, 120, 200, 250] });
    expect(tiles.map((x) => x.frame)).toEqual([0, 29, 30, 89, 90, 119, 120, 199, 200, 160, 269]);
    expect(tiles[1]).toEqual({ label: "cut 1: last frame before", frame: 29, at: 0.967 });
    expect(tiles.at(-2)!.label).toBe("longest piece (2.7 s), its middle");
    expect(tiles.at(-1)!.label).toBe("end, before the fade to black");
    // One piece, half a second long: still inside the film.
    expect(verifyTiles({ fps, frames: 15, cuts: [] }).map((x) => x.frame)).toEqual([0, 8, 10]);
  });

  it("says what was measured, and when the frames differ from the timeline's", () => {
    const loudness = { integrated: -15.2, truePeak: -0.4, range: 6 };
    const base = { file: "/x/verify-stills.jpg", tiles: [], decodeErrors: [], loudness, ok: true };
    expect(verifyLines({ ...base, frames: 300, expectedFrames: 300 })).toEqual(["Decoding: every video frame decoded.", "Frames: 300, as the timeline has.", "Sound: -15.2 LUFS, true peak -0.4 dBTP (over -1: it may clip)."]);
    expect(verifyLines({ ...base, frames: 290, expectedFrames: 300, decodeErrors: ["Invalid NAL unit size"] }).slice(0, 2)).toEqual(["Decoding: 1 complaints, the first: Invalid NAL unit size.", "Frames: 290, the timeline has 300: they differ."]);
    expect(verifyLines({ ...base, frames: 300, expectedFrames: null })[1]).toBe("Frames: 300.");
  });
});
