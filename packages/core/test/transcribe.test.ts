import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTranscript, transcribeManifest } from "../src/transcribe/index.ts";
import { ensureModel } from "../src/transcribe/models.ts";
import { energyEnvelope, type Pause } from "../src/transcribe/align.ts";
import { restoreRepeats } from "../src/transcribe/repeats.ts";
import { groupSentences, hearParts, parseWhisperWords, type Word } from "../src/transcribe/whisper.ts";
import { encodeWavMono16, readWavMono16 } from "../src/transcribe/wav.ts";
import { createEditBrief, writeEditBrief } from "../src/presets/index.ts";
import { scanFolder } from "../src/scan.ts";
import { checkTools, resolveToolPaths } from "../src/tools.ts";
import { FOOTAGE_DIR, VOICE_DIR, type VoiceScript } from "../../../scripts/gen-fixtures.ts";

const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
const dropIds = voice.lines.filter((l) => l.expect === "drop").map((l) => l.id);

/** Fake whisper output: words spread evenly over each line, shifted by realistic errors. */
function simulatedWords(): Word[] {
  const shifts = [-0.22, 0.18, -0.15, 0.25, -0.2, 0.12];
  return voice.lines.flatMap((l, li) => {
    const toks = l.text.split(" ");
    const span = l.endSec - l.startSec;
    return toks.map((text, k) => ({
      text,
      start: l.startSec + (span * k) / toks.length + (k === 0 ? shifts[li]! : 0),
      end: l.startSec + (span * (k + 1)) / toks.length + (k === toks.length - 1 ? -shifts[li]! : 0),
    }));
  });
}

describe("whisper output parsing", () => {
  it("merges sub-word tokens and drops blank markers", () => {
    const words = parseWhisperWords({
      transcription: [
        { offsets: { from: 0, to: 300 }, text: " Hi" },
        { offsets: { from: 300, to: 320 }, text: "," },
        { offsets: { from: 400, to: 900 }, text: " every" },
        { offsets: { from: 900, to: 1200 }, text: "one." },
        { offsets: { from: 1200, to: 3000 }, text: " [BLANK_AUDIO]" },
      ],
    });
    expect(words).toEqual([
      // (`spaced`, since SC-33: whisper wrote a space before the word.)
      { text: "Hi,", start: 0, end: 0.32, spaced: true },
      { text: "everyone.", start: 0.4, end: 1.2, spaced: true },
    ]);
  });

  it("drops what whisper writes for sounds, so tags are never lines or retakes", () => {
    // As whisper wrote them on an event's footage in the real-footage retest of 2026-12-02.
    const words = (line: string) => line.split(" ").map((text, i) => ({ offsets: { from: i * 500, to: i * 500 + 400 }, text: ` ${text}` }));
    const text = (line: string) => parseWhisperWords({ transcription: words(line) }).map((w) => w.text).join(" ");
    expect(text("(speaking in foreign language) (upbeat music) (crowd chattering)")).toBe("");
    expect(text("[NON-ENGLISH SPEECH] [NON-ENGLISH SPEECH] [NON-ENGLISH")).toBe(""); // the last one cut off
    expect(text("♪♪ ♪ Thank you so much. ♪")).toBe("Thank you so much.");
    expect(text("I love this place (laughs). Let's go in.")).toBe("I love this place. Let's go in.");
    // A bracket whisper never closes takes only its own word.
    expect(text("Then [we set up the tripod and lock each leg")).toBe("Then set up the tripod and lock each leg");
  });

  it("groups sentences on punctuation and long gaps", () => {
    const g = groupSentences([
      { text: "One", start: 0, end: 0.3 },
      { text: "two.", start: 0.3, end: 0.6 },
      { text: "Three", start: 0.7, end: 1 },
      { text: "four", start: 2.5, end: 2.8 }, // 1.5s gap, no punctuation (typical of a restart)
    ]);
    expect(g.map((s) => s.text)).toEqual(["One two.", "Three", "four"]);
  });
});

