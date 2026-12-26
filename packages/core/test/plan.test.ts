import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Clip } from "../src/manifest/schema.ts";
import { CutPlanSchema, buildCutPlan, checkCutPlan, createCutPlan, readCutPlan, sortClips, validateCutPlan, type CutPlan, type PlanContext, type PlanInput } from "../src/plan/index.ts";
import { paddedRange, speechSpans } from "../src/plan/speech.ts";
import { PACING_TABLE, createEditBrief, writeEditBrief } from "../src/presets/index.ts";
import { scanFolder } from "../src/scan.ts";
import { buildTranscript } from "../src/transcribe/index.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import type { Word } from "../src/transcribe/whisper.ts";
import { FOOTAGE_DIR, GENERATED_DIR, VOICE_DIR, type ExpectedClip, type VoiceScript } from "../../../scripts/gen-fixtures.ts";

const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
const textOf = (id: string) => voice.lines.find((l) => l.id === id)!.text;

import { setup, transcript, type ClipSpec, type S } from "./helpers/plan-input.ts";

/** Builds a plan and checks that the validator agrees with the planner. */
function plan(input: PlanInput & PlanContext) {
  const r = buildCutPlan(input);
  expect(validateCutPlan(r.plan, input)).toEqual([]);
  return r;
}
const order = (p: CutPlan) => p.segments.map((s) => `${s.clipId}:${s.sentenceIds.join("+") || "-"}`);

const MOUNT = "First, mount the camera on the tripod.";
const A: S = ["Welcome back to the channel everyone.", 1, 3];
const B: S = ["Then check that the lens is clean.", 10, 12];

describe("speech positions", () => {
  it("pads a sentence without reaching past the middle of a gap or the clip", () => {
    const spans = speechSpans(transcript("a", [["x", 0.05, 1], ["y", 1.1, 2], ["z", 4, 5]], 5.05));
    expect(paddedRange(spans, 0, 0.12, 5.05)).toEqual({ start: 0, end: 1.05 });
    expect(paddedRange(spans, 1, 0.12, 5.05)).toEqual({ start: 1.05, end: 2.12 });
    expect(paddedRange(spans, 2, 0.12, 5.05)).toEqual({ start: 3.88, end: 5.05 });
  });
  it("splits overlapping neighbours in the middle", () => {
    expect(speechSpans(transcript("a", [["x", 0, 2], ["y", 1.8, 3]], 4)).map((s) => [s.start, s.end])).toEqual([[0, 1.9], [1.9, 3]]);
  });
});

