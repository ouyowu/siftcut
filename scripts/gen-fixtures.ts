/**
 * Generates the deterministic test footage SiftCut's tests run against.
 *
 *   pnpm fixtures            # build fixtures/generated/ (skips if up to date)
 *   pnpm fixtures --force    # rebuild fixtures/generated/
 *   pnpm fixtures:voice      # regenerate the committed voice sample in fixtures/voice/
 *
 * fixtures/generated/ is git-ignored and rebuilt from ffmpeg sources.
 * fixtures/voice/ is committed so transcription tests don't depend on which
 * TTS engine the machine happens to have.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../packages/core/src/util/exec.ts";
import { buildEncodeLut, writeCube } from "../packages/core/src/color/lut.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES_DIR = join(ROOT, "fixtures");
export const GENERATED_DIR = join(FIXTURES_DIR, "generated");
export const FOOTAGE_DIR = join(GENERATED_DIR, "footage");
export const VOICE_DIR = join(FIXTURES_DIR, "voice");

/** Bump when clip definitions change so cached fixtures are rebuilt. */
const GENERATOR_VERSION = 11;

const SIZE = "640x360";
const ENCODE = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "32", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-ar", "48000", "-ac", "2"];

// ---------------------------------------------------------------------------
// Expected properties: Step 3+ tests assert the pipeline against these.
// ---------------------------------------------------------------------------

export interface ExpectedClip {
  file: string;
  fps: string; // nominal r_frame_rate
  durationSec: number;
  vfr: boolean;
  creationTime: string | null; // as written into metadata (null = absent)
  creationTimeValid: boolean; // false for missing or bogus values
  flags: Array<"misfire" | "black" | "long_silence" | "speech" | "quiet_speech" | "blurry" | "overexposed" | "underexposed">;
  /** Scene changes (seconds); absent = one continuous shot. */
  sceneCuts?: number[];
  /** HDR transfer the clip is encoded and tagged with. */
  hdr?: "hlg";
  /**
   * Lines of the voice sample this clip speaks, with their times in the clip (filled in by the generator).
   * Lines with their own `text` are tones that stand in for speech, so a transcript has to be made from them.
   */
  lines?: Array<{ id: string; startSec: number; endSec: number } & Partial<Pick<VoiceLine, "text" | "expect">>>;
  /** For HDR clips: mean 8-bit luma of the same picture as plain Rec.709 (measured by the generator). */
  sdrLuma?: number;
}

