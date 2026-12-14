import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFolder } from "../src/scan.ts";
import { DEFAULT_TAKE_SETTINGS as S, TakesSchema, findTakes, groupTakes, rankTakes, scoreTake, type ClipAudio, type TakeInput, type Takes } from "../src/takes/index.ts";
import { coverage, findFillers, findStutters } from "../src/takes/score.ts";
import { energyEnvelope } from "../src/transcribe/align.ts";
import { buildTranscript } from "../src/transcribe/index.ts";
import { detectRetakes, normalizeText } from "../src/transcribe/retakes.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import type { Word } from "../src/transcribe/whisper.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { FOOTAGE_DIR, GENERATED_DIR, VOICE_DIR, type ExpectedClip, type VoiceScript } from "../../../scripts/gen-fixtures.ts";

const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;

/** "clip: sentence | sentence" → lines in shooting order, ids like "a1". */
function lines(clips: Record<string, string[]>) {
  return Object.entries(clips).flatMap(([clipId, texts]) => texts.map((text, index) => ({ clipId, sentenceId: `${clipId}${index + 1}`, text, index })));
}
const ids = (clips: Record<string, string[]>) => groupTakes(lines(clips), S).map((g) => g.members.map((m) => m.sentenceId));

describe("grouping takes", () => {
  it("groups the fixture's retakes", () => {
    const g = groupTakes(voice.lines.map((l, index) => ({ clipId: "c", sentenceId: l.id, text: l.text, index })), S);
    expect(g.map((x) => [x.reference.sentenceId, x.members.map((m) => m.sentenceId)])).toEqual([
      ["l3", ["l2", "l3"]],
      ["l4", ["l4", "l5"]],
    ]);
  });

  it("finds takes in different clips, but not short lines that simply recur", () => {
    expect(ids({ a: ["Mount the camera on the tripod first."], b: ["Something else entirely here."], c: ["First, mount the camera on the tripod."] })).toEqual([]);
    expect(ids({ a: ["Mount the camera on the tripod."], b: ["Something else entirely here."], c: ["Mount the camera on a tripod."] })).toEqual([["a1", "c1"]]);
    expect(ids({ a: ["Okay, let's go."], b: ["Okay, let's go."] })).toEqual([]);
  });

  it("only compares nearby sentences within a clip, but follows a long run of retakes", () => {
    const line = "The battery lasts for two days.";
    expect(ids({ a: [line, "One thing.", "Another thing here.", "A third point now.", "And a fourth one.", line] })).toEqual([]);
    expect(ids({ a: [line, line, line, line, line, line] })).toEqual([["a1", "a2", "a3", "a4", "a5", "a6"]]);
  });

  it("does not chain similar but different lines together", () => {
    // a~b and b~c pass the threshold, a~c does not.
    const a = "one two three four five six seven eight nine ten";
    const b = "one two three four five six seven eight nine red";
    const c = "one two three four five six seven eight blue red";
    const d = "one two three four five six seven green blue red";
    expect(ids({ x: [a, b, c, d] })).toEqual([["x1", "x2", "x3"]]);
  });

  it("gives an abandoned start to one line only", () => {
    const groups = ids({ a: ["The main reason is", "The main reason is battery life.", "The main reason is the great low light camera."] });
    expect(groups).toEqual([["a1", "a2"]]);
  });

  it("matches an abandoned start with a complete take recorded before it, also in another clip", () => {
    const full = "Today I will show you how to set up the camera.";
    const start = "Today I will show you";
    expect(ids({ a: [full], b: [start] })).toEqual([["a1", "b1"]]);
    expect(ids({ a: [full, start] })).toEqual([["a1", "a2"]]);
    expect(ids({ a: [full], b: [start, "Something else."], c: [start] })).toEqual([["a1", "b1", "c1"]]);
    const g = groupTakes(lines({ a: [full], b: [start] }), S)[0]!;
    expect(g.reference.sentenceId).toBe("a1"); // the abandoned take never sets the wording
  });

  it("prefers the line after an abandoned start, and the closest one before it otherwise", () => {
    const start = "The main reason I bought";
    const one = "The main reason I bought this is the long battery life.";
    const two = "The main reason I bought that was a big discount at the shop.";
    expect(ids({ a: [one], b: [start], c: [two] })).toEqual([["b1", "c1"]]);
    expect(ids({ a: [two], b: [one], c: [start] })).toEqual([["b1", "c1"]]);
  });

  it("works for Chinese, which has no spaces", () => {
    expect(normalizeText("大家好，我是A！")).toEqual(["大", "家", "好", "我", "是", "a"]);
    expect(ids({ a: ["现在法会就要开始了", "现在法会就开始了。", "大家人手一个椰子"] })).toEqual([["a1", "a2"]]);
    expect(detectRetakes([{ id: "1", text: "第一个环节呢" }, { id: "2", text: "第一个环节呢就是要先请地主神" }])[0]).toMatchObject({ ng: true, reason: "false_start", retakeOf: "2" });
  });
});

