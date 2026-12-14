/**
 * Compares SiftCut's HLG conversions with a finished film over every HLG shot in its Concat edit project.
 * hdr-compare.ts looks closely at a few frames; this gives averages. Run both again after changing the conversion.
 *
 *   npx tsx scripts/hdr-compare-film.ts --project <concat.json> --film <film> --out <dir>
 *
 * Takes one moment per shot with no title or subtitle on screen. Timeline positions can be a frame off, so it uses
 * the source frame whose edges match the film best, and leaves out shots where none matches well.
 * Compares SiftCut now (hlg, hlg-graded), every <out>/luts/*.cube and, on a Mac, Apple's VideoToolbox.
 * Writes <out>/all-shots.md.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { buildLut, readCube, sampleLut } from "../packages/core/src/color/index.ts";
import { mapLimit } from "../packages/core/src/util/exec.ts";
import { compareToFilm, hlgLuminance, luma709, type FilmDifference, type RGB } from "./hdr-metrics.ts";

/** Small area-averaged frames, so denoising and compression in the film matter less. */
const W = 480;
const H = 270;
const N = W * H;
/** Keep this far from any title, in seconds (covers its fades). */
const TITLE_MARGIN = 0.5;
/** Source frames searched before and after the expected one. */
const SEARCH = 2;
/** Edge correlation below which film and source are not the same frame. */
const MIN_MATCH = 0.9;

interface Project {
  media: Array<{ id: string; path: string; colorSpace?: string; frameRate?: number }>;
  clips: Array<{
    kind: string;
    mediaId: string;
    start: number;
    duration: number;
    sourceStart: number;
    speed: number;
    videoEffects?: Array<{ id: string; params: Record<string, number> }>;
  }>;
}

export interface Shot {
  name: string;
  clip: string;
  time: number;
  filmTime: number;
  fps: number;
  /** The film's own exposure adjustment for this shot, if the project records one. */
  exposure: number | null;
}

/** One title-free moment per HLG shot, as close to its middle as possible. */
export function pickShots(project: Project): { shots: Shot[]; skipped: number } {
  const media = new Map(project.media.map((m) => [m.id, m]));
  const titles = project.clips.filter((c) => c.kind === "text");
  const shots: Shot[] = [];
  let skipped = 0;
  for (const c of project.clips.filter((x) => x.kind === "video").sort((a, b) => a.start - b.start)) {
    const m = media.get(c.mediaId);
    if (m?.colorSpace !== "hlg") continue;
    const fps = m.frameRate ?? 30;
    const filmTime = [0.5, 0.35, 0.65, 0.2, 0.8]
      .map((q) => Math.round((c.start + c.duration * q) * fps) / fps)
      .find((t) => !titles.some((x) => t > x.start - TITLE_MARGIN && t < x.start + x.duration + TITLE_MARGIN));
    if (filmTime === undefined) {
      skipped++;
      continue;
    }
    const exposure = c.videoEffects?.find((e) => e.id === "concat.adjust")?.params.exposure ?? null;
    shots.push({ name: basename(m.path), clip: m.path, time: c.sourceStart + (filmTime - c.start) * c.speed, filmTime, fps, exposure });
  }
  return { shots, skipped };
}

const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;

export function correlation(a: number[], b: number[]): number {
  const [ma, mb] = [mean(a), mean(b)];
  let ab = 0;
  let aa = 0;
  let bb = 0;
  a.forEach((x, i) => {
    ab += (x - ma) * (b[i]! - mb);
    aa += (x - ma) ** 2;
    bb += (b[i]! - mb) ** 2;
  });
  return ab / Math.sqrt(aa * bb);
}

/** Value of the least-squares line through (x, y) at x = 0. */
export function intercept(x: number[], y: number[]): number {
  const [mx, my] = [mean(x), mean(y)];
  const slope = x.reduce((s, v, i) => s + (v - mx) * (y[i]! - my), 0) / x.reduce((s, v) => s + (v - mx) ** 2, 0);
  return my - slope * mx;
}