const T0 = Date.parse("2026-05-01T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace(".000Z", "Z");

// Natural filename order: clip1 < clip2 < ... < clip8 < clip10 < clip11 < ...
export const EXPECTED_CLIPS: ExpectedClip[] = [
  { file: "clip1_2398.mp4", fps: "24000/1001", durationSec: 4, vfr: false, creationTime: at(0), creationTimeValid: true, flags: [] },
  { file: "clip2_2997.mp4", fps: "30000/1001", durationSec: 4, vfr: false, creationTime: at(1), creationTimeValid: true, flags: [] },
  { file: "clip3_30.mp4", fps: "30/1", durationSec: 4, vfr: false, creationTime: null, creationTimeValid: false, flags: [] },
  { file: "clip4_vfr.mp4", fps: "30/1", durationSec: 6, vfr: true, creationTime: at(3), creationTimeValid: true, flags: [] },
  { file: "clip5_silence.mp4", fps: "30/1", durationSec: 6.5, vfr: false, creationTime: at(4), creationTimeValid: true, flags: ["long_silence"] },
  { file: "clip6_black.mp4", fps: "30/1", durationSec: 3, vfr: false, creationTime: at(5), creationTimeValid: true, flags: ["black", "underexposed"] },
  { file: "clip7_misfire.mp4", fps: "30/1", durationSec: 1, vfr: false, creationTime: at(6), creationTimeValid: true, flags: ["misfire"] },
  { file: "clip8_talk_ng.mp4", fps: "30/1", durationSec: NaN /* = voice length */, vfr: false, creationTime: at(7), creationTimeValid: true, flags: ["speech"] },
  { file: "clip10_60.mp4", fps: "60/1", durationSec: 4, vfr: false, creationTime: "1980-01-01T00:00:00Z" /* camera clock never set */, creationTimeValid: false, flags: [] },
  // The voice sample recorded 30 dB too quietly over a faint noise floor: a fixed -40 dB threshold reads it all as silence.
  { file: "clip11_quiet_talk.mp4", fps: "30/1", durationSec: NaN /* = voice length */, vfr: false, creationTime: at(10), creationTimeValid: true, flags: ["speech", "quiet_speech"] },
  { file: "clip12_blurry.mp4", fps: "30/1", durationSec: 4, vfr: false, creationTime: at(11), creationTimeValid: true, flags: ["blurry"] },
  { file: "clip13_overexposed.mp4", fps: "30/1", durationSec: 4, vfr: false, creationTime: at(12), creationTimeValid: true, flags: ["overexposed"] },
  { file: "clip14_dark.mp4", fps: "30/1", durationSec: 4, vfr: false, creationTime: at(13), creationTimeValid: true, flags: ["underexposed"] },
  // Three hard cuts: moving test pattern, colour bars, fractal zoom.
  { file: "clip15_scenes.mp4", fps: "30/1", durationSec: 6, vfr: false, creationTime: at(14), creationTimeValid: true, flags: [], sceneCuts: [2, 4] },
  // A muted picture encoded as HLG (BT.2100) and tagged so: measured after HLG -> Rec.709 it must read like the SDR original.
  { file: "clip16_hlg.mp4", fps: "30/1", durationSec: 4, vfr: false, creationTime: at(15), creationTimeValid: true, flags: [], hdr: "hlg" },
  // The same lines recorded in different files. The best takes are in the first file; keeping the last take picks
  // the noisy l5 and the abandoned start l2.
  { file: "clip17_takes_best.mp4", fps: "30/1", durationSec: NaN /* = its lines */, vfr: false, creationTime: at(16), creationTimeValid: true, flags: ["speech"] },
  { file: "clip18_take_noisy.mp4", fps: "30/1", durationSec: NaN, vfr: false, creationTime: at(17), creationTimeValid: true, flags: ["speech"] },
  { file: "clip19_take_abandoned.mp4", fps: "30/1", durationSec: NaN, vfr: false, creationTime: at(18), creationTimeValid: true, flags: ["speech"] },
  // A line abandoned after a pause in its middle, a restart phrase, then a different line: no other take gives it away.
  {
    file: "clip20_restart.mp4", fps: "30/1", durationSec: 12, vfr: false, creationTime: at(19), creationTimeValid: true, flags: ["speech"],
    lines: [
      { id: "r1", text: "Every recording needs enough light.", expect: "keep", startSec: 0.8, endSec: 2.8 },
      { id: "r2", text: "Now press the", expect: "drop", startSec: 3.6, endSec: 4.4 },
      { id: "r3", text: "big red,", expect: "drop", startSec: 5.1, endSec: 5.9 },
      { id: "r4", text: "sorry, let me start again.", expect: "drop", startSec: 6.7, endSec: 8 },
      { id: "r5", text: "A quick tap wakes up the screen.", expect: "keep", startSec: 8.8, endSec: 11 },
    ],
  },
];

/** Which voice lines each multi-file take clip speaks, and the white noise added to it (0–1 amplitude). */
const TAKE_CLIPS: Record<string, { lines: string[]; noise: number }> = {
  "clip17_takes_best.mp4": { lines: ["l3", "l5"], noise: 0 },
  "clip18_take_noisy.mp4": { lines: ["l5"], noise: 0.04 },
  "clip19_take_abandoned.mp4": { lines: ["l2"], noise: 0 },
};
const TAKE_GAP_SEC = 0.8;

/** Times of a take clip's lines: silence, then each line followed by silence. */
function takeLines(file: string, voice: VoiceScript): { lines: NonNullable<ExpectedClip["lines"]>; durationSec: number } {
  let t = TAKE_GAP_SEC;
  const lines = TAKE_CLIPS[file]!.lines.map((id) => {
    const l = voice.lines.find((x) => x.id === id)!;
    const startSec = t;
    const endSec = startSec + l.endSec - l.startSec;
    t = endSec + TAKE_GAP_SEC;
    return { id, startSec: round3(startSec), endSec: round3(endSec) };
  });
  return { lines, durationSec: round3(t) };
}

// ---------------------------------------------------------------------------
// Voice sample: a talking-head take with deliberate retakes (NG) and pauses.
// ---------------------------------------------------------------------------

export interface VoiceLine {
  id: string;
  text: string;
  pauseAfterSec: number;
  expect: "keep" | "drop";
  reason: string;
}

export const VOICE_LINES: VoiceLine[] = [
  { id: "l1", text: "Hi everyone, welcome back to the channel.", pauseAfterSec: 0.8, expect: "keep", reason: "intro" },
  { id: "l2", text: "Today I will show you how to set up the", pauseAfterSec: 0.6, expect: "drop", reason: "incomplete take, retaken in l3" },
  { id: "l3", text: "Today I will show you how to set up the camera.", pauseAfterSec: 1.6, expect: "keep", reason: "complete retake of l2; long pause after should be trimmed" },
  { id: "l4", text: "First, mount the camera on the tripod.", pauseAfterSec: 0.7, expect: "drop", reason: "repeated in l5; keep the last take" },
  { id: "l5", text: "First, mount the camera on the tripod.", pauseAfterSec: 0.5, expect: "keep", reason: "last take of a repeated line" },
  { id: "l6", text: "Then check that the lens is clean.", pauseAfterSec: 0, expect: "keep", reason: "content" },
];

export interface VoiceScript {
  engine: string;
  sampleRate: 16000;
  durationSec: number;
  lines: Array<VoiceLine & { startSec: number; endSec: number }>;
}

const LEAD_IN_SEC = 0.5;

async function which(cmd: string): Promise<boolean> {
  const r = await run("sh", ["-c", `command -v "$0"`, cmd], { check: false });
  return r.code === 0;
}

type TtsEngine = { name: string; synth: (text: string, out: string) => Promise<void> };

async function pickTts(): Promise<TtsEngine> {
  if (await which("say")) {
    return { name: "macos-say", synth: async (text, out) => void (await run("say", ["-o", out, "--data-format=LEI16@22050", text])) };
  }
  const piperModel = process.env.SIFTCUT_PIPER_MODEL;
  if (piperModel && (await which("piper"))) {
    return { name: "piper", synth: async (text, out) => void (await run("piper", ["--model", piperModel, "--output_file", out], { input: text })) };
  }
  if (await which("espeak-ng")) {
    return { name: "espeak-ng", synth: async (text, out) => void (await run("espeak-ng", ["-v", "en-us", "-s", "155", "-w", out, text])) };
  }
  throw new Error("No TTS engine found. Install one of: macOS `say`, piper (+ SIFTCUT_PIPER_MODEL), or espeak-ng.");
}

async function durationOf(file: string): Promise<number> {
  const r = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(r.stdout.trim());
}

export async function generateVoice(): Promise<VoiceScript> {
  const tts = await pickTts();
  const tmp = join(VOICE_DIR, ".tmp");
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });

  // Synthesize each line, normalize to 16 kHz mono s16 PCM.
  const parts: string[] = [];
  const durations: number[] = [];
  for (const line of VOICE_LINES) {
    const raw = join(tmp, `${line.id}.raw.wav`);
    const norm = join(tmp, `${line.id}.wav`);
    await tts.synth(line.text, raw);
    // Trim the TTS engine's own leading/trailing silence so recorded timings are true speech boundaries.
    const trim = "silenceremove=start_periods=1:start_threshold=-50dB";
    await run("ffmpeg", ["-y", "-v", "error", "-i", raw, "-af", `${trim},areverse,${trim},areverse`, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", norm]);
    parts.push(norm);
    durations.push(await durationOf(norm));
  }

  // Concatenate with exact silences, recording ground-truth timings.
  const inputs: string[] = [];
  const filters: string[] = [];
  const labels: string[] = [];
  const lines: VoiceScript["lines"] = [];
  let cursor = LEAD_IN_SEC;
  let n = 0;
  const silence = (sec: number) => {
    filters.push(`anullsrc=r=16000:cl=mono,atrim=duration=${sec.toFixed(3)}[s${n}]`);
    labels.push(`[s${n}]`);
    n++;
  };
  silence(LEAD_IN_SEC);
  VOICE_LINES.forEach((line, i) => {
    inputs.push("-i", parts[i]!);
    labels.push(`[${i}:a]`);
    const startSec = cursor;
    const endSec = startSec + durations[i]!;
    lines.push({ ...line, startSec: round3(startSec), endSec: round3(endSec) });
    cursor = endSec;
    const pause = line.pauseAfterSec || LEAD_IN_SEC; // trailing tail after the last line
    silence(pause);
    cursor += pause;
  });
  filters.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1[out]`);
  const wav = join(VOICE_DIR, "talk_ng.wav");
  await run("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", filters.join(";"), "-map", "[out]", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav]);
  await rm(tmp, { recursive: true, force: true });

  const script: VoiceScript = { engine: tts.name, sampleRate: 16000, durationSec: round3(await durationOf(wav)), lines };
  await writeFile(join(VOICE_DIR, "talk_ng.json"), `${JSON.stringify(script, null, 2)}\n`);
  return script;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

// ---------------------------------------------------------------------------
// Video clips
// ---------------------------------------------------------------------------

function meta(clip: ExpectedClip): string[] {
  return clip.creationTime ? ["-metadata", `creation_time=${clip.creationTime}`] : [];
}

const MUTED = "eq=saturation=0.6,format=rgb24,lutrgb=r=val*0.82+20:g=val*0.82+20:b=val*0.82+20";

/** Mean 8-bit luma of the muted test pattern as plain Rec.709 (ground truth for the HLG clip). */
async function mutedSdrLuma(): Promise<number> {
  const r = await run("ffmpeg", ["-hide_banner", "-nostats", "-f", "lavfi", "-i", `testsrc2=size=${SIZE}:rate=30:duration=4`, "-vf", `fps=2,${MUTED},format=yuv420p,signalstats,metadata=mode=print`, "-f", "null", "-"]);
  const ys = [...r.stderr.matchAll(/YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
  return round3(ys.reduce((a, b) => a + b, 0) / ys.length);
}

const testsrc = (fps: string, dur: number) => ["-f", "lavfi", "-i", `testsrc2=size=${SIZE}:rate=${fps}:duration=${dur}`];
const tone = (dur: number, freq = 440) => ["-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${dur}`];

async function ff(args: string[], out: string) {
  await run("ffmpeg", ["-y", "-v", "error", ...args, ...ENCODE, "-shortest", out]);
}

async function buildClip(clip: ExpectedClip, voice: VoiceScript) {
  const out = join(FOOTAGE_DIR, clip.file);
  const d = clip.durationSec;
  switch (clip.file) {
    case "clip4_vfr.mp4":
      // Full 30fps for the first second, then every 3rd frame: a phone-style VFR stream.
      await run("ffmpeg", [
        "-y", "-v", "error", ...testsrc("30", d), ...tone(d),
        "-vf", "select='lt(n\\,30)+not(mod(n\\,3))'", "-fps_mode", "vfr",
        ...ENCODE, "-shortest", ...meta(clip), out,
      ]);
      return;
    case "clip5_silence.mp4":
      // 2s tone, 2.5s digital silence, 2s tone.
      await ff([...testsrc("30", d), "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${d}`, "-af", "volume='if(between(t,2,4.5),0,1)':eval=frame", ...meta(clip)], out);
      return;
    case "clip6_black.mp4":
      await ff(["-f", "lavfi", "-i", `color=c=black:size=${SIZE}:rate=30:duration=${d}`, "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=0.002:sample_rate=48000:duration=${d}`, ...meta(clip)], out);
      return;
    case "clip8_talk_ng.mp4": {
      const wav = join(VOICE_DIR, "talk_ng.wav");
      const dur = voice.durationSec;
      await ff(["-f", "lavfi", "-i", `color=c=0x335577:size=${SIZE}:rate=30:duration=${dur}`, "-i", wav, ...meta(clip)], out);
      return;
    }
    case "clip11_quiet_talk.mp4": {
      const wav = join(VOICE_DIR, "talk_ng.wav");
      const dur = voice.durationSec;
      await ff([
        "-f", "lavfi", "-i", `color=c=0x335577:size=${SIZE}:rate=30:duration=${dur}`, "-i", wav,
        "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=0.004:sample_rate=16000:duration=${dur}:seed=1`,
        "-filter_complex", "[1:a]volume=-30dB[v];[v][2:a]amix=inputs=2:normalize=0:duration=first[a]",
        "-map", "0:v", "-map", "[a]", ...meta(clip),
      ], out);
      return;
    }
    case "clip17_takes_best.mp4":
    case "clip18_take_noisy.mp4":
    case "clip19_take_abandoned.mp4": {
      const { lines, durationSec } = takeLines(clip.file, voice);
      const gap = (n: number) => `anullsrc=r=16000:cl=mono,atrim=duration=${TAKE_GAP_SEC}[g${n}]`;
      const parts = lines.map((l, i) => {
        const v = voice.lines.find((x) => x.id === l.id)!;
        return `[1:a]atrim=${v.startSec}:${v.endSec},asetpts=PTS-STARTPTS[l${i}];${gap(i + 1)}`;
      });
      const order = `[g0]${lines.map((_, i) => `[l${i}][g${i + 1}]`).join("")}`;
      await ff([
        "-f", "lavfi", "-i", `color=c=0x335577:size=${SIZE}:rate=30:duration=${durationSec}`, "-i", join(VOICE_DIR, "talk_ng.wav"),
        "-f", "lavfi", "-i", `anoisesrc=color=white:amplitude=${TAKE_CLIPS[clip.file]!.noise}:sample_rate=16000:duration=${durationSec}:seed=1`,
        "-filter_complex", `${gap(0)};${parts.join(";")};${order}concat=n=${lines.length * 2 + 1}:v=0:a=1[v];[v][2:a]amix=inputs=2:normalize=0:duration=first[a]`,
        "-map", "0:v", "-map", "[a]", ...meta(clip),
      ], out);
      return;
    }
    case "clip20_restart.mp4": {
      const on = clip.lines!.map((l) => `between(t,${l.startSec},${l.endSec})`).join("+");
      await ff(["-f", "lavfi", "-i", `color=c=0x335577:size=${SIZE}:rate=30:duration=${d}`, ...tone(d, 220), "-af", `volume='${on}':eval=frame`, ...meta(clip)], out);
      return;
    }
    case "clip12_blurry.mp4":
      await ff([...testsrc("30", d), ...tone(d), "-vf", "gblur=sigma=6", ...meta(clip)], out);
      return;
    case "clip13_overexposed.mp4":
      await ff([...testsrc("30", d), ...tone(d), "-vf", "lutyuv=y=200+val*0.15", ...meta(clip)], out);
      return;
    case "clip14_dark.mp4":
      await ff([...testsrc("30", d), ...tone(d), "-vf", "lutyuv=y=18+val*0.15", ...meta(clip)], out);
      return;
    case "clip15_scenes.mp4":
      await ff([
        ...testsrc("30", 2), "-f", "lavfi", "-i", `smptehdbars=size=${SIZE}:rate=30:duration=2`, "-f", "lavfi", "-i", `mandelbrot=size=${SIZE}:rate=30`, ...tone(d),
        "-filter_complex", "[2:v]trim=duration=2,setpts=PTS-STARTPTS[m];[0:v][1:v][m]concat=n=3:v=1:a=0[v]",
        "-map", "[v]", "-map", "3:a", ...meta(clip),
      ], out);
      return;
    case "clip16_hlg.mp4": {
      // The LUT is passed by bare name with cwd = GENERATED_DIR, so its path needs no filtergraph escaping.
      await writeCube(join(GENERATED_DIR, "hlg_encode.cube"), buildEncodeLut("hlg", { size: 33 }));
      const tags = "setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc";
      await run("ffmpeg", [
        "-y", "-v", "error", ...testsrc("30", d), ...tone(d),
        // Muted like real footage: full-saturation test-pattern colours lie outside what HLG can encode and would clip.
        "-vf", `${MUTED},lut3d=file=hlg_encode.cube,${tags}`,
        ...ENCODE, "-shortest", ...meta(clip), out,
      ], { cwd: GENERATED_DIR });
      return;
    }
    default: {
      const fps = clip.fps.endsWith("/1") ? clip.fps.slice(0, -2) : clip.fps;
      await ff([...testsrc(fps, d), ...tone(d), ...meta(clip)], out);
    }
  }
}

// ---------------------------------------------------------------------------

export async function generateFixtures(opts: { force?: boolean; voice?: boolean; log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  await mkdir(VOICE_DIR, { recursive: true });

  const voiceJson = join(VOICE_DIR, "talk_ng.json");
  let voice: VoiceScript;
  if (opts.voice || !existsSync(voiceJson) || !existsSync(join(VOICE_DIR, "talk_ng.wav"))) {
    log("Generating voice sample...");
    voice = await generateVoice();
    log(`  voice: ${voice.durationSec}s via ${voice.engine}`);
  } else {
    voice = JSON.parse(await readFile(voiceJson, "utf8")) as VoiceScript;
  }

  const stampFile = join(GENERATED_DIR, ".stamp.json");
  const stamp = JSON.stringify({ v: GENERATOR_VERSION, voiceDuration: voice.durationSec, voiceEngine: voice.engine });
  if (!opts.force && existsSync(stampFile) && (await readFile(stampFile, "utf8")) === stamp) {
    log("Fixtures up to date.");
    return { voice };
  }

  await rm(GENERATED_DIR, { recursive: true, force: true });
  await mkdir(FOOTAGE_DIR, { recursive: true });
  await Promise.all(
    EXPECTED_CLIPS.map(async (clip) => {
      await buildClip(clip, voice);
      log(`  built ${clip.file}`);
    }),
  );
  const sdrLuma = await mutedSdrLuma();
  const expected = EXPECTED_CLIPS.map((c) => ({
    ...c,
    ...(TAKE_CLIPS[c.file] ? takeLines(c.file, voice) : Number.isNaN(c.durationSec) ? { durationSec: voice.durationSec } : {}),
    ...(c.hdr ? { sdrLuma } : {}),
  }));
  await writeFile(join(GENERATED_DIR, "expected.json"), `${JSON.stringify({ clips: expected, voice }, null, 2)}\n`);
  await writeFile(stampFile, stamp);
  log(`Fixtures written to ${GENERATED_DIR}`);
  return { voice };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = new Set(process.argv.slice(2));
  await generateFixtures({ force: args.has("--force") || args.has("--voice"), voice: args.has("--voice"), log: console.log });
}