describe("which takes are kept", () => {
  it("keeps the best take with the others as alternatives, and says why each was dropped", () => {
    const { plan: p } = plan(setup({ a: { sentences: [A, [MOUNT, 4, 6], ["First, um, mount the camera on the tripod.", 7, 9], B] } }));
    expect(order(p)).toEqual(["a:s1", "a:s2", "a:s4"]);
    expect(p.segments[1]).toMatchObject({ takeRank: 1, review: false, alternatives: [{ clipId: "a", sentenceIds: ["s3"], start: 6.88, end: 9.12 }] });
    expect(p.dropped).toEqual([{ clipId: "a", sentenceIds: ["s3"], reason: expect.stringContaining("1 filler (um)") }]);
  });

  it("puts a take re-recorded in a later clip where its line was first recorded", () => {
    const { plan: p } = plan(setup({
      a: { sentences: [A, ["First, um, mount the camera on the tripod.", 4, 6], B] },
      b: { sentences: [[MOUNT, 1, 3]] },
    }));
    expect(order(p)).toEqual(["a:s1", "b:s1", "a:s3"]);
    expect(p.segments[1]).toMatchObject({ review: true, reason: expect.stringContaining("Moved") });
    expect(p.segments[1]!.alternatives).toHaveLength(1);
  });

  it("leaves a take where it is when the line was restarted in the same clip, so what follows it still follows", () => {
    const { plan: p } = plan(setup({
      a: { sentences: [["First, mount the camera", 1, 2], ["That was the wrong button.", 3, 4], [MOUNT, 5, 7], ["And tighten every single screw.", 7.3, 9]] },
    }));
    expect(order(p)).toEqual(["a:s2", "a:s3", "a:s4"]);
    expect(p.segments[1]).toMatchObject({ review: false, reason: expect.not.stringContaining("Moved") });
    expect(p.segments[1]!.end).toBe(p.segments[2]!.start);
  });

  it("puts a take from a later clip at the last attempt in the first clip, before what follows it there", () => {
    const { plan: p } = plan(setup({
      a: { sentences: [["First, mount the camera", 1, 2], ["That was the wrong button.", 3, 4], ["First, mount the camera on the um tripod.", 5, 7], ["And tighten every single screw.", 7.3, 9]] },
      b: { sentences: [[MOUNT, 1, 3]] },
    }));
    expect(order(p)).toEqual(["a:s2", "b:s1", "a:s4"]);
    expect(p.segments[1]!.reason).toContain("Moved");
  });

  it("does not call it a move when nothing lies in between", () => {
    const { plan: p } = plan(setup({ a: { sentences: [A, ["First, mount the camera on", 4, 6]] }, b: { sentences: [[MOUNT, 1, 3], B] } }));
    expect(order(p)).toEqual(["a:s1", "b:s1", "b:s2"]);
    expect(p.segments[1]!.reason).not.toContain("Moved");
    expect(p.segments[1]!.review).toBe(false);
  });

  it("marks a choice between equal takes for review", () => {
    const { plan: p } = plan(setup({ a: { sentences: [[MOUNT, 1, 3], [MOUNT, 4, 6], B] } }));
    expect(order(p)).toEqual(["a:s2", "a:s3"]);
    expect(p.segments[0]).toMatchObject({ review: true, reason: expect.stringContaining("Too close") });
  });

  it("keeps every repeated line when the brief says they are not retakes", () => {
    const { plan: p } = plan(setup({ a: { sentences: [[MOUNT, 1, 3, true], [MOUNT, 4, 6], B] } }, { dropRetakes: false }));
    expect(order(p)).toEqual(["a:s1", "a:s2", "a:s3"]);
    expect(p.dropped).toEqual([]);
    expect(p.segments.every((s) => !s.alternatives.length && !s.review)).toBe(true);
  });

  it("keeps a sentence flagged NG for review when no better take was found", () => {
    const { plan: p } = plan(setup({ a: { sentences: [A, ["A line of its own.", 4, 6, true]] } }));
    expect(p.segments[1]).toMatchObject({ sentenceIds: ["s2"], review: true });
  });

  it("keeps two neighbouring lines that read much alike, but not enough to be takes, both marked for review", () => {
    // IMG_1404 in the real-footage test: one line said twice, the second misheard.
    const twice: S[] = [A, ["If you want to try this workflow, the link is the description.", 4, 9], ["If you want to try the FOGR flow, the link is in the distraction.", 10, 15], ["Then check that the lens is clean.", 16, 18]];
    const { plan: p } = plan(setup({ a: { sentences: twice } }));
    expect(p.dropped).toEqual([]);
    expect(p.segments.map((x) => x.review)).toEqual([false, true, true, false]);
    expect(p.segments[1]!.reason).toMatch(/Reads much like s3 next to it: maybe the same line said twice/);
    expect(p.segments[2]!.reason).toMatch(/Reads much like s2/);
    // Different lines next to each other (also from that footage) are left alone, and so is a live event's brief.
    const different: S[] = [["Doing this by hand used to take me a whole afternoon.", 1, 4], ["Now it takes about 10 minutes with these tools.", 5, 8]];
    expect(plan(setup({ a: { sentences: different } })).plan.segments.some((x) => x.review)).toBe(false);
    expect(plan(setup({ a: { sentences: twice } }, { dropRetakes: false })).plan.segments.some((x) => x.review)).toBe(false);
  });

  it("drops sentences of nothing but filler words, unless the brief keeps them", () => {
    const specs = { a: { sentences: [A, ["Um, uh.", 4, 5], B] as S[] } };
    expect(plan(setup(specs)).plan.dropped).toEqual([{ clipId: "a", sentenceIds: ["s2"], reason: "Only filler words." }]);
    expect(order(plan(setup(specs, { keepFillers: true })).plan)).toEqual(["a:s1", "a:s2", "a:s3"]);
  });
});