describe("buildTranscript (simulated whisper)", () => {
  it("recovers sentence boundaries, cut points and NG takes", async () => {
    const audio = await readWavMono16(join(VOICE_DIR, "talk_ng.wav"));
    const t = buildTranscript(simulatedWords(), audio, { clipId: "talk", model: "sim", language: "en", sourceMtimeMs: 0 });
    expect(t.sentences.map((s) => s.text)).toEqual(voice.lines.map((l) => l.text));
    t.sentences.forEach((s, i) => {
      expect(Math.abs(s.speechStart - voice.lines[i]!.startSec)).toBeLessThan(0.06);
      expect(Math.abs(s.speechEnd - voice.lines[i]!.endSec)).toBeLessThan(0.06);
    });
    expect(t.sentences.filter((s) => s.ng).map((s) => voice.lines[t.sentences.indexOf(s)]!.id)).toEqual(dropIds);
  });

  it("starts and ends with the speech when whisper puts whole words into the silence around it", async () => {
    // One line of the voice sample with 1.2 s of silence on both sides.
    const wav = await readWavMono16(join(VOICE_DIR, "talk_ng.wav"));
    const line = voice.lines.find((l) => l.id === "l5")!;
    const rate = wav.sampleRate;
    const speech = wav.samples.slice(Math.round(line.startSec * rate), Math.round(line.endSec * rate));
    const pad = Math.round(1.2 * rate);
    const samples = new Float32Array(speech.length + 2 * pad);
    samples.set(speech, pad);
    const end = 1.2 + line.endSec - line.startSec;
    const tokens = line.text.split(" ");
    const words = tokens.map((text, k): Word => ({ text, start: 1.2 + k * 0.3, end: 1.5 + k * 0.3 }));
    words[0] = { text: tokens[0]!, start: 0, end: 0.5 };
    words[words.length - 1] = { text: tokens.at(-1)!, start: end + 0.6, end: end + 1.1 };
    const t = buildTranscript(words, { samples, sampleRate: rate }, { clipId: "c", model: "sim", language: "en", sourceMtimeMs: 0, maxGapSec: 5 });
    expect(t.sentences).toHaveLength(1);
    expect(Math.abs(t.sentences[0]!.speechStart - 1.2)).toBeLessThan(0.06);
    expect(Math.abs(t.sentences[0]!.speechEnd - end)).toBeLessThan(0.06);
  });

  // Captured from whisper.cpp 1.9.6 + tiny.en on this clip: lines end in commas, words are
  // stretched over pauses (up to ~1.7s off) and the first word starts at 0 despite 0.5s of silence.
  it("handles real whisper output (comma-joined lines, drifting word times)", async () => {
    const audio = await readWavMono16(join(VOICE_DIR, "talk_ng.wav"));
    const words = JSON.parse(readFileSync(join(import.meta.dirname, "data", "talk_ng.whisper-tiny.en.json"), "utf8")) as Word[];
    const t = buildTranscript(words, audio, { clipId: "talk", model: "tiny.en", language: "en", sourceMtimeMs: 0 });
    expect(t.sentences).toHaveLength(voice.lines.length);
    t.sentences.forEach((s, i) => {
      expect(Math.abs(s.speechStart - voice.lines[i]!.startSec)).toBeLessThan(0.06);
      expect(Math.abs(s.speechEnd - voice.lines[i]!.endSec)).toBeLessThan(0.06);
    });
    expect(t.sentences.filter((s) => s.ng).map((s) => voice.lines[t.sentences.indexOf(s)]!.id)).toEqual(dropIds);
  });
});

// ---------------------------------------------------------------------------
// Lines and pauses. Tones stand in for speech: [text, start, end] per stretch, silence in between.
// ---------------------------------------------------------------------------
type Stretch = [text: string, start: number, end: number];
const RATE = 16000;

