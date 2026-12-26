import { rejectLinkedOutput } from "../paths.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { CONTENT_FILE, readContent } from "../content/index.ts";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { CUT_PLAN_FILE, readCutPlan } from "../plan/index.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import { buildLut, readCube, writeCube } from "./lut.ts";
import { getProfile } from "./profiles.ts";
import { COLOR_PLAN_FILE, readColorPlan, type ColorClip, type ColorPlan } from "./index.ts";

/**
 * `siftcut color balance` (M7): shots from different cameras, times of day and settings, brought close to each other
 * before one look goes on. Each shot is measured after its conversion to Rec.709 (as the preview shows it), in linear
 * light, on SAMPLES small frames:
 * - exposure: the median luminance of pixels that are neither clipped nor black;
 * - colour: the gray-world average of low-saturation pixels (OpenCV's GrayworldWB rule: saturation = (max - min) / max
 *   below SATURATION), as the ratios red/green and blue/green.
 * Each shot then moves part of the way towards the film's median, not towards neutral, so the film keeps its overall
 * warmth: colour by COLOUR_STRENGTH, at most MAX_COLOUR per channel (casts between cameras are rarely wanted); exposure
 * only halfway and at most MAX_STOP, because a sunny beach is meant to stay brighter than a café. Night shots are never brightened and
 * sunsets keep their colour (tags from `siftcut tag`). Originals are never changed: the gains go into each shot's LUT.
 */
export const BALANCE_FILE = "balance.json";
const SAMPLES = 3;
const SATURATION = 0.4;
const COLOUR_STRENGTH = 0.7;
const EXPOSURE_STRENGTH = 0.5;
const MAX_STOP = 2 / 3;
const MAX_COLOUR = 0.3;
/** Below this share of usable low-saturation pixels the colour is not judged. */
const MIN_NEUTRAL = 0.05;
const W = 96;
const H = 54;

export const BalanceSchema = z.object({
  schema: z.literal("siftcut.balance"),
  version: z.literal(1),
  /** The film's medians the shots were moved towards. */
  target: z.object({ luminance: z.number(), red: z.number(), blue: z.number() }),
  clips: z.array(
    z.object({
      clipId: z.string(),
      measured: z.object({ luminance: z.number(), red: z.number().nullable(), blue: z.number().nullable() }),
      /** Linear red, green and blue gains for the shot's LUT. */
      gains: z.tuple([z.number(), z.number(), z.number()]),
      why: z.string(),
    }),
  ),
});
export type Balance = z.infer<typeof BalanceSchema>;

export interface ShotStats {
  /** Median linear luminance of usable pixels. */
  luminance: number;
  /** Gray-world red/green and blue/green, or null when too few pixels are near grey. */
  red: number | null;
  blue: number | null;
}

/** Statistics of 8-bit RGB pixels (Rec.709 display values, 2.4 gamma). */
export function shotStats(rgb: Uint8Array): ShotStats {
  const lum: number[] = [];
  let [r, g, b, neutral] = [0, 0, 0, 0];
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const [R, G, B] = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
    const max = Math.max(R, G, B);
    const min = Math.min(R, G, B);
    if (max >= 250 || max <= 5) continue; // clipped or black
    const [lr, lg, lb] = [(R / 255) ** 2.4, (G / 255) ** 2.4, (B / 255) ** 2.4];
    lum.push(0.2126 * lr + 0.7152 * lg + 0.0722 * lb);
    if ((max - min) / max < SATURATION) {
      r += lr;
      g += lg;
      b += lb;
      neutral++;
    }
  }
  lum.sort((x, y) => x - y);
  const enough = lum.length > 0 && neutral >= MIN_NEUTRAL * lum.length && g > 0;
  return { luminance: lum[lum.length >> 1] ?? 0, red: enough ? r / g : null, blue: enough ? b / g : null };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1] ?? 1;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** The gains that move each shot part of the way towards the film's medians. */