describe("restart phrases", () => {
  it("drops them and the unfinished line before, and says why, when the line was not said again", () => {
    const { plan: p } = plan(setup({ a: { sentences: [A, ["Now press the,", 4, 5], ["sorry,", 6, 6.4], ["Open the main menu instead.", 7, 9]] } }));
    expect(order(p)).toEqual(["a:s1", "a:s4"]);
    expect(p.dropped).toEqual([
      { clipId: "a", sentenceIds: ["s2"], reason: 'Unfinished line right before a restart phrase ("sorry,").' },
      { clipId: "a", sentenceIds: ["s3"], reason: 'Restart phrase: "sorry,".' },
    ]);
  });

  it("drops them when they are said more than once, and keeps the other take of the line to swap in", () => {
    const cue = "Sorry, let me start that over.";
    const { plan: p } = plan(setup({ a: { sentences: [["First, mount the camera", 1, 2], [cue, 3, 4], [MOUNT, 5, 7]] }, b: { sentences: [B, [cue, 13, 14]] } }));
    expect(order(p)).toEqual(["a:s3", "b:s1"]);
    expect(p.segments[0]!.alternatives.map((x) => x.sentenceIds)).toEqual([["s1"]]);
    expect(p.dropped.map((d) => d.reason)).toEqual([expect.stringContaining("Another take"), `Restart phrase: "${cue}".`, `Restart phrase: "${cue}".`]);
  });

  it("shooting commands: cut drops the line before even when finished, keep picks a take over a better-scored one", () => {
    const cut = plan(setup({ a: { sentences: [A, ["Open the main menu.", 4, 6], ["Cut that.", 7, 7.5], B] } }));
    expect(order(cut.plan)).toEqual(["a:s1", "a:s4"]);
    expect(cut.plan.dropped.map((d) => d.reason)).toEqual(['Marked to cut on set ("Cut that.").', 'Shooting command: "Cut that.".']);
    // The second take is the better one (no filler), but the first was marked on set.
    const keep = plan(setup({ a: { sentences: [["Um, " + MOUNT, 1, 3], ["Keep that.", 3.5, 4], [MOUNT, 5, 7], B] } }));
    expect(order(keep.plan)).toEqual(["a:s1", "a:s4"]);
    expect(keep.plan.segments[0]).toMatchObject({ review: false, reason: expect.stringContaining('Marked to keep on set ("Keep that.")') });
    expect(keep.plan.segments[0]!.alternatives.map((x) => x.sentenceIds)).toEqual([["s3"]]);
    // A line said once and marked keep stays, and says why.
    expect(plan(setup({ a: { sentences: [A, ["Keeper.", 4, 4.5]] } })).plan.segments[0]!.reason).toBe('Marked to keep on set ("Keeper.").');
  });

  it("does not treat a command said twice as a repeated line", () => {
    const { plan: p } = plan(setup({ a: { sentences: [A, ["Cut that.", 4, 4.5], [MOUNT, 5, 7], ["Cut that.", 8, 8.5], B] } }));
    expect(order(p)).toEqual(["a:s5"]);
  });

  it("keeps the best take of a repeated line for review, even right before a restart phrase", () => {
    const { plan: p } = plan(setup({ a: { sentences: [["First, mount the camera on the tripod,", 1, 3], ["sorry,", 4, 4.4], ["First, mount the camera on", 5, 7]] } }));
    expect(order(p)).toEqual(["a:s1"]);
    expect(p.segments[0]).toMatchObject({ review: true, reason: expect.stringContaining("right before a restart phrase") });
  });

  it("keeps them when the brief says repeated lines are not retakes, such as at a live event", () => {
    const { plan: p } = plan(setup({ a: { sentences: [["Now hold her hand and,", 1, 2], ["wait.", 3, 4], B] } }, { dropRetakes: false }));
    expect(order(p)).toEqual(["a:s1", "a:s2", "a:s3"]);
  });
});

describe("footage without speech", () => {
  it("keeps whole clips for review, says what it knows, and lists rejected clips as dropped", () => {
    const { plan: p, warnings } = plan(setup({
      talk: { sentences: [A] },
      silent: { durationSec: 8, flags: { mostlySilent: true, blurry: true } },
      untranscribed: { durationSec: 5 },
      empty: { durationSec: 3, sentences: [] },
      black: { status: "rejected", rejectReasons: ["black"] },
    }));
    expect(order(p)).toEqual(["talk:s1", "silent:-", "untranscribed:-", "empty:-"]);
    expect(p.segments.slice(1).map((s) => [s.start, s.end, s.review, s.reason])).toEqual([
      [0, 8, true, "No speech: the whole clip is kept to choose from (blurry)."],
      [0, 5, true, "Not transcribed: the whole clip is kept to choose from."],
      [0, 3, true, "No speech: the whole clip is kept to choose from."],
    ]);
    expect(p.dropped).toEqual([{ clipId: "black", sentenceIds: [], reason: "Rejected by scan: black." }]);
    expect(warnings.map((w) => w.code)).toEqual(["not_transcribed"]);
  });
});

