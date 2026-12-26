import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { copyFile, symlink, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFolder, readManifest } from "../src/scan.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { run } from "../src/util/exec.ts";
import { FOOTAGE_DIR, GENERATED_DIR, VOICE_DIR, type ExpectedClip, type VoiceScript } from "../../../scripts/gen-fixtures.ts";
import { buildLut, writeCube } from "../src/color/index.ts";
import { analyzeMedia } from "../src/media/analyze.ts";
import { analyzeLevels } from "../src/media/levels.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import { DEFAULT_SCAN_SETTINGS } from "../src/scan.ts";
import type { ProgressEvent } from "../src/events.ts";

const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
const expected = (JSON.parse(readFileSync(join(GENERATED_DIR, "expected.json"), "utf8")) as { clips: ExpectedClip[] }).clips;

let workDir: string;
let manifest: Manifest;
let manifestPath: string;
const events: ProgressEvent[] = [];

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "siftcut-scan-"));
  ({ manifest, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir, onProgress: (e) => events.push(e) }));
});
afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

const clip = (file: string) => manifest.clips.find((c) => c.relPath === file)!;

describe("scan safeguards", () => {
  it.each([
    ["missing ffprobe", { tools: { ffprobe: "siftcut-nonexistent-ffprobe" } }, /ffprobe.*doctor/i],
    ["invalid parallelism", { concurrency: NaN }, /concurrency/i],
  ] as const)("preserves the previous manifest on %s", async (_, options, message) => {
    const path = join(workDir, "previous", "manifest.json");
    mkdirSync(join(workDir, "previous"), { recursive: true });
    writeFileSync(path, "previous");
    await expect(scanFolder(FOOTAGE_DIR, { workDir: dirname(path), ...options })).rejects.toThrow(message);
    expect(readFileSync(path, "utf8")).toBe("previous");
  });

  it("handles a literal percent in ffmpeg image sequence directories", async () => {
    const dir = join(workDir, "小岛 100% #1 & '");
    await mkdir(dir);
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(dir, "-take #1.mp4"));
    const { manifest } = await scanFolder(dir, { workDir: join(dir, ".siftcut") });
    expect(manifest.clips[0]?.contactSheet, JSON.stringify(manifest.warnings)).toBeTruthy();
  });

  it("does not overwrite a file linked from the audio cache", async () => {
    const src = join(workDir, "audio-trip");
    const out = join(workDir, "audio-out");
    await mkdir(src);
    await mkdir(join(out, "audio"), { recursive: true });
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(src, "clip.mp4"));
    const file = join(src, "sound.wav");
    writeFileSync(file, "only copy");
    await symlink(file, join(out, "audio", "clip.wav"));
    await expect(scanFolder(src, { workDir: out })).rejects.toThrow(/clip.wav/);
    expect(readFileSync(file, "utf8")).toBe("only copy");
  });

  it("stops when the HDR measuring LUT is a link, instead of leaving the HDR clips out", async () => {
    const src = join(workDir, "hdr-trip");
    const out = join(workDir, "hdr-out");
    await mkdir(src);
    await mkdir(join(out, "luts"), { recursive: true });
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(src, "sdr.mp4"));
    await copyFile(join(FOOTAGE_DIR, "clip16_hlg.mp4"), join(src, "hlg.mp4"));
    const file = join(src, "mine.cube");
    writeFileSync(file, "only copy");
    await symlink(file, join(out, "luts", "measure_hlg_legal.cube"));
    await expect(scanFolder(src, { workDir: out })).rejects.toThrow(/measure_hlg_legal\.cube/);
    expect(readFileSync(file, "utf8")).toBe("only copy");
  });

  it("replaces the manifest whole on a second scan, never writing into the one that is there", async () => {
    const src = join(workDir, "twice-trip");
    const out = join(workDir, "twice-out");
    await mkdir(src);
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(src, "a.mp4"));
    const { manifestPath } = await scanFolder(src, { workDir: out });
    const first = statSync(manifestPath).ino;
    await scanFolder(src, { workDir: out });
    // A new file renamed over the old one: a scan that stops while writing leaves the old manifest as it was.
    expect.soft(statSync(manifestPath).ino).not.toBe(first);
    expect(readdirSync(out).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("does not clear a footage subfolder when the frame cache is linked to it", async () => {
    const src = join(workDir, "trip");
    const out = join(workDir, "linked");
    await mkdir(join(src, "clip"), { recursive: true });
    await mkdir(out);
    writeFileSync(join(src, "clip", "original.mov"), "only copy");
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(src, "clip.mp4"));
    await symlink(src, join(out, "frames"));
    await expect(scanFolder(src, { workDir: out })).rejects.toThrow(/frames/);
    expect(readFileSync(join(src, "clip", "original.mov"), "utf8")).toBe("only copy");
  });
});

