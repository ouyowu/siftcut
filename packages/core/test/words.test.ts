import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rejectedSegments } from "../src/export/review.ts";
import { buildCutPlan, validateCutPlan, type CutPlan, type PlanContext } from "../src/plan/index.ts";
import { captionsWithoutCut, withCutWords } from "../src/plan/words.ts";
import { applyEdit, editPlan, reviewModel, type WordsRequest } from "../src/review/index.ts";
import { encodeWavMono16 } from "../src/transcribe/wav.ts";
import { setup } from "./helpers/plan-input.ts";

/** What is said, phrase by phrase: text, where it really ends (the sound dips there for a moment), where whisper says it ends. */
type Phrase = [text: string, end: number, heardEnd: number];
const HOTEL: Phrase[] = [["接下来介绍一下酒店", 3, 3.2], ["这里住在哪里呢", 5, 4.8], ["就是它的酒店报价", 7, 7.15], ["大家可以看一下", 9, 9]];
const BOARD: Phrase[] = [["我真的不敢玩", 13, 12.9], ["只有她敢玩", 15, 15]];
const FALL: Phrase[] = [["就是特别怕摔下去", 18, 18]];
const DRONE: Phrase[] = [["然后站起来就更别说了", 21, 21.2], ["我只能玩无人机", 23, 23]];
const LINES: Array<[start: number, phrases: Phrase[]]> = [[1, HOTEL], [11, BOARD], [16, FALL], [19, DRONE]];
const said = (phrases: Phrase[]) => phrases.map(([t]) => t).join("");
const RATE = 16000;

/** The clip's sound: loud while someone speaks, 50 ms much quieter where two phrases meet, near silence between the lines. */
function sound(): Buffer {
  const samples = new Float32Array(RATE * 24);
  for (let i = 0; i < samples.length; i++) {
    const t = i / RATE;
    const line = LINES.find(([start, p]) => t >= start && t < p.at(-1)![1]);
    const dip = line?.[1].slice(0, -1).some(([, end]) => Math.abs(t - end) < 0.025);
    samples[i] = (line ? (dip ? 0.04 : 0.3) : 0.0005) * Math.sin(2 * Math.PI * 220 * t);
  }
  return encodeWavMono16(samples, RATE);
}

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "siftcut-words-"));
  await writeFile(join(dir, "v.wav"), sound());
});
afterAll(() => rm(dir, { recursive: true, force: true }));

function project(language = "zh") {
  const ctx = setup({ v: { sentences: LINES.map(([start, p]) => [said(p), start, p.at(-1)![1]]), durationSec: 24 }, b: { durationSec: 10 } });
  const t = ctx.transcripts.get("v")!;
  t.language = language;
  t.words = LINES.flatMap(([start, p]) => p.map(([text, , heardEnd], i) => ({ text, start: i ? p[i - 1]![2] : start, end: heardEnd, p: 1 }))) as typeof t.words;
  (ctx.manifest.clips[0] as { audioWav?: string }).audioWav = "v.wav";
  const plan = buildCutPlan(ctx).plan;
  return { ctx: ctx as PlanContext, plan };
}
/** The four lines as one shot, the way the director keeps a stretch. */
function asShot() {
  const { ctx, plan } = project();
  const segments = [{ ...plan.segments[0]!, sentenceIds: ["s1", "s2", "s3", "s4"], start: 0.5, end: 23.5, asShot: true as const }, ...plan.segments.filter((s) => s.clipId !== "v")];
  const total = segments.reduce((sum, s) => sum + s.end - s.start, 0);
  return { ctx, plan: { ...plan, segments, pauses: [], totalDurationSec: Math.round(total * 1000) / 1000 } satisfies CutPlan };
}
const cut = async (plan: CutPlan, ctx: PlanContext, request: { text: string } | { phrases: number[] }, key = "v#s1") => {
  const next = await editPlan(plan, ctx, dir, { op: "cut_words", key, ...request } as WordsRequest);
  expect(validateCutPlan(next, ctx)).toEqual([]);
  return next;
};
const played = (p: CutPlan, id = "s1") => p.segments.filter((s) => s.clipId === "v" && s.sentenceIds.includes(id)).map((s) => [s.start, s.end]);
const line = (p: CutPlan, ctx: PlanContext, key = "v#s1") => reviewModel(p, ctx).items.find((i) => i.key === key)!;