export function balanceShots(shots: { clipId: string; stats: ShotStats; night?: boolean; sunset?: boolean }[]): Balance {
  const usable = shots.filter((s) => s.stats.luminance > 0);
  const target = {
    luminance: median(usable.map((s) => s.stats.luminance)),
    red: median(usable.flatMap((s) => (s.stats.red === null ? [] : [s.stats.red]))),
    blue: median(usable.flatMap((s) => (s.stats.blue === null ? [] : [s.stats.blue]))),
  };
  const clips = shots.map(({ clipId, stats, night, sunset }) => {
    const why: string[] = [];
    let exposure = stats.luminance > 0 ? clamp((target.luminance / stats.luminance) ** EXPOSURE_STRENGTH, 2 ** -MAX_STOP, 2 ** MAX_STOP) : 1;
    if (night && exposure > 1) {
      exposure = 1;
      why.push("night: not brightened");
    } else if (Math.abs(Math.log2(exposure)) >= 0.1) why.push(`${exposure > 1 ? "+" : ""}${Math.log2(exposure).toFixed(2)} stop`);
    let [wr, wb] = [1, 1];
    if (sunset) why.push("sunset: colour kept");
    else if (stats.red !== null && stats.blue !== null) {
      wr = clamp((target.red / stats.red) ** COLOUR_STRENGTH, 1 - MAX_COLOUR, 1 + MAX_COLOUR);
      wb = clamp((target.blue / stats.blue) ** COLOUR_STRENGTH, 1 - MAX_COLOUR, 1 + MAX_COLOUR);
      if (Math.abs(wr - 1) >= 0.03 || Math.abs(wb - 1) >= 0.03) why.push(wb < wr ? "warmer" : "cooler");
    } else why.push("colour not judged: too little near grey");
    // Colour gains keep the luminance; exposure alone changes it.
    const keep = 1 / (0.2126 * wr + 0.7152 + 0.0722 * wb);
    const gains = [wr * keep * exposure, keep * exposure, wb * keep * exposure].map(r3) as [number, number, number];
    return { clipId, measured: { luminance: r3(stats.luminance), red: stats.red === null ? null : r3(stats.red), blue: stats.blue === null ? null : r3(stats.blue) }, gains, why: why.join(", ") || "already close" };
  });
  return { schema: "siftcut.balance", version: 1, target: { luminance: r3(target.luminance), red: r3(target.red), blue: r3(target.blue) }, clips };
}

/** The conversion LUT a clip is measured through (look none), or null for Rec.709 footage. */
async function conversionLut(c: ColorClip | undefined, plan: ColorPlan, workDir: string, dir: string): Promise<string | null> {
  if (!c?.profile) return null;
  const profile = getProfile(c.profile);
  if (profile.support === "none") return null;
  const official = plan.officialLuts[profile.id];
  if (profile.support === "official-lut" && !official) return null;
  const officialLut = official && profile.support === "official-lut" ? await readCube(isAbsolute(official) ? official : resolve(workDir, official)) : undefined;
  const path = join(dir, `${c.profile}_${c.range}.cube`);
  if (!existsSync(path)) await writeCube(path, buildLut({ profileId: profile.id, lookId: "none", range: c.range, size: 33, officialLut }));
  return path;
}

export interface BalanceOptions {
  tools?: Partial<ToolPaths>;
  onProgress?: ProgressHandler;
}

/**
 * Measures the shots the cut uses (every candidate clip without a cut_plan.json) and writes balance.json. Needs
 * color.json (`siftcut color detect`), so log and HDR footage is measured as it will look.
 */
