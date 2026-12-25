/**
 * Dev tool: can the local image model (CLIP, as `siftcut tag` loads it) tell a picture lying on its side or upside
 * down from one the right way up? Frames known to be upright are turned by 90°, 180° and 270° with ffmpeg, so every
 * picture has a known answer.
 *
 *   pnpm tsx scripts/orientation-check.ts <folder of upright .jpg frames> [more folders] [--limit 200]
 *
 * Two ways are scored. "words": the picture against three descriptions (upright, on its side, upside down). "turn":
 * the picture turned four ways, each scored by how well any content label fits it; the best turn is taken as upright.
 * Also printed: the "unusable" score `siftcut tag` gives each turn, to see whether it already catches them.
 * Prints how often each is right, and for "turn" how sure it was when right and when wrong.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadClip } from "../packages/core/src/content/clip.ts";
import { ALL_LABELS, CONTENT_LABELS, UNUSABLE_LABELS } from "../packages/core/src/content/labels.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { limit: { type: "string" } } });
if (!positionals.length) throw new Error("usage: orientation-check.ts <folder of upright frames>... [--limit N]");
const limit = Number(values.limit ?? 200);
const files = (await Promise.all(positionals.map(async (d) => (await readdir(d, { recursive: true })).filter((f) => /\.jpe?g$/i.test(f)).map((f) => join(d, f))))).flat();
// Evenly through the list, so every clip of the folders takes part.
const frames = files.filter((_, i) => Math.floor((i * limit) / files.length) !== Math.floor(((i - 1) * limit) / files.length) || i === 0).slice(0, limit);
const WORDS = ["a scene the right way up", "a scene turned on its side", "a scene shown upside down"];
const TURNS = [["0", null], ["90", "transpose=1"], ["180", "hflip,vflip"], ["270", "transpose=2"]] as const;
const tmp = await mkdtemp(join(tmpdir(), "siftcut-orientation-"));
try {
  const clip = await loadClip([WORDS, ALL_LABELS.map((l) => l.prompt)]);
  // Only what a picture can show: the "unusable" labels fit a turned picture better than an upright one.
  const labels = await clip.embedText(CONTENT_LABELS.map((l) => `a photo of ${l.prompt}`));
  const unusable = [0, 0, 0, 0];
  const flagged = [0, 0, 0, 0];
  const fit = (e: Float32Array) => Math.max(...labels.map((l) => l.reduce((s, x, k) => s + x * e[k]!, 0)));
  const words = { right: 0, of: 0, byTurn: [0, 0, 0, 0] };
  const turn = { right: 0, of: 0, marginRight: [] as number[], marginWrong: [] as number[], picked: [0, 0, 0, 0] };
  for (const [n, frame] of frames.entries()) {
    const turned = TURNS.map(([deg, filter]) => {
      if (!filter) return frame;
      const out = join(tmp, `${n}-${deg}.jpg`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-i", frame, "-vf", filter, "-q:v", "3", out]);
      return out;
    });
    const results = await clip.classify(turned);
    // words: upright is description 0, either side 1, upside down 2.
    results.forEach((r, k) => {
      const said = r.probs[0]!.indexOf(Math.max(...r.probs[0]!));
      const truth = k === 0 ? 0 : k === 2 ? 2 : 1;
      words.of++;
      if (said === truth) (words.right++, words.byTurn[k]!++);
    });
    // The score `siftcut tag` already gives: the share of the "unusable" labels among all of them.
    results.forEach((r, k) => {
      const score = r.probs[1]!.slice(ALL_LABELS.length - UNUSABLE_LABELS.length).reduce((a, b) => a + b, 0);
      unusable[k]! += score / frames.length;
      if (score >= 0.5) flagged[k]!++;
    });
    // turn: which of the four fits a content label best?
    const fits = results.map((r) => fit(r.embedding));
    const best = fits.indexOf(Math.max(...fits));
    const margin = fits[0]! - Math.max(...fits.slice(1));
    turn.of++;
    turn.picked[best]!++;
    if (best === 0) (turn.right++, turn.marginRight.push(margin));
    else turn.marginWrong.push(-margin);
  }
  const pct = (a: number, b: number) => `${a} of ${b} (${((100 * a) / b).toFixed(0)} %)`;
  const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!.toFixed(4) : "–");
  console.log(`${frames.length} upright frames, each also turned 90°, 180° and 270°.`);
  console.log(`words: ${pct(words.right, words.of)} right; by turn 0/90/180/270: ${words.byTurn.map((x) => pct(x, frames.length)).join(", ")}`);
  console.log(`unusable score by turn 0/90/180/270: mean ${unusable.map((x) => x.toFixed(2)).join(" / ")}; at 0.5 or more: ${flagged.join(" / ")} of ${frames.length}`);
  console.log(`turn:  upright picked for ${pct(turn.right, turn.of)}; picked 0/90/180/270: ${turn.picked.join(" / ")}; median lead when right ${median(turn.marginRight)}, when wrong ${median(turn.marginWrong)}`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