describe("text measures", () => {
  it("finds fillers, but not words that only sometimes are", () => {
    expect(findFillers(normalizeText("Um, I like, uh, this camera"))).toEqual(["um", "uh"]);
    expect(findFillers(normalizeText("嗯那个相机"))).toEqual(["嗯"]);
  });
  it("finds repeated words and phrases, but not ordinary Chinese doubling", () => {
    expect(findStutters(normalizeText("set up the set up the camera"))).toEqual(["set up the"]);
    expect(findStutters(normalizeText("the the camera"))).toEqual(["the"]);
    expect(findStutters(normalizeText("我这有我这有"))).toEqual(["我 这 有"]);
    expect(findStutters(normalizeText("谢谢大家来看看"))).toEqual([]);
  });
  it("measures how much of the line is said, in order", () => {
    expect(coverage(["a", "b"], ["a", "b", "c", "d"])).toBe(0.5);
    expect(coverage(["a", "x", "b", "c", "d"], ["a", "b", "c", "d"])).toBe(1);
    expect(coverage(["d", "c", "b", "a"], ["a", "b", "c", "d"])).toBe(0.25);
  });
});

describe("scoring and ranking", () => {
  const LINE = "First, mount the camera on the tripod.";
  const rate = 16000;
  let speech: Float32Array; // the fixture's l5, clean

  beforeAll(async () => {
    const wav = await readWavMono16(join(VOICE_DIR, "talk_ng.wav"));
    const l5 = voice.lines.find((l) => l.id === "l5")!;
    speech = wav.samples.slice(Math.round(l5.startSec * rate), Math.round(l5.endSec * rate));
  });

  /** A take made of `samples` with 0.5 s of room tone either side. */
  function take(id: string, text: string, samples: Float32Array, o: { noise?: number } & Partial<TakeInput> = {}): TakeInput {
    const { noise = 0.0003, ...rest } = o;
    const pad = rate / 2;
    const all = new Float32Array(samples.length + 2 * pad);
    all.set(samples, pad);
    for (let i = 0; i < all.length; i++) all[i]! += noise * Math.sin(i * 1.7);
    const audio: ClipAudio = { samples: all, sampleRate: rate, env: energyEnvelope(all, rate), noiseFloorDb: 20 * Math.log10(noise / Math.SQRT2) };
    const end = 0.5 + samples.length / rate;
    return { clipId: id, sentenceId: "s1", text, speechStart: 0.5, speechEnd: end, cutIn: 0.4, cutOut: end + 0.1, clipDurationSec: end + 0.5, audio, sharpness: 1, exposure: 1, ...rest };
  }
  const rank = (...t: TakeInput[]) => rankTakes("t1", LINE, t, S);

  it("picks the best take, not the last one", () => {
    const g = rank(take("good", LINE, speech), take("last", "First, um, mount the the camera on the tripod.", speech));
    expect(g.best.clipId).toBe("good");
    expect(g.review).toBe(false);
    expect(g.alternatives[0]).toMatchObject({ clipId: "last", rank: 2, measures: { fillers: ["um"], stutters: ["the"], coverage: 1 } });
    expect(g.alternatives[0]!.reason).toBe("Ranked 2: 1 filler (um), 1 repeat (the).");
    expect(g.best.reason).toBe("Best of 2: complete and fluent.");
  });

  it("lets what was said on set decide: keep wins, cut loses, and neither needs review", () => {
    const marked = rank(take("good", LINE, speech, { mark: { kind: "cut", cue: "Cut that." } }), take("worse", "First, um, mount the the camera on the tripod.", speech, { mark: { kind: "keep", cue: "Keeper." } }));
    expect(marked.best).toMatchObject({ clipId: "worse", mark: "keep", reason: 'Marked to keep on set ("Keeper."). Best of 2: 1 filler (um), 1 repeat (the).' });
    expect(marked.alternatives[0]).toMatchObject({ clipId: "good", mark: "cut" });
    expect(marked.review).toBe(false);
    const cut = rank(take("good", LINE, speech, { mark: { kind: "cut", cue: "Redo." } }), take("same", LINE, speech));
    expect(cut.best.clipId).toBe("same");
    expect(cut.alternatives[0]!.reason).toMatch(/^Marked to cut on set \("Redo\."\)\. Ranked 2/);
  });

  it("counts hesitations from the audio, which whisper's text does not show", () => {
    const half = Math.floor(speech.length / 2);
    // Cut at the quietest point near the middle, so the pause does not create a click.
    let at = half;
    for (let i = half - 2000; i < half + 2000; i++) if (Math.abs(speech[i]!) < Math.abs(speech[at]!)) at = i;
    const paused = new Float32Array(speech.length + rate * 0.4);
    paused.set(speech.subarray(0, at));
    paused.set(speech.subarray(at), at + rate * 0.4);
    const g = rank(take("smooth", LINE, speech), take("paused", LINE, paused));
    expect(g.best.clipId).toBe("smooth");
    expect(g.alternatives[0]!.measures.pauses).toBe(g.best.measures.pauses + 1);
  });

  it("never ranks an incomplete take above a complete one, however good it sounds", () => {
    const g = rank(take("complete", "Um, uh, first, mount the the camera on the tripod, um.", speech, { noise: 0.01, sharpness: 0, exposure: 0 }), take("cut", "First, mount the camera", speech));
    expect(g.alternatives[0]!.total).toBeGreaterThan(g.best.total);
    expect(g.best.clipId).toBe("complete");
    expect(g.margin).toBeLessThan(0);
    expect(g.review).toBe(false);
  });

  it("treats speech touching the edge of the clip as possibly cut off", () => {
    const cut = take("cut", LINE, speech);
    const g = rank({ ...cut, clipDurationSec: cut.speechEnd }, take("whole", LINE, speech));
    expect(g.best.clipId).toBe("whole");
    expect(g.alternatives[0]!.reason).toContain("cut off");
  });

  it("prefers cleaner audio and marks distortion", () => {
    const noisy = rank(take("clean", LINE, speech), take("noisy", LINE, speech, { noise: 0.02 }));
    expect(noisy.best.clipId).toBe("clean");
    expect(noisy.alternatives[0]!.reason).toContain("weaker audio");
    const loud = speech.map((x) => Math.max(-1, Math.min(1, x * 20)));
    const clipped = rank(take("clean", LINE, speech), take("clipped", LINE, loud));
    expect(clipped.best.clipId).toBe("clean");
    expect(clipped.alternatives[0]!.reason).toContain("distorted audio");
  });

  it("uses picture quality between clips", () => {
    const g = rank(take("sharp", LINE, speech), take("blurry", LINE, speech, { sharpness: 0 }));
    expect(g.best.clipId).toBe("sharp");
    expect(g.alternatives[0]!.reason).toContain("weaker picture (0.50 vs 1.00)");
  });

  it("asks for review when it cannot decide; an exact tie goes to the later take", () => {
    const same = rank(take("a", LINE, speech), take("b", LINE, speech));
    expect(same.best.clipId).toBe("b");
    expect(same).toMatchObject({ margin: 0, review: true, reviewReason: "close" });
    expect(rank(take("a", "First, mount", speech), take("b", "First, mount the", speech))).toMatchObject({ review: true, reviewReason: "no_complete_take" });
  });

  it("leaves out what it cannot measure instead of guessing", () => {
    const t = scoreTake({ ...take("a", LINE, speech), audio: null, sharpness: null, exposure: null }, LINE, S);
    expect(t.scores).toEqual({ completeness: 1, fluency: 1, audio: null, picture: null });
    expect(t.total).toBe(1);
  });
});