export async function balanceColor(manifestPath: string, o: BalanceOptions = {}): Promise<{ balance: Balance; path: string; luts: string[] }> {
  const tools = resolveToolPaths(o.tools);
  const emit = o.onProgress ?? noopProgress;
  const workDir = manifestDir(manifestPath);
  if (!existsSync(join(workDir, COLOR_PLAN_FILE))) throw new Error("No color.json: run `siftcut color detect` first, so log and HDR clips are measured as they will look.");
  const path = join(workDir, BALANCE_FILE);
  const lutDir = join(workDir, "color", "luts", "balanced");
  for (const target of [path, join(workDir, "color"), join(workDir, "color", "luts"), lutDir]) rejectLinkedOutput(target);
  const manifest = await readManifest(manifestPath);
  const color = await readColorPlan(join(workDir, COLOR_PLAN_FILE));
  const plan = existsSync(join(workDir, CUT_PLAN_FILE)) ? await readCutPlan(join(workDir, CUT_PLAN_FILE)) : null;
  const content = existsSync(join(workDir, CONTENT_FILE)) ? await readContent(join(workDir, CONTENT_FILE)) : null;
  // Where to look: the middles of the parts the cut uses, else spread over the clip.
  const times = new Map<string, number[]>();
  if (plan) for (const s of plan.segments) times.set(s.clipId, [...(times.get(s.clipId) ?? []), (s.start + s.end) / 2]);
  else for (const c of manifest.clips) if (c.status === "candidate" && c.video) times.set(c.id, Array.from({ length: SAMPLES }, (_, k) => (c.durationSec * (k + 1)) / (SAMPLES + 1)));
  const dir = await mkdtemp(join(workDir, "balance-"));
  try {
    const shots: Parameters<typeof balanceShots>[0] = [];
    let done = 0;
    emit({ type: "stage", stage: "balance", message: `${times.size} clips` });
    for (const [clipId, at] of times) {
      const clip = manifest.clips.find((c) => c.id === clipId)!;
      const lut = await conversionLut(color.clips.find((c) => c.clipId === clipId), color, workDir, dir);
      const pixels: Uint8Array[] = [];
      for (const t of spread(at, SAMPLES)) {
        const out = join(dir, "frame.rgb");
        const vf = [`scale=${W}:${H}`, ...(lut ? [`lut3d=file=${lut.split("/").pop()}`] : []), "format=rgb24"].join(",");
        await run(tools.ffmpeg, ["-nostdin", "-v", "error", "-y", "-ss", t.toFixed(3), "-i", clip.file, "-frames:v", "1", "-vf", vf, "-f", "rawvideo", out], { cwd: dir });
        pixels.push(new Uint8Array(await readFile(out)));
      }
      const all = new Uint8Array(pixels.reduce((n, p) => n + p.length, 0));
      pixels.reduce((at, p) => (all.set(p, at), at + p.length), 0);
      const tags = (content?.clips.find((c) => c.clipId === clipId)?.frames ?? []).map((f) => f.tags[0]?.id);
      const share = (id: string) => tags.filter((x) => x === id).length / Math.max(1, tags.length);
      shots.push({ clipId, stats: shotStats(all), night: share("night") >= 0.5, sunset: share("sunset") >= 0.5 });
      emit({ type: "progress", stage: "balance", done: ++done, total: times.size, item: clip.relPath });
    }
    const balance = BalanceSchema.parse(balanceShots(shots));
    await writeFile(path, `${JSON.stringify(balance, null, 2)}\n`);
    // For the editor: one LUT per shot, its conversion, balance and the chosen look (33 points: 65 would be ~8 MB each).
    await mkdir(lutDir, { recursive: true });
    const luts: string[] = [];
    for (const b of balance.clips) {
      const c = color.clips.find((x) => x.clipId === b.clipId);
      const profile = getProfile(c?.profile ?? "rec709");
      const official = color.officialLuts[profile.id];
      if (profile.support === "official-lut" && !official) continue;
      const officialLut = official && profile.support === "official-lut" ? await readCube(isAbsolute(official) ? official : resolve(workDir, official)) : undefined;
      const file = join(lutDir, `${b.clipId.replace(/[^\w.-]/g, "_")}_${color.look}.cube`);
      rejectLinkedOutput(file);
      await writeCube(file, buildLut({ profileId: profile.id, lookId: color.look, range: c?.range ?? "legal", size: 33, officialLut, balance: b.gains }));
      luts.push(file);
    }
    return { balance, path, luts };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** At most n of the times, spread out. */
function spread(xs: number[], n: number): number[] {
  const sorted = [...xs].sort((a, b) => a - b);
  if (sorted.length <= n) return sorted;
  return Array.from({ length: n }, (_, k) => sorted[Math.round((k * (sorted.length - 1)) / (n - 1))]!);
}

export async function readBalance(path: string): Promise<Balance> {
  return BalanceSchema.parse(JSON.parse(await readFile(path, "utf8")));
}
