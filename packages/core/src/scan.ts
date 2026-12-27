import { checkSiftcutHome, defaultWorkDir, rejectLinkedOutput } from "./paths.ts";
import { existsSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { noopProgress, type ProgressHandler } from "./events.ts";
import { analyzeMedia, totalLength } from "./media/analyze.ts";
import { analyzeLevels } from "./media/levels.ts";
import { buildContactSheet, darkStretches, detectScenes, pickSceneFrames, spread, summarizeVision } from "./media/vision.ts";
import { MOTION_FPS, MOTION_SIZE, shakeOf, shakePerSecond } from "./media/shake.ts";
import { readWavMono16 } from "./transcribe/wav.ts";
import { buildLut, writeCube, type SignalRange } from "./color/lut.ts";
import { getProfile } from "./color/profiles.ts";
import { resolveCreationTime } from "./media/creation-time.ts";
import { discoverMedia, makeClipIds, naturalCompare, type DiscoveredFile } from "./media/discover.ts";
import { probeMedia } from "./media/probe.ts";
import { makeCfrProxy } from "./media/proxy.ts";
import { ManifestSchema, type Clip, type Manifest, type RejectReason, type ScanSettings } from "./manifest/schema.ts";
import { resolveToolPaths, type ToolPaths } from "./tools.ts";
import { mapLimit } from "./util/exec.ts";

/**
 * Bump when the analysis itself changes, so cached results are not mixed with new ones.
 * 2: scenes are found before the HDR conversion.
 * 4: nearly black stretches are kept (`measures.video.dark`).
 */
const ANALYSIS_VERSION = 6;

export const DEFAULT_SCAN_SETTINGS: ScanSettings = {
  minClipSec: 1.5,
  silenceThresholdDb: "auto",
  silenceMarginDb: 12,
  silenceThresholdMinDb: -70,
  silenceThresholdMaxDb: -30,
  minSilenceSec: 0.5,
  longSilenceSec: 2.0,
  blackCoverage: 0.9,
  silentCoverage: 0.95,
  blackPixelThreshold: 0.1,
  videoSampleFps: 2,
  analysisSize: 640,
  blurThreshold: 10,
  overexposedLuma: 200,
  underexposedLuma: 40,
  badFrameCoverage: 0.5,
  sceneThreshold: 10,
  minSceneSec: 1,
  // A long take is often one "scene" (a moving camera, the real-footage test): 3 frames hid half a minute of a
  // misfire. Frames come every SEC_PER_SCENE_FRAME (4 s) of a scene, up to this.
  maxFramesPerScene: 12,
  contactSheetColumns: 4,
  contactSheetMaxFrames: 24,
  thumbSize: 320,
};

export interface ScanOptions {
  /** Where manifest.json, audio/ and proxies/ go. Default: see `defaultWorkDir` (SIFTCUT_HOME, else <footageDir>/.siftcut). */
  workDir?: string;
  recursive?: boolean;
  fixVfr?: boolean;
  concurrency?: number;
  settings?: Partial<ScanSettings>;
  tools?: Partial<ToolPaths>;
  /** Reuse results for unchanged files from an existing manifest in workDir. Default true. */
  useCache?: boolean;
  onProgress?: ProgressHandler;
}

export interface ScanResult {
  manifest: Manifest;
  manifestPath: string;
  reused: number;
}

export async function scanFolder(footageDir: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const dir = resolve(footageDir);
  // Before anything else: a mistyped name must not end in a system message, a work folder or a changed manifest.
  if (!existsSync(dir)) throw new Error(`There is no folder ${dir}. Check the spelling, and that its drive is connected. Nothing was written.`);
  if (!opts.workDir) checkSiftcutHome();
  const workDir = resolve(opts.workDir ?? defaultWorkDir(dir));
  const manifestPath = join(workDir, "manifest.json");
  if (opts.concurrency !== undefined && (!Number.isSafeInteger(opts.concurrency) || opts.concurrency < 1))
    throw new Error("--concurrency must be a positive integer.");
  if (dir === workDir || (existsSync(workDir) && realpathSync(dir) === realpathSync(workDir))) throw new Error("Choose a separate --work-dir for the scan, outside the footage files.");
  // Do this before clearing old frames or letting ffmpeg overwrite cache files.
  for (const name of ["frames", "contact", "audio", "luts", "proxies", "manifest.json"]) rejectLinkedOutput(join(workDir, name));
  const settings: ScanSettings = { ...DEFAULT_SCAN_SETTINGS, ...opts.settings };
  const tools = resolveToolPaths(opts.tools);
  const emit = opts.onProgress ?? noopProgress;
  const warnings: Manifest["warnings"] = [];

  emit({ type: "stage", stage: "discover", message: dir });
  const files = await discoverMedia(dir, { recursive: opts.recursive });
  if (!files.length) throw new Error(`No video files found in ${dir}. The scan list and cut plan are unchanged. ${opts.recursive ? "Check the footage folder." : "Use --recursive to include subfolders."}`);
  await mkdir(join(workDir, "audio"), { recursive: true });
  await mkdir(join(workDir, "contact"), { recursive: true });
  if (opts.fixVfr) await mkdir(join(workDir, "proxies"), { recursive: true });
  const ids = makeClipIds(files.map((f) => f.relPath));

  // A new analysis does not change what was said: transcripts of unchanged files stay linked (REPORT-3 §2.1); transcribe
  // still checks each one before it reuses it.
  const earlier = existsSync(manifestPath) ? await readManifest(manifestPath).catch(() => null) : null;
  const cache = new Map(earlier?.clips.map((c) => [c.file, c]));
  const reuse = opts.useCache !== false && earlier?.analysisVersion === ANALYSIS_VERSION && JSON.stringify(earlier.settings) === JSON.stringify(settings);
  let reused = 0;
  let done = 0;
  emit({ type: "stage", stage: "analyze", message: `${files.length} clips` });

  // One HDR → Rec.709 LUT per (profile, range), shared by every clip that needs it.
  const luts = new Map<string, Promise<string>>();
  /** Errors of making that LUT: not one clip's fault, so they stop the scan (below). */
  const lutErrors = new WeakSet<object>();
  const lutFor = (profile: HdrProfile, range: SignalRange) => {
    const key = `${profile}_${range}`;
    if (!luts.has(key)) {
      luts.set(key, (async () => {
        const file = join(workDir, "luts", `measure_${key}.cube`);
        await mkdir(dirname(file), { recursive: true });
        rejectLinkedOutput(file);
        await writeCube(file, buildLut({ profileId: profile, lookId: "none", range, size: 33 }));
        return file;
      })().catch((e: Error) => {
        lutErrors.add(e);
        throw e;
      }));
    }
    return luts.get(key)!;
  };

  const results = await mapLimit(files, opts.concurrency ?? Math.max(1, Math.min(4, Math.floor(cpus().length / 2))), async (f, i) => {
    const id = ids[i]!;
    const old = cache.get(f.path);
    const cached = reuse && reusable(old, f, id, workDir, !!opts.fixVfr);
    let clip: Clip | null;
    if (cached) {
      reused++;
      clip = cached;
    } else {
      rejectLinkedOutput(join(workDir, "audio", `${id}.wav`));
      rejectLinkedOutput(join(workDir, "contact", `${id}.jpg`));
      if (opts.fixVfr) rejectLinkedOutput(join(workDir, "proxies", `${id}_cfr.mp4`));
      clip = await scanOne(f, id, { workDir, settings, tools, fixVfr: !!opts.fixVfr, lutFor }).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT" && e.syscall?.startsWith("spawn "))
          throw new Error(`Cannot start ${e.path}. Run \`siftcut doctor\` and install the missing tool.`);
        // Not this clip's fault: left as a warning, every HDR clip would quietly be missing from the manifest.
        if (lutErrors.has(e) || e.code === "ENOSPC" || /^Refusing to overwrite linked path/.test(e.message)) throw e;
        warnings.push({ code: "probe_failed", message: e.message.split("\n")[0] ?? e.message, clip: f.relPath });
        emit({ type: "warning", code: "probe_failed", message: e.message, item: f.relPath });
        return null;
      });
    }
    if (clip && !clip.transcript && old?.sizeBytes === f.sizeBytes && old.mtimeMs === f.mtimeMs && old.transcript && existsSync(join(workDir, old.transcript)))
      clip.transcript = old.transcript;
    if (clip?.flags.vfr && !clip.proxy) {
      const msg = `Variable frame rate (${clip.video?.vfrEvidence.join("; ")}). Re-run with --fix-vfr to make a CFR proxy.`;
      warnings.push({ code: "vfr", message: msg, clip: f.relPath });
      emit({ type: "warning", code: "vfr", message: msg, item: f.relPath });
    }
    emit({ type: "progress", stage: "analyze", done: ++done, total: files.length, item: f.relPath });
    return clip;
  });

  const manifest: Manifest = ManifestSchema.parse({
    schema: "siftcut.manifest",
    version: 1,
    analysisVersion: ANALYSIS_VERSION,
    createdAt: new Date().toISOString(),
    footageDir: dir,
    settings,
    clips: results.filter((c): c is Clip => c !== null),
    warnings: warnings.sort((a, b) => naturalCompare(a.clip ?? "", b.clip ?? "") || a.code.localeCompare(b.code)),
  });
  if (!manifest.clips.length) throw new Error(`No readable clips in ${dir}. ${warnings[0]?.message ?? "Check the video files and run siftcut doctor."}`);
  // Beside the old one, then renamed over it: a scan that stops while writing must not leave half a manifest
  // (the old one holds the links to transcripts).
  const staged = `${manifestPath}.${randomUUID()}.tmp`;
  const file = await open(staged, "wx");
  try {
    try { await file.writeFile(`${JSON.stringify(manifest, null, 2)}\n`); } finally { await file.close(); }
    await rename(staged, manifestPath);
  } catch (error) {
    await rm(staged, { force: true }).catch(() => {});
    throw error;
  }
  emit({ type: "stage", stage: "done", message: manifestPath });
  return { manifest, manifestPath, reused };
}