describe("order and length", () => {
  const specs: Record<string, ClipSpec> = {
    clip2: { sentences: [A], time: "2026-01-01T12:00:00Z" },
    clip10: { sentences: [B], time: "2026-01-01T11:00:00Z" },
  };
  it("follows the brief, and --sort overrides it", () => {
    expect(order(plan(setup(specs, { order: "time" })).plan)).toEqual(["clip10:s1", "clip2:s1"]);
    expect(order(plan(setup(specs, { order: "filename" })).plan)).toEqual(["clip2:s1", "clip10:s1"]);
    expect(order(plan(setup(specs, { order: "time" }, { sort: "filename" })).plan)).toEqual(["clip2:s1", "clip10:s1"]);
  });
  it("uses recording order and says so when the order is up to a director", () => {
    const r = plan(setup(specs, { order: "story" }));
    expect(order(r.plan)).toEqual(["clip10:s1", "clip2:s1"]);
    expect(r.warnings.map((w) => w.code)).toEqual(["story_order"]);
  });
  it("falls back to natural file name order for all clips when any time is unreliable", () => {
    const r = plan(setup({ ...specs, clip3: { sentences: [["Something else entirely.", 1, 2]], time: null } }));
    expect(order(r.plan)).toEqual(["clip2:s1", "clip3:s1", "clip10:s1"]);
    expect(r.warnings.map((w) => w.code)).toEqual(["unreliable_time"]);
    expect(sortClips([], "time")).toEqual({ clips: [], fellBack: false });
  });
  it("reports when the cut is too long instead of dropping lines", () => {
    const r = plan(setup({ a: { sentences: [A, B] } }, { targetDurationSec: 2 }));
    expect(r.plan.segments).toHaveLength(2);
    expect(r.plan.targetDurationSec).toBe(2);
    expect(r.warnings.map((w) => w.code)).toEqual(["over_target"]);
  });
});

describe("pauses", () => {
  // Pauses: 0.3 s after s1, 4 s after s2.
  const specs: Record<string, ClipSpec> = { a: { sentences: [["Doing this by hand took all afternoon.", 1, 3], ["It was slow.", 3.3, 5], ["Now it takes ten minutes.", 9, 11]] } };
  const pieces = (p: CutPlan) => p.segments.map((s) => [s.start, s.end]);

  it("leaves short pauses alone and shortens long ones to the brief's limit", () => {
    const { plan: p } = plan(setup(specs));
    expect(pieces(p)).toEqual([[0.88, 3.15], [3.15, 5.225], [8.775, 11.12]]);
    expect(p.pauses).toEqual([{ clipId: "a", start: 5, end: 9, keptSec: 0.45 }]);
    // What is left of the pause is exactly the limit.
    expect(5.225 - 5 + (9 - 8.775)).toBeCloseTo(0.45, 6);
  });

  it("leaves a pause whole where shortening it would save under half a second: a cut in one shot is a visible jump", () => {
    const { plan: p } = plan(setup({ a: { sentences: [["Doing this by hand took all afternoon.", 1, 3], ["It was slow.", 3.8, 5]] } }));
    expect(p.segments[0]!.end).toBe(p.segments[1]!.start); // one continuous piece
    expect(p.pauses).toEqual([{ clipId: "a", start: 3, end: 3.8, keptSec: 0.8 }]);
  });

  it("leaves no flash of a shot between two cuts: the smaller pause beside it plays whole, unless that is seconds of nothing", () => {
    // "OK." (0.3 s), a pause of 1.3 s, a line: the shot would open on a flash and jump.
    const open = (pause: number) => plan(setup({ a: { sentences: [["OK.", 1, 1.3], ["This is where we stayed for four days.", 1.3 + pause, 5 + pause]] } })).plan;
    expect(pieces(open(1.3))[0]![1]).toBe(pieces(open(1.3))[1]![0]);
    expect(open(1.3).pauses).toEqual([{ clipId: "a", start: 1.3, end: 2.6, keptSec: 1.3 }]);
    expect(open(3).pauses[0]!.keptSec).toBe(0.45); // 3 s of nothing is worse
    // Between two cuts it joins the side that costs less, and only as far as needed.
    const mid = plan(setup({ a: { sentences: [["Doing this by hand took all afternoon.", 1, 3], ["Really.", 4.4, 4.8], ["Now it takes ten minutes.", 5.8, 8]] } })).plan;
    expect(mid.pauses.map((p) => p.keptSec)).toEqual([0.45, 1]);
    // A human's mark stays.
    const marked = plan(setup({ a: { sentences: [["OK.", 1, 1.3], ["This is where we stayed for four days.", 2.6, 6]] } }, {}, { keepPauses: [{ clipId: "a", time: 2, keepSec: 0.3 }] })).plan;
    expect(marked.pauses[0]!.keptSec).toBe(0.3);
  });

  it.each([["relaxed", 0.8, 0.15], ["tight", 0.25, 0.08]] as const)("uses the limit of %s pacing", (pacing, maxPauseSec, padSec) => {
    const { plan: p } = plan(setup(specs, { pacing, maxPauseSec, padSec }));
    expect(p.pauses.at(-1)).toMatchObject({ start: 5, keptSec: maxPauseSec });
    expect(p.segments.at(-1)!.start).toBeCloseTo(9 - maxPauseSec / 2, 6);
  });

  it("keeps a marked pause at full length", () => {
    const r = plan(setup(specs, {}, { keepPauses: [{ clipId: "a", time: 6.5 }] }));
    expect(pieces(r.plan)).toEqual([[0.88, 3.15], [3.15, 7], [7, 11.12]]);
    expect(r.plan.pauses).toEqual([{ clipId: "a", start: 5, end: 9, keptSec: 4 }]);
    expect(r.plan.keepPauses).toEqual([{ clipId: "a", time: 6.5 }]);
    expect(r.warnings).toEqual([]);
  });

  it("keeps as much of a marked pause as the mark says, over or under the limit; the later mark counts", () => {
    const at = (...keepSec: Array<number | undefined>) => plan(setup(specs, {}, { keepPauses: keepSec.map((k, i) => ({ clipId: "a", time: 6 + i, ...(k && { keepSec: k }) })) })).plan;
    expect(pieces(at(1.2)).slice(1)).toEqual([[3.15, 5.6], [8.4, 11.12]]);
    expect(at(1.2).pauses).toEqual([{ clipId: "a", start: 5, end: 9, keptSec: 1.2 }]);
    expect(at(0.2).pauses[0]!.keptSec).toBe(0.2);
    expect(at(10).pauses[0]!.keptSec).toBe(4);
    expect(at(undefined, 2).pauses[0]!.keptSec).toBe(2);
  });

  it("keeps a mark that matches no pause, and says so", () => {
    const r = plan(setup(specs, {}, { keepPauses: [{ clipId: "a", time: 2 }] }));
    expect(r.plan.keepPauses).toHaveLength(1);
    expect(r.warnings).toEqual([{ code: "pause_not_found", message: expect.stringContaining("5–9") }]);
  });

  it("does not join sentences when one between them is dropped", () => {
    const { plan: p } = plan(setup({ a: { sentences: [A, ["Um.", 3.2, 3.4], ["And here we go again now.", 3.6, 5]] } }));
    expect(pieces(p)).toEqual([[0.88, 3.1], [3.5, 5.12]]);
    expect(p.pauses).toEqual([]);
  });
});

