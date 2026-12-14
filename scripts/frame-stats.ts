/**
 * Dev tool: the per-frame numbers scan measures and then throws away (blur, luma, scene-change score, every 0.5 s),
 * for chosen clips of a scanned folder, as JSON. For tuning picture rules (misfires, lost focus) on real footage.
 * Same decode and HDR conversion as scan. Reads the originals only; writes into --out.
 *
 *   pnpm tsx scripts/frame-stats.ts <manifest.json | work folder | footage folder> --out <dir> [clip id or file name ...]
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildLut, writeCube } from "../packages/core/src/color/lut.ts";
import { analyzeMedia } from "../packages/core/src/media/analyze.ts";
import { probeMedia } from "../packages/core/src/media/probe.ts";
import { resolveManifestPath } from "../packages/core/src/paths.ts";
import { DEFAULT_SCAN_SETTINGS, readManifest } from "../packages/core/src/scan.ts";
import { resolveToolPaths } from "../packages/core/src/tools.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const [where, ...wanted] = positionals;
if (!where || !values.out) throw new Error("usage: frame-stats.ts <footage> --out <dir> [clip ...]");
const manifest = await readManifest(resolveManifestPath(where));
const clips = manifest.clips.filter((c) => !wanted.length || wanted.some((w) => c.id.includes(w) || c.relPath.includes(w)));
const tools = resolveToolPaths();
const s = DEFAULT_SCAN_SETTINGS;
await mkdir(values.out, { recursive: true });
const lutDir = join(values.out, ".luts");

for (const clip of clips) {
  const file = join(manifest.footageDir, clip.relPath);
  const info = await probeMedia(file, tools);
  if (!info.video) continue;
  const t = info.video.colorTransfer;
  const hdr = t === "arib-std-b67" ? "hlg" : t === "smpte2084" ? "pq" : null;
  let lutFile: string | undefined;
  if (hdr) {
    await mkdir(lutDir, { recursive: true });
    lutFile = join(lutDir, `${hdr}_${info.video.colorRange}.cube`);
    await writeCube(lutFile, buildLut({ profileId: hdr, lookId: "none", range: info.video.colorRange, size: 33 }));
  }
  const { frames } = await analyzeMedia(file, tools, {
    hasAudio: false, hasVideo: true, durationSec: info.durationSec, blackPixelThreshold: s.blackPixelThreshold, minBlackSec: 0.5,
    sampleFps: s.videoSampleFps, analysisSize: s.analysisSize, thumbSize: s.thumbSize, lutFile,
  });
  await writeFile(join(values.out, `${clip.id}.json`), `${JSON.stringify({ clipId: clip.id, file: clip.relPath, durationSec: clip.durationSec, hdr, frames })}\n`);
  console.log(`${clip.id}: ${frames.length} frames`);
}
await rm(lutDir, { recursive: true, force: true });
