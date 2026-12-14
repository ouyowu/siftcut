import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { alignSpans, energyEnvelope, findPauses, type EnergyEnvelope } from "../src/transcribe/align.ts";
import { detectRetakes, isFalseStart, normalizeText, tokenSimilarity } from "../src/transcribe/retakes.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import { VOICE_DIR, type VoiceScript } from "../../../scripts/gen-fixtures.ts";

const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
let env: EnergyEnvelope;
let samples: Float32Array;

// Simulate whisper's timing error: alternate early/late by up to 250 ms.
const jitters = [
  [-0.25, 0.2],
  [0.18, -0.22],
  [-0.1, 0.25],
  [0.25, 0.15],
  [-0.2, -0.2],
  [0.12, 0.22],
] as const;

beforeAll(async () => {
  const wav = await readWavMono16(join(VOICE_DIR, "talk_ng.wav"));
  expect(wav.sampleRate).toBe(16000);
  samples = wav.samples;
  env = energyEnvelope(wav.samples, wav.sampleRate);
});

describe("cut-point alignment against ground truth", () => {
  it("snaps jittered sentence times back to real speech boundaries (±60 ms)", () => {
    const rough = voice.lines.map((l, i) => ({ start: l.startSec + jitters[i]![0], end: l.endSec + jitters[i]![1] }));
    const aligned = alignSpans(env, rough, { durationSec: voice.durationSec });
    aligned.forEach((a, i) => {
      expect(Math.abs(a.speechStart - voice.lines[i]!.startSec)).toBeLessThan(0.06);
      expect(Math.abs(a.speechEnd - voice.lines[i]!.endSec)).toBeLessThan(0.06);
    });
  });

  it("pads cuts but never crosses into the neighbouring sentence", () => {
    const aligned = alignSpans(env, voice.lines.map((l) => ({ start: l.startSec, end: l.endSec })), { durationSec: voice.durationSec, padSec: 0.12 });
    aligned.forEach((a, i) => {
      expect(a.cutIn).toBeLessThanOrEqual(a.speechStart);
      expect(a.cutOut).toBeGreaterThanOrEqual(a.speechEnd);
      expect(a.speechStart - a.cutIn).toBeLessThanOrEqual(0.12 + 1e-9);
      const next = aligned[i + 1];
      if (next) expect(a.cutOut).toBeLessThanOrEqual(next.cutIn + 1e-9);
    });
  });
});

describe("speech threshold", () => {
  const sliceDb = (gain: number, noise: number) => {
    // The voice sample, scaled, over a constant tone standing in for background noise.
    const x = samples.map((v, i) => v * gain + noise * Math.sin(i * 1.7));
    return energyEnvelope(x, 16000);
  };
  const jittered = voice.lines.map((l, i) => ({ start: l.startSec + jitters[i]![0], end: l.endSec + jitters[i]![1] }));

  it("is unchanged for normal recordings", () => {
    expect(env.thresholdDb).toBe(-45);
    expect(sliceDb(1, 0.0003).thresholdDb).toBe(-45);
  });

  it.each([
    ["30 dB too quiet", 0.0316, 0.0001],
    ["noise 20 dB below the speech", 1, 0.02],
  ])("still finds sentence boundaries when %s", (_, gain, noise) => {
    const e = sliceDb(gain, noise);
    expect(Array.from(e.voiced).filter(Boolean).length / e.voiced.length).toBeGreaterThan(0.4);
    expect(findPauses(e)).toHaveLength(voice.lines.length - 1);
    // Noise hides the soft ends of some words, so single boundaries can be ~0.3 s off; on average they are close.
    const errors = alignSpans(e, jittered, { durationSec: voice.durationSec }).flatMap((a, i) => [
      Math.abs(a.speechStart - voice.lines[i]!.startSec),
      Math.abs(a.speechEnd - voice.lines[i]!.endSec),
    ]);
    expect(errors.reduce((x, y) => x + y, 0) / errors.length).toBeLessThan(0.08);
  });
});

describe("retake detection", () => {
  it("normalizes and compares text", () => {
    expect(normalizeText("Hi, everyone! Don't")).toEqual(["hi", "everyone", "dont"]);
    expect(tokenSimilarity(["a", "b", "c"], ["a", "b", "c"])).toBe(1);
    expect(tokenSimilarity(["a", "b", "c", "d"], ["a", "x", "c", "d"])).toBe(0.75);
    expect(isFalseStart(normalizeText("today I will show you"), normalizeText("Today I will show you how to set up the camera."))).toBe(true);
  });

  it("marks the fixture's NG lines exactly", () => {
    const verdicts = detectRetakes(voice.lines.map((l) => ({ id: l.id, text: l.text })));
    const ng = verdicts.filter((v) => v.ng).map((v) => v.id);
    expect(ng).toEqual(voice.lines.filter((l) => l.expect === "drop").map((l) => l.id));
    expect(verdicts.find((v) => v.id === "l2")).toMatchObject({ reason: "false_start", retakeOf: "l3" });
    expect(verdicts.find((v) => v.id === "l4")).toMatchObject({ reason: "repeated_line", retakeOf: "l5" });
  });

  it("tolerates small transcription differences between takes", () => {
    const v = detectRetakes([
      { id: "a", text: "First mount the camera on a tripod" },
      { id: "b", text: "First, mount the camera on the tripod." },
    ]);
    expect(v[0]!.ng).toBe(true);
  });

  it("resolves chains of retakes to the surviving take", () => {
    const v = detectRetakes([
      { id: "t1", text: "So the main reason is" },
      { id: "t2", text: "So the main reason is battery life" },
      { id: "t3", text: "So the main reason is battery life." },
      { id: "x", text: "Let's move on." },
    ]);
    expect(v.map((x) => x.ng)).toEqual([true, true, false, false]);
    expect(v[0]!.retakeOf).toBe("t3");
  });

  it("does not flag distinct lines that merely share words", () => {
    const v = detectRetakes([
      { id: "a", text: "Mount the camera on the tripod." },
      { id: "b", text: "Then check that the lens is clean." },
      { id: "c", text: "Now press record." },
    ]);
    expect(v.some((x) => x.ng)).toBe(false);
  });
});