/** Strength of edges per pixel: comparable between graded and ungraded versions of a frame. */
function edges(img: RGB[]): number[] {
  const y = img.map(luma709);
  return y.map((v, i) => (i % W === W - 1 || i >= N - W ? 0 : Math.hypot(y[i + 1]! - v, y[i + W]! - v)));
}

const exec = promisify(execFile);
/** Decodes `count` frames starting at `time` (binary output, so not `run()`, which returns text). */
async function grab(input: string[], time: number, filter: string, count = 1): Promise<RGB[][]> {
  const args = ["-nostdin", "-v", "error", ...input.slice(0, -2), "-ss", Math.max(0, time).toFixed(4), ...input.slice(-2), "-map", "0:v:0", "-vf", filter, "-frames:v", String(count), "-f", "rawvideo", "-pix_fmt", "rgb48le", "-"];
  const { stdout } = await exec("ffmpeg", args, { encoding: "buffer", maxBuffer: 1 << 28 });
  if (stdout.length !== N * 6 * count) throw new Error(`expected ${count} frame(s) at ${time}s, got ${stdout.length} bytes: ${input.at(-1)}`);
  return Array.from({ length: count }, (_, f) =>
    Array.from({ length: N }, (_, i) => [0, 2, 4].map((k) => stdout.readUInt16LE((f * N + i) * 6 + k) / 65535) as RGB),
  );
}