describe("scanFolder on fixtures", () => {
  it("finds every clip in natural filename order and writes a valid manifest", async () => {
    expect(manifest.clips.map((c) => c.relPath)).toEqual(expected.map((c) => c.file));
    const disk = await readManifest(manifestPath);
    expect(disk.clips.length).toBe(expected.length);
  });

  for (const exp of expected) {
    it(`${exp.file}: fps, duration, VFR, creation_time, flags`, () => {
      const c = clip(exp.file);
      expect(c.video!.rFrameRate).toBe(exp.fps.replace(/\/1$/, ""));
      expect(c.video!.nominalFps).toBe(exp.fps.replace(/\/1$/, ""));
      expect(c.durationSec).toBeCloseTo(exp.durationSec, exp.vfr ? 0 : 1);
      expect(c.flags.vfr).toBe(exp.vfr);
      expect(c.creationTime.valid).toBe(exp.creationTimeValid);
      expect(c.flags.misfire).toBe(exp.flags.includes("misfire"));
      expect(c.flags.black).toBe(exp.flags.includes("black"));
      if (exp.flags.includes("long_silence")) expect(c.flags.longSilence).toBe(true);
      const shouldReject = exp.flags.includes("misfire") || exp.flags.includes("black");
      expect(c.status).toBe(shouldReject ? "rejected" : "candidate");
    });

    it(`${exp.file}: blur, exposure, scenes, contact sheet`, async () => {
      const c = clip(exp.file);
      expect(c.flags.blurry).toBe(exp.flags.includes("blurry"));
      expect(c.flags.overexposed).toBe(exp.flags.includes("overexposed"));
      expect(c.flags.underexposed).toBe(exp.flags.includes("underexposed"));
      if (exp.flags.includes("blurry")) expect(c.quality.sharpness).toBeLessThan(0.5);
      else if (c.quality.sharpness !== null) expect(c.quality.sharpness).toBe(1);

      const cuts = exp.sceneCuts ?? [];
      expect(c.scenes.slice(1).map((x) => x.start)).toHaveLength(cuts.length);
      c.scenes.slice(1).forEach((x, i) => expect(Math.abs(x.start - cuts[i]!)).toBeLessThanOrEqual(1 / DEFAULT_SCAN_SETTINGS.videoSampleFps));
      expect(c.scenes[0]!.start).toBe(0);
      expect(c.scenes.at(-1)!.end).toBeCloseTo(c.durationSec, 1);
      for (const sc of c.scenes) {
        expect(sc.frames.length).toBeGreaterThanOrEqual(1);
        for (const f of sc.frames) {
          expect(f.time).toBeGreaterThanOrEqual(sc.start);
          expect(f.time).toBeLessThan(sc.end);
          expect(existsSync(join(workDir, f.file))).toBe(true);
        }
      }

      const sheet = c.contactSheet!;
      expect(sheet.times).toEqual(c.scenes.flatMap((x) => x.frames.map((f) => f.time)));
      const r = await run("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "json", join(workDir, sheet.file)]);
      const { width, height } = JSON.parse(r.stdout).streams[0];
      const rows = Math.ceil(sheet.times.length / sheet.columns);
      // 320x180 tiles from 640x360 footage, 4 px padding and margin.
      expect(width).toBe(sheet.columns * 320 + (sheet.columns - 1) * 4 + 8);
      expect(height).toBe(rows * 180 + (rows - 1) * 4 + 8);
    });
  }

  it("measures HDR (HLG) footage after converting it to Rec.709", () => {
    for (const exp of expected) expect(clip(exp.file).measures.video!.toneMappedFrom).toBe(exp.hdr ?? null);
    const hlg = expected.find((e) => e.hdr === "hlg")!;
    // After the conversion its exposure must read like the same picture recorded as plain Rec.709.
    expect(Math.abs(clip(hlg.file).measures.video!.lumaMedian! - hlg.sdrLuma!)).toBeLessThan(5);
    expect(clip(hlg.file).flags).toMatchObject({ overexposed: false, underexposed: false });
    expect(existsSync(join(workDir, "luts", "measure_hlg_legal.cube"))).toBe(true);
  });

  it("leaves no temporary thumbnails behind", () => {
    for (const c of manifest.clips) expect(existsSync(join(workDir, "frames", c.id, ".all"))).toBe(false);
  });

  for (const file of ["clip8_talk_ng.mp4", "clip11_quiet_talk.mp4"]) {
    it(`${file}: silences follow the speaker's pauses (adaptive threshold)`, () => {
      const c = clip(file);
      expect(c.flags.mostlySilent).toBe(false);
      for (const l of voice.lines.filter((x) => x.pauseAfterSec >= 0.6)) {
        const s = c.silences.find((x) => Math.abs(x.start - l.endSec) < 0.15);
        expect(s, `pause after ${l.id} at ${l.endSec}`).toBeDefined();
        expect(Math.abs(s!.end - (l.endSec + l.pauseAfterSec))).toBeLessThan(0.15);
      }
      // No silence inside a line.
      for (const l of voice.lines) expect(c.silences.some((x) => x.start > l.startSec + 0.15 && x.end < l.endSec - 0.15)).toBe(false);
    });
  }

  it("clip11: the threshold follows the noise floor, where a fixed -40 dB would call the whole clip silent", async () => {
    const c = clip("clip11_quiet_talk.mp4");
    const a = c.measures.audio!;
    expect(a.silenceThresholdDb).toBeCloseTo(a.noiseFloorDb + DEFAULT_SCAN_SETTINGS.silenceMarginDb, 1);
    expect(a.silenceThresholdDb).toBeGreaterThan(DEFAULT_SCAN_SETTINGS.silenceThresholdMinDb); // adaptive, not clamped
    const wav = await readWavMono16(join(workDir, c.audioWav!));
    const fixed = analyzeLevels(wav.samples, wav.sampleRate, c.durationSec, { ...DEFAULT_SCAN_SETTINGS, silenceThresholdDb: -40 });
    expect(fixed.silences).toHaveLength(1);
    expect(fixed.silences[0]!.start).toBe(0);
    expect(fixed.silences[0]!.end).toBeCloseTo(c.durationSec, 2);
  });

  it("records the 2.5s silence in clip5 at the right place", () => {
    const s = clip("clip5_silence.mp4").silences.find((x) => x.end - x.start > 2)!;
    expect(s.start).toBeCloseTo(2, 1);
    expect(s.end).toBeCloseTo(4.5, 1);
  });

  it("explains creation_time problems", () => {
    expect(clip("clip3_30.mp4").creationTime.issue).toBe("missing");
    expect(clip("clip10_60.mp4").creationTime.issue).toBe("implausible");
  });

  it("warns about VFR without --fix-vfr", () => {
    expect(manifest.warnings.some((w) => w.code === "vfr" && w.clip === "clip4_vfr.mp4")).toBe(true);
    expect(clip("clip4_vfr.mp4").proxy).toBeNull();
  });

  it("extracts 16 kHz mono WAVs matching clip length", async () => {
    const c = clip("clip8_talk_ng.mp4");
    const wav = join(workDir, c.audioWav!);
    const r = await run("ffprobe", ["-v", "error", "-show_entries", "stream=sample_rate,channels:format=duration", "-of", "json", wav]);
    const info = JSON.parse(r.stdout);
    expect(info.streams[0].sample_rate).toBe("16000");
    expect(info.streams[0].channels).toBe(1);
    expect(Number(info.format.duration)).toBeCloseTo(c.durationSec, 1);
  });

  it("reports progress for every clip", () => {
    const p = events.filter((e) => e.type === "progress");
    expect(p.length).toBe(expected.length);
    expect(p.at(-1)).toMatchObject({ done: expected.length, total: expected.length });
  });

  it("reuses unchanged clips on rescan", async () => {
    const again = await scanFolder(FOOTAGE_DIR, { workDir });
    expect(again.reused).toBe(expected.length);
    expect(again.manifest.clips.map((c) => c.silences)).toEqual(manifest.clips.map((c) => c.silences));
  });

  it("re-measures only HDR clips when the manifest was made with another HDR conversion", async () => {
    const path = join(workDir, "manifest.json");
    const old = JSON.parse(readFileSync(path, "utf8")) as Manifest;
    for (const c of old.clips) delete (c.measures.video as { toneMapMethod?: string | null }).toneMapMethod; // as written before the field existed
    writeFileSync(path, JSON.stringify(old));
    const again = await scanFolder(FOOTAGE_DIR, { workDir });
    expect(again.reused).toBe(expected.filter((e) => !e.hdr).length);
    expect(again.manifest.clips.map((c) => c.measures)).toEqual(manifest.clips.map((c) => c.measures));
  });

  it("analyzes everything again when the manifest comes from another analysis version", async () => {
    const path = join(workDir, "manifest.json");
    const { analysisVersion: _, ...old } = JSON.parse(readFileSync(path, "utf8")) as Manifest; // as written before the field existed
    // Transcripts stay linked when their file is still there (whisper is slow, and what was said has not changed).
    mkdirSync(join(workDir, "transcripts"), { recursive: true });
    writeFileSync(join(workDir, "transcripts", "a.json"), "{}");
    [old.clips[0]!.transcript, old.clips[1]!.transcript] = ["transcripts/a.json", "transcripts/gone.json"];
    writeFileSync(path, JSON.stringify(old));
    const fresh = await scanFolder(FOOTAGE_DIR, { workDir });
    expect(fresh.reused).toBe(0);
    expect(fresh.manifest.clips.slice(0, 3).map((c) => c.transcript)).toEqual(["transcripts/a.json", null, null]);
    expect((await scanFolder(FOOTAGE_DIR, { workDir })).reused).toBe(expected.length);
  });

  it("finds the same scenes whatever the colour conversion, but measures exposure after it", async () => {
    const dir = join(workDir, "scene-luts");
    await mkdir(dir);
    const dark = buildLut({ profileId: "hlg-graded", size: 17 });
    dark.data = dark.data.map((v) => v * 0.3);
    await writeCube(join(dir, "normal.cube"), buildLut({ profileId: "hlg", size: 17 }));
    await writeCube(join(dir, "dark.cube"), dark);
    const exp = expected.find((e) => e.sceneCuts)!;
    const analyze = (lut?: string) =>
      analyzeMedia(join(FOOTAGE_DIR, exp.file), { ffmpeg: "ffmpeg" }, {
        hasAudio: false, hasVideo: true, durationSec: exp.durationSec, blackPixelThreshold: 0.1, minBlackSec: 0.5,
        sampleFps: 2, analysisSize: 640, thumbSize: 320, lutFile: lut && join(dir, lut),
      });
    const [none, normal, darkened] = [await analyze(), await analyze("normal.cube"), await analyze("dark.cube")];
    const scores = (r: typeof none) => r.frames.map((f) => f.sceneScore);
    expect(scores(darkened)).toEqual(scores(normal));
    // Without a LUT scdet gets 8-bit instead of 10-bit frames, so only rounding may differ.
    scores(normal).forEach((s, i) => expect(Math.abs(s! - scores(none)[i]!)).toBeLessThan(0.5));
    expect(darkened.frames[0]!.luma!).toBeLessThan(normal.frames[0]!.luma! - 30);
  });

  it("--fix-vfr makes a constant-frame-rate proxy of the same length", async () => {
    const r = await scanFolder(FOOTAGE_DIR, { workDir, fixVfr: true });
    expect(r.reused).toBe(expected.length - 1); // only the VFR clip is reprocessed
    const c = r.manifest.clips.find((x) => x.relPath === "clip4_vfr.mp4")!;
    expect(c.proxy).toMatchObject({ fps: "30" });
    const proxy = join(workDir, c.proxy!.file);
    expect(existsSync(proxy)).toBe(true);
    const p = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate,avg_frame_rate:format=duration", "-of", "json", proxy]);
    const info = JSON.parse(p.stdout);
    expect(info.streams[0].avg_frame_rate).toBe(info.streams[0].r_frame_rate);
    expect(Number(info.format.duration)).toBeCloseTo(c.durationSec, 1);
    expect(r.manifest.warnings.some((w) => w.code === "vfr")).toBe(false);
    await rm(proxy);
    const plain = await scanFolder(FOOTAGE_DIR, { workDir });
    expect(plain.manifest.clips.find((x) => x.id === c.id)!.proxy).toBeNull();
    expect(plain.manifest.warnings.some((w) => w.code === "vfr")).toBe(true);
  });
});