async function scanOne(
  f: DiscoveredFile,
  id: string,
  ctx: { workDir: string; settings: ScanSettings; tools: ToolPaths; fixVfr: boolean; lutFor: (p: HdrProfile, r: SignalRange) => Promise<string> },
): Promise<Clip> {
  const { settings: s, tools, workDir } = ctx;
  const info = await probeMedia(f.path, tools);
  const durationSec = Number.isFinite(info.durationSec) ? info.durationSec : 0;
  const wavAbs = info.audio ? join(workDir, "audio", `${id}.wav`) : null;
  const framesDir = join(workDir, "frames", id);
  const thumbDir = join(framesDir, ".all");
  await rm(framesDir, { recursive: true, force: true });
  if (info.video) await mkdir(thumbDir, { recursive: true });

  const hdr = hdrProfile(info.video?.colorTransfer ?? null);
  const lutFile = hdr && info.video ? await ctx.lutFor(hdr, info.video.colorRange) : undefined;

  const { blackSegments, frames } = await analyzeMedia(f.path, tools, {
    wavPath: wavAbs ?? undefined,
    hasAudio: !!info.audio,
    hasVideo: !!info.video,
    durationSec,
    blackPixelThreshold: s.blackPixelThreshold,
    minBlackSec: Math.min(0.5, Math.max(0.1, durationSec / 2)),
    sampleFps: s.videoSampleFps,
    analysisSize: s.analysisSize,
    thumbDir: info.video ? thumbDir : undefined,
    thumbSize: s.thumbSize,
    lutFile,
    motionFile: info.video ? join(framesDir, ".motion.raw") : undefined,
  });
  const shake = info.video ? shakePerSecond(await readFile(join(framesDir, ".motion.raw")).catch(() => new Uint8Array()), MOTION_FPS, MOTION_SIZE, shownAspect(info.video)) : [];
  await rm(join(framesDir, ".motion.raw"), { force: true });

  // Audio: silence threshold from this clip's own noise floor.
  const wav = wavAbs ? await readWavMono16(wavAbs) : null;
  const levels = wav ? analyzeLevels(wav.samples, wav.sampleRate, durationSec, s) : null;
  const silences = levels?.silences ?? [];

  // Picture: blur/exposure summary, scenes, representative frames, contact sheet.
  const vision = info.video ? { ...summarizeVision(frames, s), dark: darkStretches(frames, durationSec), shake, toneMappedFrom: hdr, toneMapMethod: hdr && hdrMethod(hdr) } : null;
  const scenes: Clip["scenes"] = [];
  let contactSheet: Clip["contactSheet"] = null;
  if (info.video && frames.length) {
    for (const scene of detectScenes(frames, durationSec, s.sceneThreshold, s.minSceneSec)) {
      const picks = pickSceneFrames(frames, scene, s.maxFramesPerScene);
      const kept = [];
      for (const p of picks) {
        const out = join(framesDir, `t${String(Math.round(p.time * 1000)).padStart(8, "0")}.jpg`);
        await rename(join(thumbDir, `${String(p.index).padStart(6, "0")}.jpg`), out);
        kept.push({ time: Math.round(p.time * 1000) / 1000, file: relative(workDir, out) });
      }
      scenes.push({ ...scene, frames: kept, shake: shakeOf(shake, scene.start, scene.end) });
    }
    const tiles = spread(scenes.flatMap((sc) => sc.frames), s.contactSheetMaxFrames);
    if (tiles.length) {
      const sheet = join(workDir, "contact", `${id}.jpg`);
      await buildContactSheet(tiles.map((t) => join(workDir, t.file)), sheet, s.contactSheetColumns, join(framesDir, ".sheet"), tools);
      contactSheet = { file: relative(workDir, sheet), columns: Math.min(s.contactSheetColumns, tiles.length), times: tiles.map((t) => t.time) };
    }
  }
  await rm(thumbDir, { recursive: true, force: true });

  let proxy: Clip["proxy"] = null;
  if (ctx.fixVfr && info.video?.vfr) {
    const out = join(workDir, "proxies", `${id}_cfr.mp4`);
    await makeCfrProxy(f.path, out, info.video.nominalFps, tools);
    proxy = { file: relative(workDir, out), fps: info.video.nominalFps };
  }

  const dur = durationSec || 1;
  const flags: Clip["flags"] = {
    misfire: durationSec < s.minClipSec,
    black: !!info.video && totalLength(blackSegments) / dur >= s.blackCoverage,
    longSilence: silences.some((x) => x.end - x.start >= s.longSilenceSec),
    mostlySilent: !!info.audio && totalLength(silences) / dur >= s.silentCoverage,
    noAudio: !info.audio,
    vfr: !!info.video?.vfr,
    blurry: !!vision && vision.blurryRatio >= s.badFrameCoverage,
    overexposed: !!vision && vision.overexposedRatio >= s.badFrameCoverage,
    underexposed: !!vision && vision.underexposedRatio >= s.badFrameCoverage,
  };
  const rejectReasons: RejectReason[] = [];
  if (!info.video) rejectReasons.push("no_video");
  if (flags.misfire) rejectReasons.push("misfire");
  if (flags.black) rejectReasons.push("black");
  // Silent footage is kept: it may be B-roll. `mostlySilent`, `blurry` and the exposure flags are only hints for later steps.

  const v = info.video;
  return {
    id,
    file: f.path,
    relPath: f.relPath,
    sizeBytes: f.sizeBytes,
    mtimeMs: f.mtimeMs,
    durationSec: Math.round(durationSec * 1e6) / 1e6,
    container: info.formatName,
    video: v && {
      codec: v.codec, width: v.width, height: v.height, rFrameRate: v.rFrameRate, avgFrameRate: v.avgFrameRate,
      nominalFps: v.nominalFps, vfr: v.vfr, vfrEvidence: v.vfrEvidence, timecode: v.timecode, rotation: v.rotation,
    },
    audio: info.audio && { codec: info.audio.codec, sampleRate: info.audio.sampleRate, channels: info.audio.channels },
    creationTime: resolveCreationTime(info.formatTags, [v?.tags, info.audio?.tags], { mtimeMs: f.mtimeMs }),
    audioWav: wavAbs ? relative(workDir, wavAbs) : null,
    proxy,
    transcript: null,
    silences,
    blackSegments,
    quality: {
      sharpness: vision && vision.blurMedian !== null ? round3(1 - vision.blurryRatio) : null,
      exposure: vision && vision.lumaMedian !== null ? round3(1 - vision.overexposedRatio - vision.underexposedRatio) : null,
      audio: levels?.quality ?? null,
    },
    measures: {
      video: vision,
      audio: levels && { noiseFloorDb: levels.noiseFloorDb, loudDb: levels.loudDb, silenceThresholdDb: levels.silenceThresholdDb },
    },
    scenes,
    contactSheet,
    flags,
    status: rejectReasons.length ? "rejected" : "candidate",
    rejectReasons,
  };
}