describe("pauses inside a sentence", () => {
  // A 3 s pause inside s1 and another take of the line; s3 follows after 0.3 s.
  const line: S = ["First, mount the camera on the tripod.", 1, 7, false, [[2, 5]]];
  const input = setup({ a: { sentences: [line, ["First, mount the camera", 9, 10], ["Then check that the lens is clean.", 10.3, 12]] } });
  const pieces = (p: CutPlan) => p.segments.map((s) => [s.sentenceIds.join(), s.start, s.end]);

  it("are shortened like those between sentences, and the sentence stays whole", () => {
    const { plan: p } = plan(input);
    expect(pieces(p)).toEqual([["s1", 0.88, 2.225], ["s1", 4.775, 7.12], ["s3", 10.18, 12.12]]);
    expect(p.pauses).toEqual([{ clipId: "a", start: 2, end: 5, keptSec: 0.45 }]);
    expect(p.segments.map((s) => s.alternatives.length)).toEqual([1, 0, 0]);
    expect(p.segments[1]!.reason).toContain("Continued");
  });

  it("can be marked to keep", () => {
    expect(pieces(plan({ ...input, keepPauses: [{ clipId: "a", time: 3 }] }).plan).slice(0, 2)).toEqual([["s1", 0.88, 3.5], ["s1", 3.5, 7.12]]);
  });

  it("offers the whole sentence as another take, and moves all its parts together", () => {
    const both = plan(setup({ a: { sentences: [line, B] }, b: { sentences: [[line[0], 1, 3]] } })).plan;
    const alternatives = both.segments.flatMap((s) => s.alternatives.map((x) => [x.clipId, x.start, x.end]));
    expect(alternatives).toEqual([both.segments[0]!.clipId === "a" ? ["b", 0.88, 3.12] : ["a", 0.88, 7.12]]);
    const moved = plan(setup({ a: { sentences: [A, ["First, mount the camera on", 4, 5], B] }, b: { sentences: [line] } })).plan;
    expect(order(moved)).toEqual(["a:s1", "b:s1", "b:s1", "a:s3"]);
  });

  it("are the only places to cut a sentence, and all of it has to play in order", () => {
    const codes = (change: (p: CutPlan) => void) => {
      const p = structuredClone(buildCutPlan(input).plan);
      change(p);
      p.totalDurationSec = p.segments.reduce((t, s) => t + s.end - s.start, 0);
      return validateCutPlan(p, input).map((x) => x.code);
    };
    expect(codes((p) => { p.segments.splice(0, 2, { ...p.segments[0]!, end: 7.12 }); })).toEqual([]);
    expect(codes((p) => { p.segments[1]!.start = 5.5; })).toEqual(["cuts_sentence"]);
    expect(codes((p) => { p.segments.splice(1, 1); })).toEqual(["partial_sentence"]);
    expect(codes((p) => { p.segments.reverse(); })).toEqual(["partial_sentence", "partial_sentence"]);
  });
});