async function main() {
  const { values } = parseArgs({ options: { project: { type: "string" }, film: { type: "string" }, out: { type: "string" } } });
  const { project: projectPath, film: filmPath, out } = values;
  if (!projectPath || !filmPath || !out) throw new Error("usage: hdr-compare-film.ts --project <concat.json> --film <film> --out <dir>");
  const { shots, skipped } = pickShots(JSON.parse(readFileSync(resolve(projectPath), "utf8")) as Project);

  const lutDir = join(resolve(out), "luts");
  const luts = new Map<string, Awaited<ReturnType<typeof readCube>>>();
  if (existsSync(lutDir)) for (const f of readdirSync(lutDir).filter((x) => x.endsWith(".cube")).sort()) luts.set(basename(f, ".cube"), await readCube(join(lutDir, f)));
  for (const profileId of ["hlg", "hlg-graded"]) luts.set(`siftcut_${profileId}`, buildLut({ profileId, size: 65 }));

  const scale = `scale=${W}:${H}:flags=area`;
  let done = 0;
  const all = await mapLimit(shots, 3, async (s) => {
    // Seek half a frame early, so rounding never skips the wanted frame.
    const frame = 1 / s.fps;
    const first = Math.max(0, s.time - (SEARCH + 0.5) * frame);
    const count = 2 * SEARCH + 1;
    const around = await grab(["-i", s.clip], first, `${scale}:in_color_matrix=bt2020:in_range=tv:out_range=pc`, count);
    const [film] = await grab(["-i", resolve(filmPath)], s.filmTime - frame / 2, `${scale}:in_color_matrix=bt709:in_range=tv:out_range=pc`);
    const filmEdges = edges(film!);
    const matches = around.map((f) => correlation(edges(f), filmEdges));
    const match = Math.max(...matches);
    const at = matches.indexOf(match);
    const source = around[at]!;
    const nits = source.map(hlgLuminance);
    const diffs = new Map<string, FilmDifference>();
    for (const [name, lut] of luts) diffs.set(name, compareToFilm(source.map((c) => sampleLut(lut, c)), film!, nits));
    if (process.platform === "darwin") {
      const vt = `scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,hwdownload,format=p010le,${scale}:in_color_matrix=bt709:in_range=tv:out_range=pc`;
      const apple = await grab(["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld", "-i", s.clip], first, vt, count);
      diffs.set("apple", compareToFilm(apple[at]!, film!, nits));
    }
    process.stderr.write(`\r  ${++done}/${shots.length}`);
    return { shot: s, match, offset: at - SEARCH, diffs };
  });
  process.stderr.write("\n");

  const results = all.filter((r) => r.match >= MIN_MATCH);
  const unmatched = all.filter((r) => r.match < MIN_MATCH);
  if (results.length < 3) throw new Error(`only ${results.length} shots match the film; is this the right project and film?`);
  const names = [...results[0]!.diffs.keys()];
  const average = (pick: (d: FilmDifference) => number, name: string) => {
    const v = results.map((r) => Math.abs(pick(r.diffs.get(name)!))).filter((x) => !Number.isNaN(x));
    return (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1);
  };
  const wins = new Map(names.map((n) => [n, 0]));
  for (const r of results) {
    const best = names.reduce((a, b) => (r.diffs.get(b)!.dE < r.diffs.get(a)!.dE ? b : a));
    wins.set(best, wins.get(best)! + 1);
  }
  const withExposure = results.filter((r) => r.shot.exposure !== null);
  const exposures = withExposure.map((r) => r.shot.exposure!);
  const exposureFit = (name: string) => {
    if (withExposure.length < 3 || new Set(exposures).size < 2) return ["–", "–"];
    const gaps = withExposure.map((r) => r.diffs.get(name)!.median);
    return [correlation(exposures, gaps).toFixed(2), intercept(exposures, gaps).toFixed(1)];
  };

  const lines = [
    "# HLG → Rec.709 compared with a finished film",
    "",
    `${results.length} HLG shots of ${basename(filmPath)}, one title-free moment each (${skipped} without one left out).`,
    `Matched within ±${SEARCH} frames; ${results.filter((r) => r.offset !== 0).length} were not at the expected frame.`,
    `Left out because no frame matches (edge correlation below ${MIN_MATCH}): ${unmatched.map((r) => `${r.shot.name} (${r.match.toFixed(2)})`).join(", ") || "none"}.`,
    "",
    "Mean absolute difference from the film; smaller is closer. Luma is 0–255 (whole-frame median; midtones 35–65% HLG; highlights ≥70% HLG).",
    "Signed median: negative = darker than the film. Exposure correlation: between the film's exposure setting per shot and that signed",
    "difference (near −1: the version is too dark where the film was brightened). At exposure 0: the difference left without any adjustment.",
    "",
    "| version | median | mid | high | hue ° | ΔE ITP | closest on | signed median | exposure correlation | at exposure 0 |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...names.map((n) => {
      const signed = mean(results.map((r) => r.diffs.get(n)!.median));
      const [corr, atZero] = exposureFit(n);
      return `| ${n} | ${average((d) => d.median, n)} | ${average((d) => d.mid, n)} | ${average((d) => d.high, n)} | ${average((d) => d.hue, n)} | ${average((d) => d.dE, n)} | ${wins.get(n)} | ${signed.toFixed(1)} | ${corr} | ${atZero} |`;
    }),
    "",
    "## Per shot (ΔE ITP, and signed median difference in brackets)",
    "",
    `| clip | source s | film s | film exposure | match (frame offset) | ${names.join(" | ")} |`,
    `|${"---|".repeat(5 + names.length)}`,
    ...all.map(
      (r) =>
        `| ${r.match < MIN_MATCH ? "(left out) " : ""}${r.shot.name} | ${r.shot.time.toFixed(3)} | ${r.shot.filmTime.toFixed(3)} | ${r.shot.exposure ?? "–"} | ${r.match.toFixed(3)} (${r.offset > 0 ? "+" : ""}${r.offset}) | ${names.map((n) => `${r.diffs.get(n)!.dE.toFixed(1)} (${r.diffs.get(n)!.median.toFixed(0)})`).join(" | ")} |`,
    ),
    "",
  ];
  const report = join(resolve(out), "all-shots.md");
  writeFileSync(report, lines.join("\n"));
  console.log(lines.slice(0, lines.indexOf("## Per shot (ΔE ITP, and signed median difference in brackets)")).join("\n"));
  console.log(`\n${report}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
