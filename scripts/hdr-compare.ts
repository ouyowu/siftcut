/**
 * Compares SiftCut's HLG → Rec.709 conversions with other converters, and with a finished film, on real frames.
 *
 *   npx tsx scripts/hdr-compare.ts --out <dir> --frame <name>=<clip>@<seconds> [--frame ...]
 *     [--film <name>=<film>@<seconds>]   the same moment in a graded Rec.709 film (must match to the frame)
 *     [--ignore <name>=<x>,<y>,<w>,<h>]  area to leave out of the film comparison, e.g. a title (1920×1080 pixels)
 *
 * Writes to --out:
 *   resolve-in/<name>.tif   the HLG frame (1920×1080, 16-bit, full-range RGB, BT.2020) to convert elsewhere
 *   report.md               measurements
 *   <name>.jpg              the versions side by side, in the order the report lists them
 * Compared, when present:
 *   luts/*.cube             other LUTs (e.g. an earlier SiftCut version)
 *   resolve-out/<name>.tif  the same frame converted by DaVinci Resolve (Rec.709, gamma 2.4, same size)
 * plus SiftCut now (hlg and hlg-graded) and, on a Mac, Apple's VideoToolbox.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildLut, hdrToNits, writeCube } from "../packages/core/src/color/index.ts";
import { run } from "../packages/core/src/util/exec.ts";
import { HIGHLIGHT_NITS, MIN_CHROMA, compareToFilm, hlgLuminance, itp, luma709, sdrItp, type RGB } from "./hdr-metrics.ts";

const W = 1920;
const H = 1080;
const N = W * H;
const PROFILES = ["hlg", "hlg-graded"];
/** The film comparison uses 4×4 pixel averages, so denoising and compression in the film matter less. */
const BLOCK = 4;

const list = { type: "string", multiple: true } as const;
const { values } = parseArgs({ options: { out: { type: "string" }, frame: list, film: list, ignore: list } });
if (!values.out || !values.frame?.length) throw new Error("usage: hdr-compare.ts --out <dir> --frame <name>=<clip>@<seconds>");
const out = resolve(values.out);
const parseMoment = (arg: string) => {
  const m = /^([\w-]+)=(.+)@([\d.]+)$/.exec(arg);
  if (!m) throw new Error(`bad argument "${arg}", expected <name>=<file>@<seconds>`);
  return { name: m[1]!, clip: resolve(m[2]!), time: m[3]! };
};
const frames = values.frame.map(parseMoment);
const films = new Map((values.film ?? []).map(parseMoment).map((f) => [f.name, f]));
const ignored = new Map(
  (values.ignore ?? []).map((arg) => {
    const m = /^([\w-]+)=(\d+),(\d+),(\d+),(\d+)$/.exec(arg);
    if (!m) throw new Error(`bad --ignore "${arg}", expected <name>=<x>,<y>,<w>,<h>`);
    return [m[1]!, m.slice(2).map(Number) as [number, number, number, number]];
  }),
);
for (const name of [...films.keys(), ...ignored.keys()]) if (!frames.some((f) => f.name === name)) throw new Error(`no --frame named "${name}"`);

const tmp = join(out, ".tmp");
const lutDir = join(out, "luts");
for (const d of ["resolve-in", "resolve-out", "luts", ".tmp"]) mkdirSync(join(out, d), { recursive: true });

async function rgb48(args: string[], cwd?: string): Promise<Uint16Array> {
  const file = join(tmp, "frame.rgb48");
  await run("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb48le", file], { cwd });
  const b = readFileSync(file);
  if (b.length !== N * 6) throw new Error(`expected a ${W}x${H} frame, got ${b.length} bytes (${args.join(" ")})`);
  return new Uint16Array(b.buffer, b.byteOffset, N * 3);
}
const pixel = (img: Uint16Array, i: number): RGB => [img[i * 3]! / 65535, img[i * 3 + 1]! / 65535, img[i * 3 + 2]! / 65535];

