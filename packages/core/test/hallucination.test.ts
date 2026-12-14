import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOOP_MIN_REPEATS, findRepetitionLoop, isLoopText } from "../src/transcribe/hallucination.ts";
import { buildCutPlan } from "../src/plan/index.ts";
import { VOICE_DIR, type VoiceScript } from "../../../scripts/gen-fixtures.ts";
import type { Transcript } from "../src/transcribe/schema.ts";
import { setup } from "./helpers/plan-input.ts";

// Sentences whisper (base.en) wrote for clips of the real-footage test of 2026-12-02.
const CHANT_0161 = [...Array(14).fill("I'm going to eat some of the food."), "Wish you a better have what you want."];
const MUSIC_0152 = [
  "I'm going to try to get my hands on my hands, and then I'm going to put a little bit of room here and then I'm going to set up a little help when I'm out right now.",
  "I'm going to put a little help when I'm out right now because I'm going to put a little help when I'm out right now.",
  "And then I'm going to put a little help when I'm out right now.",
  ...["So, ", "So, ", "", "So, ", "So, ", "So, ", "So, ", "", "So, ", "So, ", "So, ", "So, "].map((so) => `${so}I'm going to do a little help when I'm out right now.`),
];
// The maintainer's English clip: a false start, "sorry", and the full take.
const ENGLISH_1395 = ["First I put every,", "sorry,", "first I put every clicks from my video shop to that."];

describe("whisper repetition loops", () => {
  it("finds the loops whisper wrote on chanting and music", () => {
    expect(findRepetitionLoop(CHANT_0161)).toEqual({ text: "I'm going to eat some of the food.", repeats: 14 });
    expect(findRepetitionLoop(MUSIC_0152)?.repeats).toBeGreaterThanOrEqual(12);
  });

  it("leaves real retakes alone: a line said up to four times in a row", () => {
    expect(findRepetitionLoop(ENGLISH_1395)).toBeNull();
    const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
    expect(findRepetitionLoop(voice.lines.map((l) => l.text))).toBeNull();
    const line = "First, mount the camera on the tripod and lock each leg from the bottom up.";
    expect(findRepetitionLoop(["Hi everyone.", ...Array(LOOP_MIN_REPEATS - 1).fill(line), "Then check the lens."])).toBeNull();
    expect(findRepetitionLoop(Array(LOOP_MIN_REPEATS).fill(line))?.repeats).toBe(LOOP_MIN_REPEATS);
  });

  it("finds a Chinese loop that says the phrase a different number of times in each sentence", () => {
    // Clip 0176 of the Japan footage (SERIES-DATA, 2026-12-09): 29 of 32 sentences were this phrase, once to five times.
    const p = "外面老外开的挺高兴的";
    const clip = ["来东京怎么能不打打卡中国的土特产呢", "他怎么没有那个模板", p + p, p, p.repeat(3), p, p.repeat(5), p.repeat(2) + "在", p];
    expect(findRepetitionLoop(clip)).toMatchObject({ text: p + p, repeats: 7 });
  });

  it("knows a phrase looped inside itself from speech that repeats a word", () => {
    // As large-v3-turbo wrote them on the Japan footage.
    for (const loop of ["好,好,好,好,好,好,好,好,好,好,好,好,好,好", "一路上路上路上路上路上路上路上路上", "在北京的北京的北京的北京的北京的北京", "整个小鸟的小鸟鸟的小鸟" + "整个小鸟".repeat(18), "i love you oh ".repeat(7)])
      expect(isLoopText(loop), loop).toBe(true);
    for (const speech of ["对对对", "哈哈哈", "我真的真的真的很喜欢", "我讨论了".repeat(LOOP_MIN_REPEATS - 1), "OK 现在这里就是横滨国际展览中心", "Bye bye bye."])
      expect(isLoopText(speech), speech).toBe(false);
  });

  it("makes the plan keep such a clip whole, as footage without speech, and say why", () => {
    const ctx = setup({ chant: { durationSec: 29 }, talk: { sentences: [["Hi everyone.", 1, 2]] } });
    const discarded = { reason: 'whisper wrote "I\'m going to eat some of the food." 14 times in a row', sentences: CHANT_0161 };
    (ctx.transcripts as Map<string, Transcript>).set("chant", { ...ctx.transcripts.get("talk")!, clipId: "chant", sentences: [], discarded, durationSec: 29 });
    const { plan } = buildCutPlan(ctx);
    const chant = plan.segments.find((s) => s.clipId === "chant")!;
    expect(chant).toMatchObject({ sentenceIds: [], start: 0, end: 29, review: true });
    expect(chant.reason).toMatch(/^Transcript discarded \(whisper wrote .* 14 times in a row\), so it counts as no speech/);
    expect(plan.dropped.some((d) => d.clipId === "chant")).toBe(false);
  });
});
