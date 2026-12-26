import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PEAK_DBTP, PEAK_OVER_MUSIC_DBTP, SPEECH_LUFS, measureLoudness, speechGain } from "../src/export/loudness.ts";
import { localRecordingTime, resolveCreationTime } from "../src/media/creation-time.ts";
import { checkTools } from "../src/tools.ts";
import { discoverMedia, makeClipIds, naturalCompare } from "../src/media/discover.ts";
import { detectVfrFromPts, nearestStandardRate } from "../src/media/probe.ts";
import { analyzeMedia, parseBlack } from "../src/media/analyze.ts";
import { MOTION_FPS, MOTION_SIZE, SHAKY, shakeOf, shakePerSecond } from "../src/media/shake.ts";
import { analyzeLevels, findSilences } from "../src/media/levels.ts";
import { NEARLY_BLACK_LUMA, darkStretches, detectScenes, parseFrameMetadata, pickSceneFrames, spread, summarizeVision, type FrameStat } from "../src/media/vision.ts";
import { toString } from "../src/time/rational.ts";
import { DEFAULT_SCAN_SETTINGS } from "../src/scan.ts";

describe("siftcut doctor", () => {
  it("reports a tool that exits with an error as missing, even when it printed something", async () => {
    // `false` exits 1; the script stands in for ffmpeg failing to load a library: a message, then exit 134.
    // (Not `/bin/sh -version`: bash on Linux refuses the option, macOS's sh prints its version and exits 0.)
    const dir = await mkdtemp(join(tmpdir(), "siftcut-doctor-"));
    const broken = join(dir, "broken-ffprobe");
    await writeFile(broken, "#!/bin/sh\necho 'dyld: Library not loaded: libavdevice'\nexit 134\n", { mode: 0o755 });
    try {
      const s = await checkTools({ ffmpeg: "false", ffprobe: broken, whisper: "no-such-whisper-cli" });
      expect(s.map((t) => t.ok)).toEqual([false, false, false]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("creation time", () => {
  const now = Date.parse("2026-11-28T00:00:00Z");
  it("accepts a normal timestamp", () => {
    expect(resolveCreationTime({ creation_time: "2026-05-01T10:00:00.000000Z" }, [], { now })).toMatchObject({ valid: true, source: "creation_time" });
  });
  it("prefers Apple's local-time tag", () => {
    const r = resolveCreationTime({ creation_time: "2026-05-01T10:00:00Z", "com.apple.quicktime.creationdate": "2026-05-01T18:00:00+0800" }, [], { now });
    expect(r.source).toBe("com.apple.quicktime.creationdate");
    expect(r.value).toBe("2026-05-01T10:00:00.000Z");
  });
  it("flags missing, camera-default, future and post-mtime values", () => {
    expect(resolveCreationTime({}, [], { now }).issue).toBe("missing");
    expect(resolveCreationTime({ creation_time: "1980-01-01T00:00:00Z" }, [], { now }).issue).toBe("implausible");
    expect(resolveCreationTime({ creation_time: "2030-01-01T00:00:00Z" }, [], { now }).issue).toBe("implausible");
    expect(resolveCreationTime({ creation_time: "2026-05-03T00:00:00Z" }, [], { now, mtimeMs: Date.parse("2026-05-01T00:00:00Z") }).issue).toBe("implausible");
    expect(resolveCreationTime({ creation_time: "not a date" }, [], { now }).issue).toBe("unparseable");
  });
  it("reads the local recording time from a DJI or phone file name, else creation_time (UTC)", () => {
    const utc = { value: "2025-02-27T15:01:02.000Z", valid: true, source: "creation_time" };
    expect(localRecordingTime("/x/DJI_20250228000102_0004_D.MP4", utc)).toBe("2025-02-28 00:01");
    expect(localRecordingTime("/x/IMG_20250301_120000.mp4", utc)).toBe("2025-03-01 12:00");
    expect(localRecordingTime("/x/PXL_20250301.mp4", utc)).toBe("2025-03-01");
    expect(localRecordingTime("/x/clip1.mp4", utc)).toBe("2025-02-27 15:01");
    expect(localRecordingTime("/x/clip1.mp4", { value: null, valid: false, source: null })).toBeNull();
  });
  it("falls back to stream tags", () => {
    expect(resolveCreationTime({}, [{ creation_time: "2026-05-01T10:00:00Z" }], { now }).valid).toBe(true);
  });
});

describe("discovery helpers", () => {
  it("sorts naturally", () => {
    expect(["clip10.mp4", "clip2.mp4", "Clip1.mp4"].sort(naturalCompare)).toEqual(["Clip1.mp4", "clip2.mp4", "clip10.mp4"]);
  });
  it("makes unique, safe ids", () => {
    const ids = makeClipIds(["a.mov", "a.mp4", "a-2.mov", "A.MXF"]);
    expect(new Set(ids.map((id) => id.toLowerCase())).size).toBe(4);
    expect(makeClipIds(["a b.mp4", "a b.mov", "day 1/IMG_0001.MOV"])).toEqual(["a-b", "a-b-2", "day-1__IMG_0001"]);
  });
  it("follows links to footage, skips broken ones and enters a linked folder once", async () => {
    const root = await mkdtemp(join(tmpdir(), "siftcut-links-"));
    try {
      await mkdir(join(root, "footage"));
      await writeFile(join(root, "footage", "A.MP4"), "x");
      await writeFile(join(root, "footage", "B.MP4"), "yy");
      const set = join(root, "set");
      await mkdir(set);
      await symlink(join(root, "footage", "A.MP4"), join(set, "东京 day 1.MP4"));
      await symlink(join(root, "missing.MP4"), join(set, "broken.MP4"));
      await symlink(join(root, "footage"), join(set, "linked"));
      await symlink(set, join(set, "loop"));
      expect((await discoverMedia(set)).map((f) => [f.relPath, f.sizeBytes])).toEqual([["东京 day 1.MP4", 1]]);
      expect((await discoverMedia(set, { recursive: true })).map((f) => f.relPath)).toEqual([
        "linked/A.MP4", "linked/B.MP4", "东京 day 1.MP4",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("frame rate helpers", () => {
  it("snaps measured rates to standard ones", () => {
    expect(toString(nearestStandardRate(29.83))).toBe("30000/1001");
    expect(toString(nearestStandardRate(59.7))).toBe("60000/1001");
    expect(toString(nearestStandardRate(24.4))).toBe("24");
  });
  it("detects irregular frame timing", () => {
    const cfr = Array.from({ length: 300 }, (_, i) => (i * 1001) / 30000);
    expect(detectVfrFromPts(cfr).vfr).toBe(false);
    const shuffled = [...cfr].reverse(); // B-frame reorder must not matter
    expect(detectVfrFromPts(shuffled).vfr).toBe(false);
    const vfr = cfr.filter((_, i) => i < 100 || i % 2 === 0);
    expect(detectVfrFromPts(vfr).vfr).toBe(true);
  });
});

describe("ffmpeg log parsing", () => {
  it("parses black segments", () => {
    expect(parseBlack("[blackdetect] black_start:0 black_end:2.5 black_duration:2.5")).toEqual([{ start: 0, end: 2.5 }]);
  });
});

describe("audio levels and adaptive silence", () => {
  it("finds runs below the threshold and closes one running to EOF", () => {
    const db = Float32Array.from([-80, -80, -20, -20, -80, -80, -80]);
    expect(findSilences(db, 0.5, -40, 1, 3.6)).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3.6 }]);
    expect(findSilences(db, 0.5, -40, 1.5, 3.6)).toEqual([{ start: 2, end: 3.6 }]);
  });

  /** 1 s of noise at `noise` amplitude, then 1 s of a louder 200 Hz tone, repeated. */
  function signal(noise: number, tone: number, sec = 6, rate = 16000) {
    const x = new Float32Array(sec * rate);
    for (let i = 0; i < x.length; i++) {
      const loud = Math.floor(i / rate) % 2 === 1;
      x[i] = loud ? tone * Math.sin((2 * Math.PI * 200 * i) / rate) : noise * Math.sin(i * 1.7);
    }
    return x;
  }
  const auto = { silenceThresholdDb: "auto" as const, silenceMarginDb: 12, silenceThresholdMinDb: -70, silenceThresholdMaxDb: -30, minSilenceSec: 0.5 };

  it("puts the threshold a margin above the clip's own noise floor", () => {
    // Quiet recording: noise ≈ -63 dBFS, "speech" ≈ -43 dBFS; a fixed -40 dB threshold would call it all silence.
    const quiet = analyzeLevels(signal(0.001, 0.01), 16000, 6, auto);
    expect(quiet.noiseFloorDb).toBeCloseTo(-63, 0);
    expect(quiet.silenceThresholdDb).toBeCloseTo(quiet.noiseFloorDb + 12, 1);
    expect(quiet.silences.map((s) => [s.start, s.end])).toEqual([[0, 1], [2, 3], [4, 5]]);
    const fixed = analyzeLevels(signal(0.001, 0.01), 16000, 6, { ...auto, silenceThresholdDb: -40 });
    expect(fixed.silences).toEqual([{ start: 0, end: 6 }]);
  });

  it("clamps the automatic threshold", () => {
    expect(analyzeLevels(signal(0, 0.5), 16000, 6, auto).silenceThresholdDb).toBe(-70); // digital silence
    expect(analyzeLevels(signal(0.3, 0.5), 16000, 6, auto).silenceThresholdDb).toBe(-30); // loud background
  });

  it("scores audio by the distance between loud parts and the floor", () => {
    expect(analyzeLevels(signal(0.0001, 0.5), 16000, 6, auto).quality).toBe(1);
    expect(analyzeLevels(signal(0.3, 0.5), 16000, 6, auto).quality).toBeLessThan(0.2);
  });
});

describe("picture analysis", () => {
  it("finds nearly black stretches of a second or more, ending at the next brighter frame", () => {
    // 2 frames a second, as scan samples them: the lights go off from 6.5 s to 10 s (luma as measured on a real clip).
    const luma = [53, 47, 34, 41, 64, 65, 61, 54, 58, 61, 62, 60, 51, 33, 30, 31, 32, 32, 30, 26, 132, 101];
    const frames: FrameStat[] = luma.map((l, i) => ({ index: i, time: i / 2, blur: 1, luma: l, sceneScore: 0 }));
    expect(darkStretches(frames, 11)).toEqual([{ start: 6.5, end: 10 }]); // the single dark frame at 1 s is too short
    expect(darkStretches(frames.map((f) => ({ ...f, luma: NEARLY_BLACK_LUMA - 1 })), 11)).toEqual([{ start: 0, end: 11 }]);
    expect(darkStretches(frames.map((f) => ({ ...f, luma: null })), 11)).toEqual([]);
  });

  const frame = (index: number, blur: number | null, luma = 120, sceneScore = 0): FrameStat => ({ index, time: index / 2, blur, luma, sceneScore });

  it("parses metadata=print output", () => {
    const log = [
      "[Parsed_metadata_7 @ 0x1] frame:0    pts:0       pts_time:0",
      "[Parsed_metadata_7 @ 0x1] lavfi.blur=4.888344",
      "[Parsed_metadata_7 @ 0x1] lavfi.signalstats.YAVG=125.346",
      "[Parsed_metadata_7 @ 0x1] lavfi.signalstats.YMIN=15",
      "[Parsed_metadata_7 @ 0x1] lavfi.scd.score=0.000",
      "[Parsed_metadata_7 @ 0x1] frame:1    pts:1       pts_time:0.5",
      "[Parsed_metadata_7 @ 0x1] lavfi.blur=nan",
      "[Parsed_metadata_7 @ 0x1] lavfi.signalstats.YAVG=84",
      "[Parsed_metadata_7 @ 0x1] lavfi.scd.score=24.657",
      "[Parsed_blurdetect_3 @ 0x2] blur mean: 4.85",
    ].join("\n");
    expect(parseFrameMetadata(log)).toEqual([
      { index: 0, time: 0, blur: 4.888344, luma: 125.346, sceneScore: 0 },
      { index: 1, time: 0.5, blur: null, luma: 84, sceneScore: 24.657 },
    ]);
  });

  it("summarises blur and exposure against the thresholds, ignoring flat frames for blur", () => {
    const s = summarizeVision([frame(0, 4, 120), frame(1, 15, 220), frame(2, null, 30), frame(3, 16, 120)], {
      blurThreshold: 10, overexposedLuma: 200, underexposedLuma: 40, badFrameCoverage: 0.5,
    });
    expect(s).toMatchObject({ sampledFrames: 4, blurMedian: 15, blurryRatio: 0.667, overexposedRatio: 0.25, underexposedRatio: 0.25 });
  });

  it("splits scenes at high scdet scores but not closer than minSceneSec", () => {
    const fs = Array.from({ length: 20 }, (_, i) => frame(i, 5, 120, i === 6 || i === 7 || i === 14 ? 30 : 1));
    expect(detectScenes(fs, 10, 10, 1)).toEqual([{ start: 0, end: 3 }, { start: 3, end: 7 }, { start: 7, end: 10 }]);
    expect(detectScenes(fs, 10, 50, 1)).toEqual([{ start: 0, end: 10 }]);
  });

  it("picks the sharpest frame per part of a scene, more parts for longer scenes", () => {
    const fs = Array.from({ length: 24 }, (_, i) => frame(i, i === 2 || i === 13 || i === 20 ? 1 : 5 + (i % 3)));
    expect(pickSceneFrames(fs, { start: 0, end: 12 }, 3).map((f) => f.index)).toEqual([2, 13, 20]);
    expect(pickSceneFrames(fs, { start: 0, end: 3 }, 3).map((f) => f.index)).toEqual([2]);
    // A long take that is one scene (an 86 s clip of the real-footage test got 3 frames): frames across all of it.
    const take = Array.from({ length: 172 }, (_, i) => frame(i, 5));
    const picks = pickSceneFrames(take, { start: 0, end: 86 }, DEFAULT_SCAN_SETTINGS.maxFramesPerScene);
    expect(picks).toHaveLength(12);
    const times = [0, ...picks.map((f) => f.time), 86];
    expect(Math.max(...times.slice(1).map((t, i) => t - times[i]!))).toBeLessThanOrEqual(10);
    const flat = Array.from({ length: 5 }, (_, i) => frame(i, null));
    expect(pickSceneFrames(flat, { start: 0, end: 2.5 }, 3).map((f) => f.index)).toEqual([2]);
  });

  it("spreads a long list evenly, keeping both ends", () => {
    expect(spread([0, 1, 2, 3, 4, 5, 6, 7, 8], 3)).toEqual([0, 4, 8]);
    expect(spread([0, 1], 3)).toEqual([0, 1]);
  });
});

describe("speech level", () => {
  const tone = (dir: string, name: string, amplitude: number) => {
    const file = join(dir, name);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=${amplitude}*sin(2*PI*1000*t):s=48000:d=6`, file]);
    return file;
  };

  it("raises quiet speech towards −16 LUFS and lowers loud speech, never past −1 dBTP", async () => {
    const dir = await mkdtemp(join(tmpdir(), "siftcut-loudness-"));
    try {
      const tools = { ffmpeg: "ffmpeg" };
      // A 1 kHz sine at 0.1 (−20 dBFS peak) is about −23 LUFS: about +7 dB.
      expect(await speechGain(tone(dir, "quiet.wav", 0.1), 0, 6, tools)).toBeGreaterThan(5.5);
      expect(await speechGain(tone(dir, "quiet.wav", 0.1), 0, 6, tools)).toBeLessThan(8.5);
      // At 0.9 it is about −4 LUFS: down as far as allowed.
      expect(await speechGain(tone(dir, "loud.wav", 0.9), 0, 6, tools)).toBe(-12);
      // Within a dB of the target: left alone. Silence: nothing to measure.
      expect(await speechGain(tone(dir, "right.wav", 0.2), 0, 6, tools)).toBeLessThanOrEqual(1.5);
      expect(await speechGain(tone(dir, "silent.wav", 0), 0, 6, tools)).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the true peak at or under −1 dBTP: lowers a peaky clip near the target, never rounds up past the cap", async () => {
    // EP1 / EP2 previews peaked at −0.8 to −0.5 dBTP: a clip within 1 dB of −16 LUFS was left alone whatever its peak,
    // and a gain limited by the peak was rounded to the nearest 0.5 dB, up as well as down.
    const dir = await mkdtemp(join(tmpdir(), "siftcut-peak-"));
    try {
      const tools = { ffmpeg: "ffmpeg" };
      for (const [name, sine, click] of [["near.wav", 0.2, 0.72], ["quiet.wav", 0.05, 0.4], ["quieter.wav", 0.04, 0.37]] as const) {
        const file = join(dir, name);
        // A tone with one sharp click a second: the clicks set the peak, the tone the loudness.
        execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=${sine}*sin(2*PI*1000*t)+if(lt(mod(t\\,1)\\,1/48000)\\,${click}\\,0):s=48000:d=6`, file]);
        const { truePeak } = await measureLoudness(file, tools, 0, 6);
        const gain = await speechGain(file, 0, 6, tools);
        expect(gain + truePeak, `${name}: gain ${gain} on a ${truePeak} dBTP peak`).toBeLessThanOrEqual(PEAK_DBTP + 1e-9);
        if (name === "near.wav") expect(gain).toBeLessThan(0);
        // Lower where a song plays under it: the two peaks add up (EP2: −1.0 and −20.8 dBTP made −0.6).
        const over = await speechGain(file, 0, 6, tools, SPEECH_LUFS, PEAK_OVER_MUSIC_DBTP);
        expect(20 * Math.log10(10 ** ((over + truePeak) / 20) + 10 ** (-20.8 / 20))).toBeLessThanOrEqual(PEAK_DBTP);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("camera shake", () => {
  it("tells a steady shot and a slow pan from a shaky one, per second and per stretch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "siftcut-shake-"));
    try {
      // One still picture, moved about by the crop: only the "camera" moves.
      const still = join(dir, "still.png");
      execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=800x450", "-frames:v", "1", still]);
      const make = (name: string, crop: string) => {
        const file = join(dir, name);
        execFileSync("ffmpeg", ["-v", "error", "-y", "-loop", "1", "-framerate", "30", "-t", "4", "-i", still, "-vf", `crop=640:360:${crop},format=yuv420p`, "-c:v", "libx264", "-preset", "ultrafast", file]);
        return file;
      };
      const measure = async (file: string) => {
        const motionFile = join(dir, "motion.raw");
        await analyzeMedia(file, { ffmpeg: "ffmpeg" }, { hasAudio: false, hasVideo: true, durationSec: 4, blackPixelThreshold: 0.1, minBlackSec: 0.5, sampleFps: 2, analysisSize: 160, thumbDir: dir, thumbSize: 64, motionFile });
        return shakePerSecond(await readFile(motionFile), MOTION_FPS, MOTION_SIZE, 360 / 640);
      };
      const steady = await measure(make("steady.mp4", "80:45"));
      const pan = await measure(make("pan.mp4", "'20+2*n':45"));
      // A hand's tremor: the frame jumps a few pixels back and forth (1 % of the width), on a slow drift.
      const shaky = await measure(make("shaky.mp4", "'60+t*10+8*sin(n*2.1)':'45+6*cos(n*1.7)'"));
      expect(steady).toHaveLength(4);
      expect(Math.max(...steady)).toBeLessThan(0.05);
      expect(Math.max(...pan)).toBeLessThan(0.1);
      expect(Math.min(...shaky)).toBeGreaterThan(SHAKY);
      expect(shakeOf(shaky, 1, 3)).toBeGreaterThan(SHAKY);
      expect(shakeOf([], 0, 1)).toBeNull();
      // As much as the crop really moves, in % of the width per frame at 30 fps, high-passed as the report did: a
      // 10 Hz tremor read 43 % low when measured at 15 fps (REPORT-3 §3: half the OpenCV values on real footage).
      const path = (n: number) => [60 + n / 3 + 8 * Math.sin(n * 2.1), 45 + 6 * Math.cos(n * 1.7)] as const;
      const moves = Array.from({ length: 119 }, (_, n) => [path(n + 1)[0] - path(n)[0], path(n + 1)[1] - path(n)[1]] as const);
      const jitter = moves.map((m, k) => {
        const around = moves.slice(Math.max(0, k - 5), k + 6);
        return Math.hypot(m[0] - around.reduce((a, x) => a + x[0], 0) / around.length, m[1] - around.reduce((a, x) => a + x[1], 0) / around.length);
      });
      const truth = (Math.sqrt(jitter.reduce((a, j) => a + j * j, 0) / jitter.length) * 100) / 640;
      const tremor = shakeOf(await measure(make("tremor.mp4", "'60+n/3+8*sin(n*2.1)':'45+6*cos(n*1.7)'")), 0, 4)!;
      expect(tremor / truth).toBeGreaterThan(0.9);
      expect(tremor / truth).toBeLessThan(1.1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