/** Averages BLOCK×BLOCK pixels. */
function shrink(img: Uint16Array): RGB[] {
  const w = W / BLOCK;
  const out: RGB[] = Array.from({ length: N / BLOCK ** 2 }, () => [0, 0, 0]);
  for (let i = 0; i < N; i++) {
    const o = out[Math.floor(Math.floor(i / W) / BLOCK) * w + Math.floor((i % W) / BLOCK)]!;
    for (let k = 0; k < 3; k++) o[k]! += img[i * 3 + k]! / 65535 / BLOCK ** 2;
  }
  return out;
}

const quantile = (sorted: Float32Array, q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? Number.NaN;

const report = [
  "# HLG → Rec.709 comparison",
  "",
  "- highlight spread: 5th–95th percentile of luma (0–255) inside the highlights (display light of ≥70% HLG); larger = more detail kept",
  "- hue error: mean ICtCp hue angle difference from the HLG display light, coloured pixels only",
  "- at max: pixels with a channel at ≥99.5%",
  "- mean |Δ|: mean difference per channel (0–255) from DaVinci Resolve / Apple VideoToolbox",
  "- film columns: luma minus the film's (0–255; median / midtones of 35–65% HLG / highlights), hue difference, and ΔE ITP (BT.2124)",
  "",
];

for (const f of frames) {
  const tif = join(out, "resolve-in", `${f.name}.tif`);
  const scale = `scale=${W}:${H}:flags=area`;
  await run("ffmpeg", ["-nostdin", "-v", "error", "-y", "-ss", f.time, "-i", f.clip, "-map", "0:v:0", "-frames:v", "1", "-vf", `${scale}:in_color_matrix=bt2020:in_range=tv:out_range=pc,format=rgb48le`, tif]);
  const source = await rgb48(["-i", tif]);

  const versions = new Map<string, Uint16Array>();
  const film = films.get(f.name);
  if (film) versions.set("film", await rgb48(["-ss", film.time, "-i", film.clip, "-map", "0:v:0", "-vf", `scale=${W}:${H}:flags=area:in_color_matrix=bt709:in_range=tv:out_range=pc`]));
  for (const cube of readdirSync(lutDir).filter((x) => x.endsWith(".cube")).sort())
    versions.set(basename(cube, ".cube"), await rgb48(["-i", tif, "-vf", `lut3d=file=${cube}`], lutDir));
  for (const profileId of PROFILES) {
    await writeCube(join(tmp, "now.cube"), buildLut({ profileId, size: 65 }));
    versions.set(`siftcut_${profileId}`, await rgb48(["-i", tif, "-vf", "lut3d=file=now.cube"], tmp));
  }
  if (process.platform === "darwin")
    versions.set("apple", await rgb48([
      "-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld", "-ss", f.time, "-i", f.clip, "-map", "0:v:0",
      "-vf", `scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,hwdownload,format=p010le,${scale}:in_color_matrix=bt709:in_range=tv:out_range=pc`,
    ]));
  const resolveOut = join(out, "resolve-out", `${f.name}.tif`);
  if (existsSync(resolveOut)) versions.set("resolve", await rgb48(["-i", resolveOut]));

  const refHue = new Float32Array(N).fill(Number.NaN);
  const highlight = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const nits = hdrToNits("hlg", pixel(source, i));
    highlight[i] = hlgLuminance(pixel(source, i)) >= HIGHLIGHT_NITS ? 1 : 0;
    const [, ct, cp] = itp(nits);
    if (Math.hypot(ct, cp) >= MIN_CHROMA) refHue[i] = Math.atan2(cp, ct);
  }

  report.push(`## ${f.name} (${basename(f.clip)} @ ${f.time}s, highlights ${((highlight.reduce((a, b) => a + b, 0) / N) * 100).toFixed(1)}% of the frame)`, "");
  report.push(
    "| version | median luma | highlight spread | hue error ° | at max % | mean \\|Δ\\| Resolve | mean \\|Δ\\| Apple | film: median | film: mid | film: high | film: hue ° | film: ΔE ITP |",
    `|${"---|".repeat(12)}`,
  );
  const filmSmall = film && shrink(versions.get("film")!);
  const nitsSmall = film
    ? shrink(source).map(hlgLuminance)
    : [];
  const area = ignored.get(f.name);
  const inIgnored = (i: number) => {
    if (!area) return false;
    const x = (i % (W / BLOCK)) * BLOCK;
    const y = Math.floor(i / (W / BLOCK)) * BLOCK;
    return x + BLOCK > area[0] && x < area[0] + area[2] && y + BLOCK > area[1] && y < area[1] + area[3];
  };
  for (const [name, img] of versions) {
    const luma = new Float32Array(N);
    let hue = 0;
    let coloured = 0;
    let max = 0;
    for (let i = 0; i < N; i++) {
      const c = pixel(img, i);
      luma[i] = luma709(c) * 255;
      if (Math.max(...c) >= 0.995) max++;
      if (Number.isNaN(refHue[i]!)) continue;
      const [, ct, cp] = sdrItp(c);
      const d = Math.abs(Math.atan2(cp, ct) - refHue[i]!);
      hue += Math.min(d, 2 * Math.PI - d);
      coloured++;
    }
    const bright = luma.filter((_, i) => highlight[i]).sort();
    const delta = (other: string) => {
      const b = versions.get(other);
      if (!b) return "–";
      let sum = 0;
      for (let k = 0; k < N * 3; k++) sum += Math.abs(img[k]! - b[k]!);
      return (sum / (N * 3) / 257).toFixed(1);
    };
    const cells = [
      quantile(Float32Array.from(luma).sort(), 0.5).toFixed(0),
      (quantile(bright, 0.95) - quantile(bright, 0.05)).toFixed(0),
      ((hue / coloured) * (180 / Math.PI)).toFixed(1),
      ((max / N) * 100).toFixed(2),
      delta("resolve"),
      delta("apple"),
    ];
    if (filmSmall && name !== "film") {
      const d = compareToFilm(shrink(img), filmSmall, nitsSmall, inIgnored);
      cells.push(d.median.toFixed(0), d.mid.toFixed(0), d.high.toFixed(0), d.hue.toFixed(1), d.dE.toFixed(1));
    } else cells.push("–", "–", "–", "–", "–");
    report.push(`| ${name} | ${cells.join(" | ")} |`);
  }
  report.push("");

  // Contact sheet: three versions per row, in report order.
  const files: string[] = [];
  for (const [name, img] of versions) {
    const raw = join(tmp, `${name}.rgb48`);
    writeFileSync(raw, new Uint8Array(img.buffer, img.byteOffset, img.byteLength));
    files.push(raw);
  }
  const inputs = files.flatMap((x) => ["-f", "rawvideo", "-pix_fmt", "rgb48le", "-s", `${W}x${H}`, "-i", x]);
  const scaled = files.map((_, i) => `[${i}:v]scale=640:360[v${i}]`).join(";");
  const layout = files.map((_, i) => `${(i % 3) * 644}_${Math.floor(i / 3) * 364}`).join("|");
  await run("ffmpeg", [
    "-nostdin", "-v", "error", "-y", ...inputs,
    "-filter_complex", `${scaled};${files.map((_, i) => `[v${i}]`).join("")}xstack=inputs=${files.length}:layout=${layout}:fill=black`,
    "-frames:v", "1", "-q:v", "2", join(out, `${f.name}.jpg`),
  ]);
  console.log(`${f.name}: ${[...versions.keys()].join(", ")}`);
}

writeFileSync(join(out, "report.md"), `${report.join("\n")}\n`);
rmSync(tmp, { recursive: true, force: true });
console.log(join(out, "report.md"));
