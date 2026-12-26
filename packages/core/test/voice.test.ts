import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { VOICE_DIR } from "../../../scripts/gen-fixtures.ts";
import { buildTranscript } from "../src/transcribe/index.ts";
import { loadVoice, MIN_VOICE_SEC, voiceSec, wordsAtVoice, type Voice } from "../src/transcribe/voice.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import type { Word } from "../src/transcribe/whisper.ts";

const RATE = 16000;
/** Low rumbling noise in slow waves: what a camera hears under water. */
function water(sec: number): Float32Array {
  const out = new Float32Array(sec * RATE);
  let [seed, low] = [7, 0];
  for (let i = 0; i < out.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    low += 0.03 * ((seed / 0x3fffffff - 1) - low);
    out[i] = low * (1.2 + Math.sin(i / RATE)) * 0.8;
  }
  return out;
}

let detect: (samples: Float32Array) => Promise<Voice>;
let talk: Float32Array;
beforeAll(async () => {
  detect = await loadVoice();
  talk = (await readWavMono16(join(VOICE_DIR, "talk_ng.wav"))).samples;
});

describe("the voice detector", () => {
  it("hears the speaker, and nobody in water noise or a tone", async () => {
    expect(voiceSec(await detect(talk))).toBeGreaterThan((talk.length / RATE) * 0.4);
    expect(voiceSec(await detect(water(20)))).toBeLessThan(MIN_VOICE_SEC);
    expect(voiceSec(await detect(Float32Array.from({ length: 5 * RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / RATE))))).toBeLessThan(MIN_VOICE_SEC);
  });

  it("leaves out a line written where nobody speaks and keeps the one that was said", async () => {
    // Water, then the speaker, with a line of whisper's for each.
    const samples = new Float32Array(10 * RATE + talk.length);
    samples.set(water(10));
    samples.set(talk, 10 * RATE);
    const words: Word[] = [
      { text: "我可以看到你了", start: 0, end: 2.4 },
      { text: "字幕:CM", start: 4, end: 9 },
      { text: "大家好,今天讲三脚架", start: 10.2, end: 14 },
    ];
    const o = { clipId: "c", model: "t", language: "zh", sourceMtimeMs: 0 };
    const t = buildTranscript(words, { samples, sampleRate: RATE, voice: await detect(samples) }, o);
    expect(t.sentences.map((s) => [s.id, s.text])).toEqual([["s1", "大家好,今天讲三脚架"]]);
    expect(t.unheard).toEqual(["我可以看到你了", "字幕:CM"]);
    // Without a detector (older callers, tests) nothing is judged.
    expect(buildTranscript(words, { samples, sampleRate: RATE }, o)).toMatchObject({ unheard: [], sentences: [{ text: "我可以看到你了" }, {}, {}] });
  });

  it("puts a phrase where it is said when whisper starts it seconds before", async () => {
    const samples = new Float32Array(10 * RATE + talk.length);
    samples.set(water(10));
    samples.set(talk, 10 * RATE);
    const voice = await detect(samples);
    const first = voice.findIndex((p, k) => k * 0.032 > 9 && p >= 0.5) * 0.032;
    const words: Word[] = [{ text: "大家好,今天讲三脚架", start: 0, end: 14 }];
    const t = buildTranscript(words, { samples, sampleRate: RATE, voice }, { clipId: "c", model: "t", language: "zh", sourceMtimeMs: 0 });
    expect(Math.abs(t.sentences[0]!.start - first)).toBeLessThan(0.3);
    expect(t.words[0]!.start).toBe(t.sentences[0]!.start);
    expect(t.sentences[0]!.speechStart).toBeGreaterThan(9.5);
    // Whisper's words of a language with spaces are short, and stay as they are.
    expect(buildTranscript(words, { samples, sampleRate: RATE, voice }, { clipId: "c", model: "t", language: "en", sourceMtimeMs: 0 }).words[0]!.start).toBe(0);
  });

  it("does not spread a phrase over a click far from it, nor move it for a few tenths or where the voice cannot hold it", () => {
    const at = (...runs: [number, number][]) => Float32Array.from({ length: 1000 }, (_, k) => (runs.some(([a, b]) => k * 0.032 >= a && k * 0.032 < b) ? 0.9 : 0.01));
    const phrase = (text: string, start = 0, end = 20) => [{ text, start, end }];
    const moved = (voice: Voice, words = phrase("有那么长的鱼在这儿")) => wordsAtVoice(words, voice).map((w) => [w.start, w.end].map((x) => Math.round(x)))[0];
    expect(moved(at([0, 0.3], [14, 17]))).toEqual([14, 17]);
    // Two stretches that both count, and a pause inside a line: all of it.
    expect(moved(at([4, 6], [14, 17]))).toEqual([4, 17]);
    expect(wordsAtVoice(phrase("有那么长的鱼", 13.7, 17.2), at([14, 17]))).toEqual(phrase("有那么长的鱼", 13.7, 17.2));
    expect(moved(at([14, 14.5]))).toEqual([0, 20]);
    expect(moved(at())).toEqual([0, 20]);
  });
});