describe("words cut out of a kept line", () => {
  it("cuts the end off a line where the sound dips, not where whisper puts the edge", async () => {
    const { ctx, plan } = project();
    const next = await cut(plan, ctx, { text: "就是它的酒店报价，大家可以看一下。" });
    const [[start, end]] = played(next) as [[number, number]];
    expect(start).toBe(played(plan)[0]![0]);
    expect(Math.abs(end - 5)).toBeLessThan(0.04);
    expect(line(next, ctx).text).toBe("接下来介绍一下酒店这里住在哪里呢");
    expect(line(next, ctx).phrases.map((p) => p.out)).toEqual([false, false, true, true]);
    expect(next.totalDurationSec).toBeLessThan(plan.totalDurationSec - 4);
    // The transcript is not touched.
    expect(ctx.transcripts.get("v")!.sentences[0]!.text).toBe(said(HOTEL));
  });

  it("cuts out of the middle and the start, one after the other, and brings all of it back", async () => {
    const { ctx, plan } = project();
    const middle = await cut(plan, ctx, { text: "这里住在哪里呢" });
    const [first, second] = played(middle) as [[number, number], [number, number]];
    expect(played(middle)).toHaveLength(2);
    expect([Math.abs(first[1] - 3) < 0.04, Math.abs(second[0] - 5) < 0.04]).toEqual([true, true]);
    // Not a pause: nothing there to lengthen.
    expect(middle.pauses.filter((p) => p.start > 1 && p.end < 9)).toEqual([]);
    const both = await cut(middle, ctx, { text: "接下来介绍一下酒店" });
    expect(played(both)).toHaveLength(1);
    expect(Math.abs(played(both)[0]![0]! - 5)).toBeLessThan(0.04);
    expect(both.cutWords).toHaveLength(1);
    const back = await cut(both, ctx, { phrases: [] });
    expect(back.cutWords).toBeUndefined();
    expect([played(back), back.totalDurationSec]).toEqual([played(plan), plan.totalDurationSec]);
  });

  it("keeps the words out through other edits of the cut", async () => {
    const { ctx, plan } = project();
    const next = await cut(plan, ctx, { text: "大家可以看一下" });
    const moved = applyEdit(next, ctx, { op: "move", key: "v#s1", after: "v#s2" });
    expect(played(moved)).toEqual(played(next));
    const again = applyEdit(applyEdit(moved, ctx, { op: "drop", key: "v#s1" }), ctx, { op: "keep", key: "v#s1" });
    expect(validateCutPlan(again, ctx)).toEqual([]);
    expect(Math.abs(played(again)[0]![1]! - 7)).toBeLessThan(0.04);
  });

  it("says where a line can be cut, and refuses all of it, words said twice, and English", async () => {
    const { ctx, plan } = project();
    const ask = (request: { text: string } | { phrases: number[] }, c = ctx, p = plan) => editPlan(p, c, dir, { op: "cut_words", key: "v#s1", ...request } as WordsRequest);
    await expect(ask({ text: "酒店报价" })).rejects.toThrow("接下来介绍一下酒店 | 这里住在哪里呢 | 就是它的酒店报价 | 大家可以看一下");
    await expect(ask({ phrases: [0, 1, 2, 3] })).rejects.toThrow("leave the line out instead");
    const twice = project();
    for (const w of twice.ctx.transcripts.get("v")!.words.slice(0, 2)) w.text = "这里";
    twice.ctx.transcripts.get("v")!.sentences[0]!.text = "这里这里就是它的酒店报价大家可以看一下";
    await expect(ask({ text: "这里" }, twice.ctx, twice.plan)).rejects.toThrow("2 times");
    const english = project("en");
    await expect(ask({ text: "大家可以看一下" }, english.ctx, english.plan)).rejects.toThrow("not English");
    expect(line(english.plan, english.ctx).phrases).toEqual([]);
  });

  it("reports a cut whose line was transcribed again and says something else", async () => {
    const { ctx, plan } = project();
    const next = await cut(plan, ctx, { text: "大家可以看一下" });
    const t = ctx.transcripts.get("v")!;
    t.words[3]!.text = "大家可以点一下";
    t.sentences[0]!.text = t.sentences[0]!.text.replace("看", "点");
    expect(validateCutPlan(next, ctx).map((p) => p.code)).toContain("cut_words");
  });
});