function reusable(c: Clip | undefined, f: DiscoveredFile, id: string, workDir: string, fixVfr: boolean): Clip | null {
  if (!c || c.id !== id || c.sizeBytes !== f.sizeBytes || c.mtimeMs !== f.mtimeMs) return null;
  if (c.audioWav && !existsSync(join(workDir, c.audioWav))) return null;
  const v = c.measures.video;
  if (v?.toneMappedFrom && v.toneMapMethod !== hdrMethod(v.toneMappedFrom)) return null;
  if (c.contactSheet && !existsSync(join(workDir, c.contactSheet.file))) return null;
  if (c.proxy && !existsSync(join(workDir, c.proxy.file))) return null;
  if (fixVfr && c.flags.vfr && !c.proxy) return null;
  return c;
}

/** Load and validate a manifest from disk. */
export async function readManifest(path: string): Promise<Manifest> {
  return ManifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

type HdrProfile = "hlg" | "pq";
/** Conversion used for measuring; the same as `color` uses for that profile. */
const hdrMethod = (profile: HdrProfile) => getProfile(profile).hdr ?? null;
/** HDR footage is measured after conversion to Rec.709 (same curves as `color`), so SDR thresholds apply. */
const hdrProfile = (transfer: string | null): HdrProfile | null =>
  transfer === "arib-std-b67" ? "hlg" : transfer === "smpte2084" ? "pq" : null;

export const manifestDir = (manifestPath: string) => dirname(resolve(manifestPath));

/** Height / width of the picture as shown (after the rotation the camera recorded). */
function shownAspect(v: { width: number; height: number; rotation: number }): number {
  const quarter = Math.abs(Math.round(v.rotation / 90)) % 2 === 1;
  return v.width && v.height ? (quarter ? v.width / v.height : v.height / v.width) : 1;
}