describe("validation", () => {
  const input = setup({
    a: { sentences: [A, [MOUNT, 4, 6], ["First, um, mount the camera on the tripod.", 7, 9], B] },
    b: { durationSec: 4 },
  }, {}, { keepPauses: [] });
  let p: CutPlan;
  beforeEach(() => {
    p = structuredClone(buildCutPlan(input).plan);
  });
  const codes = () => [...new Set(validateCutPlan(p, input).map((x) => x.code))];

  it("accepts edits that keep whole sentences", () => {
    // Swap in the other take, drop a line, use part of a silent clip.
    const take = p.segments[1]!;
    const alt = take.alternatives[0]!;
    const { alternatives: _, ...swapped } = take;
    p.segments[1] = { ...swapped, ...{ clipId: alt.clipId, sentenceIds: alt.sentenceIds, start: alt.start, end: alt.end }, alternatives: [{ clipId: take.clipId, sentenceIds: take.sentenceIds, start: take.start, end: take.end, score: 0.9 }] };
    p.dropped = [{ clipId: "a", sentenceIds: ["s2"], reason: "Swapped." }, { clipId: "a", sentenceIds: ["s4"], reason: "Not needed." }];
    p.segments = p.segments.filter((s) => s.sentenceIds[0] !== "s4");
    Object.assign(p.segments.at(-1)!, { start: 1, end: 2 });
    p.segments[1]!.alternatives[0]!.score = null; // not scored
    expect(CutPlanSchema.safeParse(p).success).toBe(true);
    p.totalDurationSec = p.segments.reduce((t, s) => t + s.end - s.start, 0);
    expect(validateCutPlan(p, input)).toEqual([]);
  });

  it.each<[string, (p: CutPlan) => void, string[]]>([
    ["a cut inside a sentence", (x) => { x.segments[0]!.end = 2.5; }, ["cuts_sentence"]],
    ["speech that is not listed", (x) => { x.segments[0]!.end = 6.5; }, ["wrong_sentences"]],
    ["a listed sentence that is not played", (x) => { x.segments[0]!.sentenceIds.push("s4"); }, ["wrong_sentences"]],
    ["a repeated sentence id", (x) => { x.segments[0]!.sentenceIds.push("s1"); }, ["wrong_sentences"]],
    ["an unknown clip", (x) => { x.segments.push({ ...x.segments[0]!, clipId: "nope", start: 0, end: 1 }); }, ["unknown_clip"]],
    ["an unknown sentence", (x) => { x.dropped.push({ clipId: "a", sentenceIds: ["s99"], reason: "x" }); }, ["unknown_sentence"]],
    ["a range outside the clip", (x) => { x.segments.at(-1)!.end = 40; }, ["bad_range"]],
    ["a sentence that disappeared", (x) => { x.dropped = []; }, ["unaccounted"]],
    ["a clip that disappeared", (x) => { x.segments.pop(); }, ["unaccounted"]],
    ["something both kept and dropped", (x) => { x.dropped.push({ clipId: "a", sentenceIds: ["s1"], reason: "x" }); }, ["kept_and_dropped"]],
    ["a repeated line without its other takes", (x) => { x.segments[1]!.alternatives = []; }, ["missing_alternatives"]],
    ["a bad alternative", (x) => { x.segments[1]!.alternatives[0]!.end = 8; }, ["cuts_sentence"]],
  ])("finds %s", (_, change, expected) => {
    change(p);
    p.totalDurationSec = p.segments.reduce((t, s) => t + s.end - s.start, 0);
    expect(codes()).toEqual(expected);
  });

  it("finds a wrong total", () => {
    p.totalDurationSec += 1;
    expect(codes()).toEqual(["wrong_total"]);
  });

  it("finds a marked pause that the cut still shortens", () => {
    const pauses = setup({ a: { sentences: [["One two three four.", 1, 3], ["Five six seven eight.", 7, 9]] } });
    p = structuredClone(buildCutPlan(pauses).plan);
    p.keepPauses = [{ clipId: "a", time: 5 }];
    expect(validateCutPlan(p, pauses).map((x) => [x.code, x.at])).toEqual([["pause_not_kept", "segments[0]"]]);
    // 0.45 s is left: right for that mark, but wrong when both sentences play as one segment, with all 4 s.
    p.keepPauses = [{ clipId: "a", time: 5, keepSec: 0.45 }];
    expect(validateCutPlan(p, pauses)).toEqual([]);
    const [first, second] = [p.segments[0]!, p.segments[1]!];
    p.segments = [{ ...first, sentenceIds: ["s1", "s2"], end: second.end }];
    p.totalDurationSec = second.end - first.start;
    expect(validateCutPlan(p, pauses).map((x) => x.code)).toEqual(["pause_not_kept"]);
    p.keepPauses = [{ clipId: "a", time: 5 }];
    expect(validateCutPlan(p, pauses)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The whole step on generated footage: the same lines in three files, best takes first.
// ---------------------------------------------------------------------------

describe("createCutPlan on generated footage", () => {
  const expected = (JSON.parse(readFileSync(join(GENERATED_DIR, "expected.json"), "utf8")) as { clips: ExpectedClip[] }).clips;
  let workDir: string;
  let manifestPath: string;
  const planFile = () => join(workDir, "cut_plan.json");

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-plan-"));
    const scan = await scanFolder(FOOTAGE_DIR, { workDir });
    manifestPath = scan.manifestPath;
    await mkdir(join(workDir, "transcripts"));
    // Exact words from the ground truth for clips 17–19 and the talking-head clip (clip 8).
    const spoken = expected.flatMap((e) => (e.lines ? [{ file: e.file, lines: e.lines }] : e.file === "clip8_talk_ng.mp4" ? [{ file: e.file, lines: voice.lines }] : []));
    for (const { file, lines } of spoken) {
      const clip = scan.manifest.clips.find((c) => c.relPath === file)!;
      const words = lines.flatMap((l): Word[] => {
        const tokens = (l.text ?? textOf(l.id)).split(" ");
        const step = (l.endSec - l.startSec) / tokens.length;
        return tokens.map((text, k) => ({ text, start: l.startSec + k * step, end: l.startSec + (k + 1) * step }));
      });
      clip.transcript = `transcripts/${clip.id}.json`;
      await writeFile(join(workDir, clip.transcript), JSON.stringify(buildTranscript(words, await readWavMono16(join(workDir, clip.audioWav!)), { clipId: clip.id, model: "truth", language: "en", sourceMtimeMs: clip.mtimeMs })));
    }
    await writeFile(manifestPath, JSON.stringify(scan.manifest));
  });
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("needs a brief", async () => {
    await expect.soft(createCutPlan(manifestPath)).rejects.toThrow(/No edit_brief.*unchanged.*siftcut brief .+/i);
    await expect(checkCutPlan(manifestPath)).rejects.toThrow(/cut_plan.json.*unchanged.*siftcut plan .+/i);
  });

  it("only one concurrent plan can create the cut without --force", async () => {
    await writeEditBrief(manifestPath, createEditBrief("selects", { purpose: "edit" }));
    const results = await Promise.allSettled([createCutPlan(manifestPath), createCutPlan(manifestPath)]);
    await rm(planFile(), { force: true });
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("writes a valid plan: each line once, its other takes as alternatives, every clip accounted for", async () => {
    // Standard pacing: the fixture's 0.8 s pauses are longer than its limit.
    const brief = createEditBrief("selects", { purpose: "edit" });
    await writeEditBrief(manifestPath, { ...brief, params: { ...brief.params, pacing: "standard", ...PACING_TABLE.standard } });
    const { plan: p, backupPath } = await createCutPlan(manifestPath);
    expect(backupPath).toBeNull();
    expect(await readCutPlan(planFile())).toEqual(p);
    expect((await checkCutPlan(manifestPath)).problems).toEqual([]);

    // Four takes each of two lines: l2 and l3, l4 and l5 in clip 8, and two more of each in clips 17–19.
    const restarted = expected.find((e) => e.file === "clip20_restart.mp4")!;
    const spoken = p.segments.filter((s) => s.sentenceIds.length && s.clipId !== "clip20_restart");
    expect(spoken).toHaveLength(4);
    expect(spoken.map((s) => s.alternatives.length)).toEqual([0, 3, 3, 0]);
    // Clip 20: the restart phrase and the unfinished line (one sentence, though it has a pause in it) are gone; the two complete lines are whole.
    const kept = p.segments.filter((s) => s.clipId === "clip20_restart");
    const wanted = restarted.lines!.filter((l) => l.expect === "keep");
    expect(kept).toHaveLength(wanted.length);
    wanted.forEach((l, i) => {
      expect(Math.abs(kept[i]!.start - (l.startSec - 0.12))).toBeLessThan(0.06);
      expect(Math.abs(kept[i]!.end - (l.endSec + 0.12))).toBeLessThan(0.06);
    });
    expect(p.dropped.filter((d) => d.clipId === "clip20_restart").map((d) => [d.sentenceIds, d.reason.includes("Unfinished")])).toEqual([[["s2"], true], [["s3"], false]]);
    const rejected = expected.filter((e) => e.flags.includes("misfire") || e.flags.includes("black"));
    expect(p.dropped.filter((d) => !d.sentenceIds.length)).toHaveLength(rejected.length);
  });

  it("does not overwrite a plan unless forced; then it keeps a backup and the marked pauses", async () => {
    // Keep every line, so lines of one clip play in a row and the fixture's 0.8 s pauses between them are in the cut,
    // whichever takes win (that depends on the audio, and so on the ffmpeg version).
    const brief = createEditBrief("selects", { purpose: "edit" });
    await writeEditBrief(manifestPath, { ...brief, params: { ...brief.params, pacing: "standard", ...PACING_TABLE.standard, dropRetakes: false } });
    await createCutPlan(manifestPath, { force: true });
    const edited = await readCutPlan(planFile());
    edited.segments[0]!.reason = "Edited by hand.";
    await writeFile(planFile(), JSON.stringify(edited));
    await expect.soft(createCutPlan(manifestPath)).rejects.toThrow(/unchanged.*siftcut plan .*--force.*backup.json/i);
    expect((await readCutPlan(planFile())).segments[0]!.reason).toBe("Edited by hand.");

    // Mark the longest shortened pause, by file name; it must survive the next run too.
    const pause = [...edited.pauses].sort((a, b) => b.end - b.start - (a.end - a.start))[0];
    const mark = pause ? { clipId: `${pause.clipId}.mp4`, time: (pause.start + pause.end) / 2 } : null;
    expect(mark, "the fixture has a pause longer than the limit").not.toBeNull();
    const first = await createCutPlan(manifestPath, { force: true, keepPauses: [{ ...mark!, keepSec: 0.2 }, mark!] });
    expect((await readCutPlan(first.backupPath!)).segments[0]!.reason).toBe("Edited by hand.");
    const second = await createCutPlan(manifestPath, { force: true });
    for (const r of [first, second]) {
      const kept = r.plan.pauses.find((x) => x.clipId === pause!.clipId && x.start === pause!.start)!;
      expect(kept.keptSec).toBeCloseTo(pause!.end - pause!.start, 2);
      expect(r.plan.keepPauses).toEqual([{ clipId: pause!.clipId, time: mark!.time }]);
    }
    expect(second.plan.totalDurationSec).toBeGreaterThan(edited.totalDurationSec);
  });

  it("explains what is wrong with a hand-edited file, including misspelled keys", async () => {
    const good = await readFile(planFile(), "utf8");
    await writeFile(planFile(), "{");
    await expect.soft(readCutPlan(planFile())).rejects.toThrow(/cut_plan.json.*JSON.*unchanged.*restore/i);
    await expect.soft(createCutPlan(manifestPath, { force: true })).rejects.toThrow(/cut_plan.json.*JSON.*unchanged.*restore/i);
    expect(await readFile(planFile(), "utf8")).toBe("{");
    await writeFile(planFile(), "{}");
    await expect.soft(createCutPlan(manifestPath, { force: true })).rejects.toThrow(/keepPauses.*unchanged.*restore/i);
    expect(await readFile(planFile(), "utf8")).toBe("{}");
    const { confidence: _, ...noConfidence } = (JSON.parse(good) as CutPlan).segments[0]!;
    await writeFile(planFile(), JSON.stringify({ ...JSON.parse(good), keepPause: [], segments: [noConfidence] }));
    await expect(checkCutPlan(manifestPath)).rejects.toThrow(/segments\.0\.confidence: Required[\s\S]*keepPause/);
    await expect.soft(readCutPlan(planFile())).rejects.toThrow(/unchanged.*repair/i);
    await writeFile(planFile(), good);
    await expect(createCutPlan(manifestPath, { force: true, keepPauses: [{ clipId: "nope", time: 1 }] })).rejects.toThrow(/No clip "nope".*unchanged.*--keep-pause/i);
    expect(await readFile(planFile(), "utf8")).toBe(good);
  });
});