function sound(stretches: Stretch[]) {
  const samples = new Float32Array(Math.round((stretches.at(-1)![2] + 0.6) * RATE));
  for (const [, from, to] of stretches) for (let i = Math.round(from * RATE); i < to * RATE; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return { samples, sampleRate: RATE };
}
const wordsOf = (stretches: Stretch[]) =>
  stretches.flatMap(([text, from, to]) => {
    const tokens = text.split(" ");
    const step = (to - from) / tokens.length;
    return tokens.map((t, k): Word => ({ text: t, start: from + k * step, end: from + (k + 1) * step }));
  });
const build = (words: Word[], audio: ReturnType<typeof sound>) => buildTranscript(words, audio, { clipId: "c", model: "sim", language: "en", sourceMtimeMs: 0 });
/** One stretch per text, each 1.5 s long with `pauseSec` after it. */
const inRow = (pauseSec: number, ...texts: string[]) => texts.map((t, i): Stretch => [t, 0.5 + i * (1.5 + pauseSec), 2 + i * (1.5 + pauseSec)]);

describe("pauses in the middle of a sentence", () => {
  const split = (...texts: string[]) => {
    const s = inRow(1, ...texts);
    return build(wordsOf(s), sound(s)).sentences;
  };

  it("do not split it, but are listed", () => {
    const [s, ...rest] = split("The battery lasts", "for two", "whole days.");
    expect(rest).toEqual([]);
    expect(s!.text).toBe("The battery lasts for two whole days.");
    expect(s!.pauses).toHaveLength(2);
    expect(s!.pauses[0]!.start).toBeCloseTo(2, 1);
    expect(s!.pauses[0]!.end).toBeCloseTo(3, 1);
  });

  it.each<[string, string[]]>([
    ["the first part is finished", ["The battery is full.", "and it lasts."]],
    ["small models end a line with a comma", ["Open the main menu,", "press the red button."]],
    ["the first part trails off", ["Open the main...", "press the red button."]],
    ["the next part starts with a capital letter", ["Now press the", "Open the menu."]],
    ["the next part starts the line over", ["Now press the", "now press the red button."]],
    ["the next part goes back a few words", ["Put the battery in the", "battery in the camera."]],
    ["it is a restart phrase", ["Now press the", "sorry", "press the red button."]],
    ["it is only a filler word", ["Now press the", "um", "red button."]],
  ])("split it when %s", (_, texts) => expect(split(...texts).map((s) => s.text)).toEqual(texts));

  it("leave a retake in pieces recognisable as one", () => {
    const s = split("Doing it by", "hand takes hours.", "Doing it by", "hand takes hours.");
    expect(s.map((x) => [x.text, x.ng, x.retakeOf])).toEqual([["Doing it by hand takes hours.", true, "s2"], ["Doing it by hand takes hours.", false, null]]);
  });
});

describe("neighbouring sentences with a short silence between them", () => {
  // Speech at 0.5–2 and 2.4–4: the silence is too short to count as a pause, so only whisper's times place the cut.
  const real: Stretch[] = [["The price is low.", 0.5, 2], ["Today it is free.", 2.4, 4]];
  it.each([
    ["late, so the first one ran into the second", 2.25],
    ["early, so the second one reached back into the first", 2.1],
    ["right", 2.2],
  ])("meet at it when whisper's boundary is %s", (_, boundary) => {
    const [a, b] = build(wordsOf([["The price is low.", 0.5, boundary], ["Today it is free.", boundary, 4]]), sound(real)).sentences;
    expect([a!.speechEnd, b!.speechStart].map((x) => Math.round(x * 20) / 20)).toEqual([2, 2.4]);
    expect(a!.cutOut).toBeLessThanOrEqual(b!.cutIn);
    expect(b!.cutIn).toBeLessThan(2.4);
  });
});

describe("several attempts in one sentence", () => {
  const attempts = (pauseSec: number, ...texts: string[]) => {
    const s = inRow(pauseSec, ...texts);
    return build(wordsOf(s), sound(s)).sentences;
  };
  it("are split at the short pauses between them", () => {
    const s = attempts(0.3, "Then I charge the battery,", "then I charge the batteries,", "then I charge the battery.");
    expect(s.map((x) => x.text)).toEqual(["Then I charge the battery,", "then I charge the batteries,", "then I charge the battery."]);
    expect(s[1]!.speechStart).toBeCloseTo(2.3, 1);
  });
  it("stay together when there is no pause to cut at, or fewer than three words repeat", () => {
    expect(attempts(0.1, "Then I charge the battery,", "then I charge the battery.")).toHaveLength(1);
    expect(attempts(0.3, "You can film it,", "you can also photograph it.")).toHaveLength(1);
  });
});

describe("attempts that whisper merged", () => {
  /** What each part says when it is heard on its own. */
  const restore = async (real: Stretch[], words: Word[], change: (text: string) => string = (t) => t) => {
    const audio = sound(real);
    const heard: Pause[][] = [];
    const out = await restoreRepeats(words, energyEnvelope(audio.samples, RATE), async (parts) => {
      heard.push(parts);
      return parts.map((p) => change(real.filter(([, a, b]) => a >= p.start - 0.05 && b <= p.end + 0.05).map(([t]) => t).join(" ")));
    });
    return { heard, changed: out !== words, sentences: build(out, audio).sentences };
  };
  const real = inRow(1, "The main reason", "The main reason is the price.", "It costs very little.");

  it("are restored when the words before a pause are heard again after it", async () => {
    const words = wordsOf([["The main reason", 0.5, 2], ["is the price.", 3, 4.5], ["It costs very little.", 5.5, 7]]);
    const { heard, sentences: s } = await restore(real, words);
    expect(s.map((x) => [x.text, x.ng])).toEqual([["The main reason", true], ["The main reason is the price.", false], ["It costs very little.", false]]);
    expect([s[0]!.speechEnd, s[1]!.speechStart, s[1]!.speechEnd].map((x) => Math.round(x * 10) / 10)).toEqual([2, 3, 4.5]);
    // Only the part after the unfinished words is checked.
    expect(heard.map((parts) => parts.length)).toEqual([1]);
  });

  it("are restored when whisper left the first one out and stretched a word over the pause", async () => {
    const words = wordsOf([["The main reason is the price.", 3, 4.5], ["It costs very little.", 5.5, 7]]);
    words[0] = { text: "The", start: 0.5, end: 1 };
    words[1] = { text: "main", start: 1, end: 3.9 };
    words[2] = { text: "reason", start: 3.9, end: 4 };
    const { sentences: s } = await restore(real, words);
    expect(s.map((x) => [x.text, x.ng])).toEqual([["The main reason", true], ["The main reason is the price.", false], ["It costs very little.", false]]);
    expect(s[1]!.speechStart).toBeCloseTo(3, 1);
  });

  it("are not invented: an ordinary pause, a short part heard wrong, or a drifting word change nothing", async () => {
    const once = inRow(1, "The main reason", "is the price.");
    expect((await restore(once, wordsOf(once))).changed).toBe(false);
    expect((await restore(once, wordsOf(once), () => "Hmm.")).changed).toBe(false);
    expect((await restore(once, wordsOf(once), () => "reason is the price.")).changed).toBe(false);
    expect((await restore(once, wordsOf(once), () => "")).changed).toBe(false);
  });

  it("are not looked for after a finished sentence", async () => {
    const s = inRow(1, "The price is low.", "The battery is good.");
    expect((await restore(s, wordsOf(s))).heard).toEqual([]);
  });
});

describe("WAV files", () => {
  it("are read back as written", async () => {
    const dir = await mkdtemp(join(tmpdir(), "siftcut-wav-"));
    await writeFile(join(dir, "a.wav"), encodeWavMono16(Float32Array.from([0, 0.5, -1, 2]), RATE));
    const { samples, sampleRate } = await readWavMono16(join(dir, "a.wav"));
    expect([sampleRate, ...samples]).toEqual([RATE, 0, 0.5, -1, 32767 / 32768]);
    await rm(dir, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// Real whisper.cpp: runs only when whisper-cli and a model are available.
// ---------------------------------------------------------------------------
const MODEL = process.env.SIFTCUT_TEST_MODEL ?? "tiny.en";
const whisperOk = (await checkTools()).find((s) => s.name === "whisper")!.ok;
const modelPath = whisperOk ? await ensureModel(MODEL, { download: process.env.SIFTCUT_TEST_DOWNLOAD === "1" }).catch(() => null) : null;

describe.skipIf(!modelPath)(`transcribeManifest with whisper.cpp (${MODEL})`, () => {
  let workDir: string;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-tr-"));
    await scanFolder(FOOTAGE_DIR, { workDir });
  }, 120_000);
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("transcribes the talking-head clip and flags the retakes", async () => {
    const r = await transcribeManifest(join(workDir, "manifest.json"), { model: modelPath! });
    const clip = r.manifest.clips.find((c) => c.relPath === "clip8_talk_ng.mp4")!;
    expect(clip.transcript).toBeTruthy();
    expect(existsSync(join(workDir, clip.transcript!))).toBe(true);
    const t = r.transcripts.get(clip.id)!;

    // Every kept ground-truth line is covered by exactly one non-NG sentence, and every
    // dropped line by an NG sentence, matched by time overlap (wording may vary with TTS).
    for (const line of voice.lines) {
      const mid = (line.startSec + line.endSec) / 2;
      const s = t.sentences.find((x) => x.speechStart - 0.15 <= mid && mid <= x.speechEnd + 0.15);
      expect(s, `no sentence covers ${line.id} "${line.text}"`).toBeDefined();
      expect(s!.ng, `${line.id} "${line.text}" -> "${s!.text}"`).toBe(line.expect === "drop");
      expect(Math.abs(s!.speechStart - line.startSec)).toBeLessThan(0.15);
      expect(Math.abs(s!.speechEnd - line.endSec)).toBeLessThan(0.15);
    }
    // Rejected and silent clips are not transcribed.
    expect(r.skipped.map((s) => s.clip)).toEqual(expect.arrayContaining(["clip6_black.mp4", "clip7_misfire.mp4"]));
  }, 300_000);

  it("hears each part of a clip on its own", async () => {
    const audio = await readWavMono16(join(VOICE_DIR, "talk_ng.wav"));
    const parts = ["l3", "l5"].map((id) => voice.lines.find((l) => l.id === id)!).map((l) => ({ start: l.startSec, end: l.endSec }));
    const [l3, l5] = await hearParts(audio, parts, resolveToolPaths(), { modelPath: modelPath!, language: "en" });
    expect(l3).toMatch(/^Today.*camera/i);
    expect(l5).toMatch(/^First.*tripod/i);
  }, 60_000);

  it("makes a transcript again when it was made by an older revision", async () => {
    const path = join(workDir, "transcripts", "clip8_talk_ng.json");
    const { revision: _, ...old } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    await writeFile(path, JSON.stringify(old));
    expect((await transcribeManifest(join(workDir, "manifest.json"), { model: modelPath! })).transcribed).toBe(1);
  }, 120_000);

  it("reuses fresh transcripts", async () => {
    const r = await transcribeManifest(join(workDir, "manifest.json"), { model: modelPath! });
    expect(r.transcribed).toBe(0);
    expect(r.reused).toBeGreaterThan(0);
  }, 120_000);

  it("does not give the brief's answers to whisper: as its prompt they made it drop restarts", async () => {
    await writeEditBrief(join(workDir, "manifest.json"), createEditBrief("review", { product: "Manfrotto tripod", verdict: "recommend" }));
    const r = await transcribeManifest(join(workDir, "manifest.json"), { model: modelPath! });
    expect(r.vocabulary).toBeNull();
    expect(r.transcribed).toBe(0);
  }, 120_000);
});
