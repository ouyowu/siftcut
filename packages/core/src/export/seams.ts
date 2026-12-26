import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { buildContactSheet } from "../media/vision.ts";
import { framesToSeconds, toNumber } from "../time/rational.ts";
import type { ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import type { Timeline } from "./timeline.ts";

/**
 * Every cut of the finished preview, looked at frame by frame: a picture of each seam (frames SEAM_FRAMES around it)
 * and what the plan says about it. FredTalk's delivery check ("after the 1080p preview, put every 4 frames around each
 * seam on one image and look at it", fred-remotion-output) and video-use's render → look → fix loop, applied to the
 * cut SiftCut renders: a picture that holds up on one contact sheet can still jump at the cut. The director looks
 * (get_seams), fixes, exports again.
 *
 * Marked from the plan, never guessed from pixels: a jump cut (one clip on both sides) and a stretch of a clip used
 * twice (every shot once: FredTalk's finance cuts, REPORT-1's 23 jump cuts).
 */
export const SEAM_DIR = "seams";
export const SEAM_FILE = "seams.json";
/** Frames shown per seam, relative to the cut's first frame: two before it, two after. */
export const SEAM_FRAMES = [-5, -1, 0, 4] as const;
const PER_SHEET = 10;
/** A reused stretch shorter than this is the overlap of a dissolve or a rounding, not a shot shown twice. */
const REUSED_SEC = 0.5;

export const SeamSchema = z.object({
  /** 1-based, in cut order. */
  n: z.number().int().positive(),
  /** Seconds into the cut. */
  at: z.number(),
  from: z.object({ clipId: z.string(), end: z.number() }),
  to: z.object({ clipId: z.string(), start: z.number() }),
  dissolve: z.boolean(),
  flags: z.array(z.enum(["jump_cut", "reused"])),
  /** The sheet (in SEAM_DIR) that shows it; null when there is no preview. */
  sheet: z.string().nullable(),
});
export type Seam = z.infer<typeof SeamSchema>;
export const SeamsSchema = z.object({ frames: z.array(z.number()), seams: z.array(SeamSchema) });

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** The cuts of the main track, with what the plan says about each. */
export function seamList(t: Timeline): Seam[] {
  const sec = (f: bigint, fps = t.fps) => toNumber(framesToSeconds(f, fps));
  const span = (i: number) => {
    const p = t.pieces[i]!;
    const start = sec(p.sourceFrame, p.media.fps);
    return { clipId: p.media.clipId, start, end: start + sec(p.duration) };
  };
  return t.pieces.slice(1).map((p, k) => {
    const [a, b] = [span(k), span(k + 1)];
    const before = Array.from({ length: k + 1 }, (_, i) => span(i));
    const reused = before.some((s) => s.clipId === b.clipId && Math.min(s.end, b.end) - Math.max(s.start, b.start) >= REUSED_SEC);
    const flags = [...(a.clipId === b.clipId ? ["jump_cut" as const] : []), ...(reused ? ["reused" as const] : [])];
    return { n: k + 1, at: r3(sec(p.offset)), from: { clipId: a.clipId, end: r3(a.end) }, to: { clipId: b.clipId, start: r3(b.start) }, dissolve: p.dissolveIn > 0n, flags, sheet: null };
  });
}

/** Frames per ffmpeg select expression. */
const SELECT_BATCH = 40;

/**
 * Frames of a video by number (ascending, no repeats), `width` wide, as JPEGs in `dir`: their paths in the same order,
 * "" for those of a batch that did not come out whole (a frame past the end would shift every later one: no picture
 * rather than a wrong one). select writes the chosen frames in order. In batches: ffmpeg 9.1 failed on one expression
 * for 70 cuts (280 frames; REPORT-4, Chiang Mai trail shops), 6.1 did not.
 */
export async function grabFrames(video: string, wanted: readonly number[], dir: string, tools: Pick<ToolPaths, "ffmpeg">, width = 240): Promise<string[]> {
  const files: string[] = [];
  for (let b = 0; b < wanted.length; b += SELECT_BATCH) {
    const batch = wanted.slice(b, b + SELECT_BATCH);
    const out = join(dir, String(b));
    await mkdir(out, { recursive: true });
    await run(tools.ffmpeg, [
      "-hide_banner", "-nostats", "-v", "error", "-y", "-i", video,
      "-vf", `select='${batch.map((f) => `eq(n\\,${f})`).join("+")}',scale=${width}:-2`, "-fps_mode", "passthrough", "-q:v", "4", join(out.replaceAll("%", "%%"), "%05d.jpg"),
    ]);
    const got = (await readdir(out)).sort();
    files.push(...(got.length === batch.length ? got.map((f) => join(out, f)) : batch.map(() => "")));
  }
  return files;
}

/**
 * Pictures of every seam from the rendered preview (as the viewer sees it: colour, dissolves, B-roll), one row per
 * seam, PER_SHEET rows a sheet; writes them and seams.json into `dir`.
 */
export async function writeSeams(preview: string | null, t: Timeline, dir: string, tools: Pick<ToolPaths, "ffmpeg">): Promise<Seam[]> {
  await mkdir(dir, { recursive: true });
  // Remove only our generated files, leaving notes and other exports alone.
  const old = (await readdir(dir, { withFileTypes: true })).filter(({ name }) => name === SEAM_FILE || /^seams-\d+\.jpg$/.test(name));
  for (const entry of old) if (entry.isDirectory()) throw new Error(`Move the folder ${join(dir, entry.name)} aside before exporting.`);
  for (const entry of old) await rm(join(dir, entry.name));
  const seams = t.duration > 0n ? seamList(t) : [];
  if (preview && seams.length) {
    const last = Number(t.duration) - 1;
    const cuts = t.pieces.slice(1).map((p) => Number(p.offset));
    const wanted = [...new Set(cuts.flatMap((c) => SEAM_FRAMES.map((d) => Math.min(last, Math.max(0, c + d)))))].sort((a, b) => a - b);
    const frames = await mkdtemp(join(dir, ".frames-"));
    try {
      const files = await grabFrames(preview, wanted, frames, tools);
      const fileOf = new Map(wanted.map((f, i) => [f, files[i] || null]));
      for (let i = 0; i < seams.length; i += PER_SHEET) {
        const name = `seams-${i / PER_SHEET + 1}.jpg`;
        const tiles = cuts.slice(i, i + PER_SHEET).flatMap((c) => SEAM_FRAMES.map((d) => fileOf.get(Math.min(last, Math.max(0, c + d)))));
        if (tiles.some((f) => !f)) continue;
        await buildContactSheet(tiles as string[], join(dir, name), SEAM_FRAMES.length, join(frames, ".tiles"), tools, { width: 240, height: 134 });
        for (const s of seams.slice(i, i + PER_SHEET)) s.sheet = name;
      }
    } finally {
      await rm(frames, { recursive: true, force: true });
    }
  }
  await writeFile(join(dir, SEAM_FILE), `${JSON.stringify({ frames: [...SEAM_FRAMES], seams }, null, 2)}\n`);
  return seams;
}

export async function readSeams(dir: string): Promise<z.infer<typeof SeamsSchema> | null> {
  const file = join(dir, SEAM_FILE);
  return existsSync(file) ? SeamsSchema.parse(JSON.parse(await readFile(file, "utf8"))) : null;
}

/** The decisions.md section: where the seam pictures are and which cuts the plan marks. */
export function seamSection(seams: Seam[], name: (clipId: string) => string, clock: (sec: number) => string): string[] {
  if (!seams.length) return [];
  const marked = seams.filter((s) => s.flags.length);
  const sheets = [...new Set(seams.flatMap((s) => (s.sheet ? [s.sheet] : [])))];
  const label = { jump_cut: "jump cut: the same clip on both sides", reused: "this stretch of the clip is already in the cut" };
  return [
    "## Seams",
    "",
    sheets.length
      ? `Every cut of preview.mp4, one row each, ${PER_SHEET} to a sheet: frames ${SEAM_FRAMES.join(", ")} from the cut (\`${SEAM_DIR}/${sheets[0]}\`${sheets.length > 1 ? ` to \`${sheets.at(-1)}\`` : ""}). Look for jumps in colour, exposure, framing or movement.`
      : "No seam pictures are available. Export with a preview and check that the frames can be read.",
    "",
    ...(marked.length
      ? ["| Cut | In the cut | From → to | Look at |", "|---|---|---|---|", ...marked.map((s) => `| ${s.n} | ${clock(s.at)} | ${name(s.from.clipId)} → ${name(s.to.clipId)} ${clock(s.to.start)} | ${s.flags.map((f) => label[f]).join("; ")} |`), ""]
      : ["No jump cuts, and no stretch of a clip is used twice.", ""]),
  ];
}