describe("findTakes on scanned footage", () => {
  let workDir: string;
  let takes: Takes;
  const clipOf = { good: "clip8_talk_ng", quiet: "clip11_quiet_talk" };

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-takes-"));
    const { manifest, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir });
    // Both clips hold the same recording (clip11 is 30 dB quieter, over noise); real whisper words for it are committed.
    const words = JSON.parse(readFileSync(join(import.meta.dirname, "data", "talk_ng.whisper-tiny.en.json"), "utf8")) as Word[];
    await mkdir(join(workDir, "transcripts"));
    for (const id of Object.values(clipOf)) {
      const clip = manifest.clips.find((c) => c.id === id)!;
      const audio = await readWavMono16(join(workDir, clip.audioWav!));
      clip.transcript = `transcripts/${id}.json`;
      await writeFile(join(workDir, clip.transcript), JSON.stringify(buildTranscript(words, audio, { clipId: id, model: "tiny.en", language: "en", sourceMtimeMs: clip.mtimeMs })));
    }
    await writeFile(manifestPath, JSON.stringify(manifest));
    ({ takes } = await findTakes(manifestPath));
  });
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("writes a valid takes.json that keeps every take", () => {
    expect(TakesSchema.parse(JSON.parse(readFileSync(join(workDir, "takes.json"), "utf8")))).toEqual(takes);
    // Each spoken line is in both clips; the fixture's two retakes join their line.
    expect(takes.groups.map((g) => 1 + g.alternatives.length).sort()).toEqual([2, 2, 4, 4]);
    for (const g of takes.groups) expect([g.best, ...g.alternatives].map((t) => t.rank)).toEqual(g.alternatives.map((_, i) => i + 1).concat(g.alternatives.length + 1));
  });

  it("chooses the well-recorded clip although the quiet, noisy one comes later", () => {
    for (const g of takes.groups) {
      expect(g.best.clipId, g.line).toBe(clipOf.good);
      const quiet = g.alternatives.filter((t) => t.clipId === clipOf.quiet);
      for (const t of quiet) expect(t.scores.audio!).toBeLessThan(g.best.scores.audio!);
    }
  });

  it("ranks the fixture's abandoned start (l2) below complete takes", () => {
    const group = takes.groups.find((g) => g.line.includes("show you"))!;
    expect(group.best.measures.coverage).toBe(1);
    const incomplete = group.alternatives.filter((t) => t.measures.coverage < 1);
    expect(incomplete).toHaveLength(2);
    expect(group.alternatives.slice(-2)).toEqual(incomplete);
  });
});

