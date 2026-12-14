/**
 * Dev tool: SiftCut's shake (shake.ts) against OpenCV's (scripts/reference/opencv_shake.py) on the same stretches of
 * real footage, frame by frame, to see where they part: in the move of each frame, or in what is done with the moves.
 *
 *   python -I scripts/reference/opencv_shake.py <video> <start> <end> > <dir>/<name>.json   (one per stretch)
 *   pnpm tsx scripts/shake-compare.ts <dir> [--size 256]
 *
 * --size: the square SiftCut measures on (scan uses MOTION_SIZE), to try another before changing shake.ts.
 * Prints a Markdown table; numbers in % of the frame's width per 1/30 s, as the report's.
 */
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { globalShift, MOTION_FPS, MOTION_SIZE, shakeOf, shakePerSecond } from "../packages/core/src/media/shake.ts";
import { probeMedia } from "../packages/core/src/media/probe.ts";
import { resolveToolPaths } from "../packages/core/src/tools.ts";

interface OpenCv { file: string; start: number; end: number; fps: number; velocity: number; trajectory: number; moves: [number, number][] }

const { values, positionals } = parseArgs({ allowPositionals: true, options: { size: { type: "string" } } });
const dir = positionals[0];
if (!dir) throw new Error("usage: shake-compare.ts <folder of opencv_shake.py JSON files> [--size N]");
const tools = resolveToolPaths();
const size = Number(values.size ?? MOTION_SIZE);
if (!Number.isInteger(size) || size < 32 || size % 8) throw new Error("--size: a whole number of pixels, a multiple of 8, 32 or more");
const rms = (xs: number[]) => (xs.length ? Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / xs.length) : 0);
const corr = (a: number[], b: number[]) => {
  const n = Math.min(a.length, b.length);
  const [ma, mb] = [a.slice(0, n).reduce((s, x) => s + x, 0) / n, b.slice(0, n).reduce((s, x) => s + x, 0) / n];
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < n; i++) [ab, aa, bb] = [ab + (a[i]! - ma) * (b[i]! - mb), aa + (a[i]! - ma) ** 2, bb + (b[i]! - mb) ** 2];
  return aa && bb ? ab / Math.sqrt(aa * bb) : NaN;
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
/** shake.ts's high-pass (each move minus the mean of the 11 around it at 30 fps), RMS over all frames. */
const highPass = (moves: [number, number][]) => {
  const half = Math.max(1, Math.round((0.33 * MOTION_FPS) / 2));
  return rms(moves.map((m, k) => {
    const around = moves.slice(Math.max(0, k - half), k + half + 1);
    return Math.hypot(m[0] - around.reduce((a, x) => a + x[0], 0) / around.length, m[1] - around.reduce((a, x) => a + x[1], 0) / around.length);
  }));
};
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "–");

console.log(`SiftCut measured on ${size}×${size} grey frames at ${MOTION_FPS} fps.\n`);
console.log("| stretch | OpenCV velocity | OpenCV trajectory | SiftCut (scan) | SiftCut moves, its high-pass | OpenCV moves, SiftCut's high-pass | corr dx | corr dy | size SiftCut/OpenCV |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const name of (await readdir(dir)).filter((n) => n.endsWith(".json")).sort()) {
  const o = JSON.parse(await readFile(join(dir, name), "utf8")) as OpenCv;
  const v = (await probeMedia(o.file, tools)).video!;
  const quarter = Math.abs(Math.round(v.rotation / 90)) % 2 === 1;
  const aspect = quarter ? v.width / v.height : v.height / v.width;
  // The same decode as scan's motion branch (analyze.ts), from the stretch's start.
  const raw = new Uint8Array(execFileSync(tools.ffmpeg, ["-v", "error", "-ss", String(o.start), "-t", String(o.end - o.start), "-i", o.file, "-an", "-vf", `fps=${MOTION_FPS},scale=${size}:${size},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 30 }));
  const n = Math.floor(raw.length / (size * size));
  const frame = (k: number) => Float32Array.from(raw.subarray(k * size * size, (k + 1) * size * size));
  const ours: [number, number][] = [];
  for (let k = 1; k < n; k++) {
    const [dx, dy] = globalShift(frame(k - 1), frame(k), size);
    ours.push([(dx * 100) / size, (dy * aspect * 100) / size]);
  }
  // OpenCV's moves are of the frame before onto the next too, in % of the width per frame of its fps.
  const theirs = o.moves.map(([x, y]) => [(x * 30) / o.fps, (y * 30) / o.fps] as [number, number]);
  const big = theirs.map((m, i) => [Math.hypot(...m), Math.hypot(...(ours[i] ?? [NaN, NaN]))] as const).filter(([t]) => t > 0.1);
  console.log(
    `| ${name.replace(/\.json$/, "")} ${o.start}–${o.end} | ${f2(o.velocity)} | ${f2(o.trajectory)} | ${f2(shakeOf(shakePerSecond(raw, MOTION_FPS, size, aspect), 0, o.end - o.start) ?? NaN)} | ${f2(highPass(ours))} | ${f2(highPass(theirs))} | ` +
      `${f2(corr(ours.map((m) => m[0]), theirs.map((m) => m[0])))} | ${f2(corr(ours.map((m) => m[1]), theirs.map((m) => m[1])))} | ${f2(median(big.map(([t, s]) => s / t)))} |`,
  );
}
console.log("\nSiftCut's dx is opposite in sign to OpenCV's if corr dx is near −1 (it moves frame a onto b). size: median |move| ratio where OpenCV moves > 0.1 % a frame.");