describe("words cut out of a stretch kept as shot", () => {
  it("takes a sentence out of the middle and lists it as left out", async () => {
    const { ctx, plan } = asShot();
    expect(validateCutPlan(plan, ctx)).toEqual([]);
    const key = "v#s1+s2+s3+s4";
    const next = await cut(plan, ctx, { text: said(FALL) }, key);
    expect(next.segments.filter((s) => s.clipId === "v").map((s) => s.sentenceIds.join("+"))).toEqual(["s1+s2", "s4"]);
    const [before, after] = next.segments.filter((s) => s.clipId === "v");
    expect([before!.start, after!.end]).toEqual([0.5, 23.5]);
    expect([before!.end > 15 && before!.end < 16, after!.start > 18 && after!.start < 19]).toEqual([true, true]);
    expect(next.dropped.some((d) => d.sentenceIds.join() === "s3")).toBe(true);
  });

  it("cuts across the end of one sentence and the start of the next, and gives the words back", async () => {
    const { ctx, plan } = asShot();
    const key = "v#s1+s2+s3+s4";
    // The end of the first line: the shot goes on right after it.
    const next = await cut(plan, ctx, { phrases: [3, 4] }, key);
    const [before, after] = next.segments.filter((s) => s.clipId === "v");
    expect([Math.abs(before!.end - 7) < 0.04, Math.abs(after!.start - 13) < 0.04]).toEqual([true, true]);
    expect(next.cutWords!.map((w) => w.text)).toEqual(["大家可以看一下", "我真的不敢玩"]);
    // Each of the two shots brings back its own.
    const head = await cut(next, ctx, { phrases: [] }, "v#s1");
    const end = head.segments.find((s) => s.clipId === "v")!.end;
    expect(end >= 9 && end < 11).toBe(true);
    const back = await cut(head, ctx, { phrases: [] }, "v#s2+s3+s4");
    expect(back.cutWords).toBeUndefined();
    const [one, two] = back.segments.filter((s) => s.clipId === "v");
    expect([one!.start, two!.start > 9 && two!.start < 11, two!.end]).toEqual([0.5, true, 23.5]);
  });
});

describe("captions and lists of a cut with words out", () => {
  it("takes the words out of a corrected subtitle and their emphasis words too", async () => {
    const { ctx, plan } = project();
    const subtitles = [{ clipId: "v", sentenceId: "s1", text: "接下来介绍一下饭店，这里住在哪里呢？就是它的酒店报价！大家可以看一下。", highlight: ["饭店"] }, { clipId: "v", sentenceId: "s2", text: "我真的不敢玩" }];
    const over = { clipId: "v", sentenceId: "s1" };
    const titles = [{ kind: "emphasis" as const, text: "报价", over, reason: "x" }, { kind: "emphasis" as const, text: "哪里", over, reason: "x" }, { kind: "place" as const, text: "酒店", over, reason: "x" }];
    const next = await cut({ ...plan, subtitles, titles }, ctx, { text: "就是它的酒店报价" });
    const shown = captionsWithoutCut(next, withCutWords(ctx, next));
    expect(shown.subtitles!.map((s) => s.text)).toEqual(["接下来介绍一下饭店，这里住在哪里呢？大家可以看一下。", "我真的不敢玩"]);
    expect(shown.titles!.map((t) => t.text)).toEqual(["哪里", "酒店"]);
    // The plan keeps them, for when the words come back.
    expect([next.subtitles, next.titles]).toEqual([subtitles, titles]);
  });

  it("lets a caption or B-roll on a moment go with that moment, instead of refusing the edit", async () => {
    const { ctx, plan } = project();
    const at = (seconds: number, text: string) => ({ kind: "reaction" as const, text, over: { clipId: "v", at: seconds }, reason: "x" });
    const broll = (seconds: number) => ({ over: { clipId: "v", sentenceId: "s1", at: seconds }, clipId: "b", start: 0, end: 1, reason: "x" });
    const start: CutPlan = { ...plan, titles: [at(2, "stays"), at(6, "goes"), at(6.8, "about the words after")], cutaways: [broll(2), broll(6)] };
    expect(validateCutPlan(start, ctx)).toEqual([]);
    const next = await cut(start, ctx, { text: "就是它的酒店报价" });
    expect(next.titles!.map((t) => t.text)).toEqual(["stays", "about the words after"]);
    expect(next.titles![1]!.over).toEqual({ clipId: "v", at: played(next)[1]![0] });
    expect(next.cutaways!.map((c) => c.over.at)).toEqual([2]);
    const dropped = applyEdit(start, ctx, { op: "drop", key: "v#s1" });
    expect(dropped.titles).toBeUndefined();
    expect(validateCutPlan(dropped, ctx)).toEqual([]);
  });

  it("puts the words on the timeline of what was left out", async () => {
    const { ctx, plan } = project();
    const next = await cut(plan, ctx, { text: "就是它的酒店报价" });
    (ctx.manifest.clips[0] as { video?: unknown }).video = {};
    const out = rejectedSegments(next, withCutWords(ctx, next)).find((r) => r.segment.reason.includes("就是它的酒店报价"))!;
    expect([Math.abs(out.segment.start - 5) < 0.04, Math.abs(out.segment.end - 7) < 0.04]).toEqual([true, true]);
  });
});