describe("takes of one line in different files (generated footage)", () => {
  const expected = (JSON.parse(readFileSync(join(GENERATED_DIR, "expected.json"), "utf8")) as { clips: ExpectedClip[] }).clips.filter((c) => c.lines?.every((l) => !l.text));
  const textOf = (id: string) => voice.lines.find((l) => l.id === id)!.text;
  let workDir: string;
  let manifest: Manifest;
  let takes: Takes;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-takes-files-"));
    const scan = await scanFolder(FOOTAGE_DIR, { workDir });
    manifest = scan.manifest;
    await mkdir(join(workDir, "transcripts"));
    for (const exp of expected) {
      const clip = manifest.clips.find((c) => c.relPath === exp.file)!;
      // Exact words from the fixture's ground truth, spread evenly over each line.
      const words = exp.lines!.flatMap((l): Word[] => {
        const tokens = textOf(l.id).split(" ");
        const step = (l.endSec - l.startSec) / tokens.length;
        return tokens.map((text, k) => ({ text, start: l.startSec + k * step, end: l.startSec + (k + 1) * step }));
      });
      const audio = await readWavMono16(join(workDir, clip.audioWav!));
      clip.transcript = `transcripts/${clip.id}.json`;
      await writeFile(join(workDir, clip.transcript), JSON.stringify(buildTranscript(words, audio, { clipId: clip.id, model: "truth", language: "en", sourceMtimeMs: clip.mtimeMs })));
    }
    await writeFile(scan.manifestPath, JSON.stringify(manifest));
    ({ takes } = await findTakes(scan.manifestPath));
  });
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  const file = (t: { clipId: string }) => manifest.clips.find((c) => c.id === t.clipId)!.relPath;
  const group = (line: string) => takes.groups.find((g) => g.line === textOf(line))!;

  it("groups each line across files", () => {
    expect(takes.groups.map((g) => [g.best, ...g.alternatives].map(file).sort())).toEqual([
      ["clip17_takes_best.mp4", "clip19_take_abandoned.mp4"],
      ["clip17_takes_best.mp4", "clip18_take_noisy.mp4"],
    ]);
  });

  it("prefers the complete take although an abandoned one was recorded later, in another file", () => {
    const g = group("l3");
    expect(file(g.best)).toBe("clip17_takes_best.mp4");
    expect(g.alternatives[0]).toMatchObject({ text: textOf("l2"), measures: { abandoned: true } });
    expect(g.review).toBe(false);
  });

  it("prefers the clean take although a noisy one was recorded later, in another file", () => {
    const g = group("l5");
    expect(file(g.best)).toBe("clip17_takes_best.mp4");
    expect(g.alternatives[0]!.reason).toContain("weaker audio");
    expect(g.review).toBe(false);
  });
});
