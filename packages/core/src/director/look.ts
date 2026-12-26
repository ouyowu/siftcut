import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildContactSheet } from "../media/vision.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { hardwareDecode, resolveToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";

/**
 * The stretches a director means to use, before the cut is saved. A contact sheet has at most 24 tiles, so in a clip of
 * five minutes one stands for a quarter of a minute, and what lies in the five seconds chosen between two of them (a
 * hand over the lens, the turtle already gone) was first seen after the export.
 */
export const LOOK_TILES = 4;
const LOOK_ROWS = 10;
export const LOOK_MAX = 40;
/** Pictures taken from the footage at a time. */
const AT_ONCE = 4;

export interface Stretch {
  clipId: string;
  start: number;
  end: number;
}

/** LOOK_TILES pictures of each stretch, from its first frame to its last, one stretch a row, LOOK_ROWS rows a JPEG. */
export async function lookAt(manifestPath: string, stretches: readonly Stretch[]): Promise<{ rows: (Stretch & { times: number[] })[]; sheets: Buffer[] }> {
  const manifest = await readManifest(manifestPath);
  const tools = resolveToolPaths();
  const decode = await hardwareDecode(tools);
  const rows = stretches.map(({ clipId, start, end }) => {
    const clip = manifest.clips.find((c) => c.id === clipId);
    if (!clip) throw new Error(`no clip "${clipId}"`);
    if (end <= start || end > clip.durationSec + 0.0015) throw new Error(`${start}–${end} is not a range within ${clipId} (0–${clip.durationSec})`);
    const last = Math.max(start, Math.min(end, clip.durationSec) - 0.1);
    return { clipId, start, end, file: clip.file, times: Array.from({ length: LOOK_TILES }, (_, i) => Math.round((start + ((last - start) * i) / (LOOK_TILES - 1)) * 100) / 100) };
  });
  const dir = await mkdtemp(join(manifestDir(manifestPath), ".look-"));
  try {
    const shots = rows.flatMap((r) => r.times.map((time) => ({ file: r.file, time })));
    const pictures = shots.map((_, i) => join(dir, `${String(i).padStart(4, "0")}.jpg`));
    let next = 0;
    const take = async () => {
      for (let i = next++; i < shots.length; i = next++)
        await run(tools.ffmpeg, ["-hide_banner", "-nostats", "-v", "error", "-y", ...decode, "-ss", String(shots[i]!.time), "-i", shots[i]!.file, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=320:-2,format=yuvj420p", "-q:v", "4", pictures[i]!]);
    };
    await Promise.all(Array.from({ length: AT_ONCE }, take));
    // A file's sound often ends a few frames after its picture: then the last tile is the one before it again.
    const seen: string[] = [];
    pictures.forEach((p, i) => seen.push(existsSync(p) || i % LOOK_TILES === 0 ? p : seen[i - 1]!));
    const sheets: Buffer[] = [];
    for (let i = 0; i < seen.length; i += LOOK_ROWS * LOOK_TILES) {
      const out = join(dir, "sheet.jpg");
      await buildContactSheet(seen.slice(i, i + LOOK_ROWS * LOOK_TILES), out, LOOK_TILES, join(dir, "tiles"), tools, { width: 320, height: 180 });
      sheets.push(await readFile(out));
    }
    return { rows: rows.map(({ file: _file, ...r }) => r), sheets };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
