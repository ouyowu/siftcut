import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../../packages/core/src/util/exec.ts";
import { parseRational, toNumber } from "../../packages/core/src/time/rational.ts";
import { EXPECTED_CLIPS, FOOTAGE_DIR, GENERATED_DIR, VOICE_DIR, VOICE_LINES, type ExpectedClip, type VoiceScript } from "../gen-fixtures.ts";

const expected = JSON.parse(readFileSync(join(GENERATED_DIR, "expected.json"), "utf8")) as { clips: ExpectedClip[]; voice: VoiceScript };
const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;

async function probe(file: string) {
  const r = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", join(FOOTAGE_DIR, file)]);
  return JSON.parse(r.stdout) as {
    streams: Array<{ codec_type: string; r_frame_rate: string; avg_frame_rate: string; sample_rate?: string }>;
    format: { duration: string; tags?: Record<string, string> };
  };
}

async function detect(file: string, filter: string, args: string[]) {
  const r = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", join(FOOTAGE_DIR, file), ...args, "-f", "null", "-"], { check: true });
  return r.stderr.split("\n").filter((l) => l.includes(filter));
}

describe("generated footage", () => {
  it("covers every expected clip", () => {
    expect(expected.clips.map((c) => c.file)).toEqual(EXPECTED_CLIPS.map((c) => c.file));
  });

  for (const clip of EXPECTED_CLIPS) {
    it(`${clip.file}: frame rate, duration, VFR and creation_time match`, async () => {
      const info = await probe(clip.file);
      const v = info.streams.find((s) => s.codec_type === "video")!;
      const a = info.streams.find((s) => s.codec_type === "audio")!;
      expect(v.r_frame_rate).toBe(clip.fps);
      expect(a).toBeDefined();

      const want = expected.clips.find((c) => c.file === clip.file)!.durationSec;
      expect(Number(info.format.duration)).toBeCloseTo(want, clip.vfr ? 0 : 1);

      const r = toNumber(parseRational(v.r_frame_rate)!);
      const avg = toNumber(parseRational(v.avg_frame_rate)!);
      expect(Math.abs(r - avg) / r > 0.01).toBe(clip.vfr);

      const ct = info.format.tags?.creation_time ?? null;
      if (clip.creationTime === null) expect(ct).toBeNull();
      else expect(Date.parse(ct!)).toBe(Date.parse(clip.creationTime));
    });
  }

  it("clip5 contains a >2s silence", async () => {
    const lines = await detect("clip5_silence.mp4", "silence_duration", ["-af", "silencedetect=n=-45dB:d=1.5", "-vn"]);
    const durs = lines.map((l) => Number(/silence_duration: ([\d.]+)/.exec(l)![1]));
    expect(durs.some((d) => d > 2)).toBe(true);
  });

  it("clip6 is black for its full length", async () => {
    const lines = await detect("clip6_black.mp4", "black_duration", ["-vf", "blackdetect=d=0.5:pix_th=0.10", "-an"]);
    const dur = Number(/black_duration:([\d.]+)/.exec(lines.join(" "))?.[1] ?? 0);
    expect(dur).toBeGreaterThan(2.9);
  });

  it("files sort naturally (clip8 before clip10)", () => {
    const names = EXPECTED_CLIPS.map((c) => c.file);
    const natural = [...names].sort(new Intl.Collator("en", { numeric: true }).compare);
    expect(natural).toEqual(names);
    expect([...names].sort()).not.toEqual(names); // plain lexical sort would put clip10 before clip2
  });
});

describe("voice sample (NG retakes)", () => {
  it("matches the line definitions", () => {
    expect(voice.lines.map((l) => l.text)).toEqual(VOICE_LINES.map((l) => l.text));
    expect(voice.sampleRate).toBe(16000);
  });

  it("has monotonic, non-overlapping timings within the file", () => {
    let prevEnd = 0;
    for (const l of voice.lines) {
      expect(l.startSec).toBeGreaterThanOrEqual(prevEnd);
      expect(l.endSec).toBeGreaterThan(l.startSec);
      prevEnd = l.endSec;
    }
    expect(prevEnd).toBeLessThanOrEqual(voice.durationSec);
  });

  it("contains the retake patterns the NG filter must handle", () => {
    const byId = Object.fromEntries(voice.lines.map((l) => [l.id, l]));
    expect(byId.l3!.text.startsWith(byId.l2!.text)).toBe(true); // incomplete take then full retake
    expect(byId.l4!.text).toBe(byId.l5!.text); // verbatim repeat
    expect(voice.lines.filter((l) => l.expect === "drop").map((l) => l.id)).toEqual(["l2", "l4"]);
  });

  it("is actually silent in the pauses and voiced in the lines", async () => {
    const r = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", join(VOICE_DIR, "talk_ng.wav"), "-af", "silencedetect=n=-40dB:d=0.4", "-f", "null", "-"]);
    const starts = [...r.stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
    // Each long (>=0.5s) pause after a line should be detected as silence near that line's end.
    for (const l of voice.lines.filter((x) => x.pauseAfterSec >= 0.5)) {
      expect(starts.some((s) => Math.abs(s - l.endSec) < 0.1)).toBe(true);
    }
  });
});
