/**
 * `--like`'s picture changes (presets/rhythm.ts) against montages whose cuts are known: SiftCut's own previews.
 *   pnpm tsx scripts/rhythm-check.ts <cut_plan.json> <preview.mp4>
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveToolPaths } from "../packages/core/src/index.ts";
import { pictureChanges, quantile } from "../packages/core/src/presets/rhythm.ts";

const [planFile, film] = process.argv.slice(2) as [string, string];
const plan = JSON.parse(await readFile(planFile, "utf8")) as { segments: { clipId: string; start: number; end: number; transition?: { sec: number } }[] };
let at = 0;
const known = plan.segments.map((s) => ({ at: (at += s.end - s.start) - (s.end - s.start), soft: !!s.transition, clip: s.clipId })).slice(1);
const dir = await mkdtemp(join(tmpdir(), "rhythm-"));
try {
  const t0 = Date.now();
  const found = await pictureChanges(film, dir, resolveToolPaths());
  const took = (Date.now() - t0) / 1000;
  const near = (xs: number[], t: number, d: number) => xs.some((x) => Math.abs(x - t) <= d);
  const all = [...found.cuts, ...found.dissolves];
  const hard = known.filter((k) => !k.soft);
  const soft = known.filter((k) => k.soft);
  const missed = known.filter((k) => !near(all, k.at, k.soft ? 0.3 : 0.1));
  const extra = (xs: number[], d: number) => xs.filter((x) => !near(known.map((k) => k.at), x, d));
  const lengths = (ts: number[]) => { const b = [0, ...ts.sort((a, c) => a - c), at]; return [0.25, 0.5, 0.75].map((q) => quantile(b.slice(1).map((e, i) => e - b[i]!), q).toFixed(2)).join(" / "); };
  console.log(`${film}\n  ${took.toFixed(1)} s for ${at.toFixed(0)} s of film`);
  console.log(`  hard cuts: ${hard.filter((k) => near(all, k.at, 0.1)).length} of ${hard.length} found; dissolves: ${soft.filter((k) => near(found.dissolves, k.at, 0.3)).length} of ${soft.length} found as such`);
  console.log(`  missed: ${missed.map((k) => `${k.at.toFixed(1)}${k.soft ? " (dissolve)" : ""}`).join(", ") || "none"}`);
  console.log(`  not in the plan: cuts ${extra(found.cuts, 0.1).map((x) => x.toFixed(1)).join(", ") || "none"}; dissolves ${extra(found.dissolves, 0.3).map((x) => x.toFixed(1)).join(", ") || "none"}`);
  console.log(`  shot length p25 / median / p75: plan ${lengths(known.map((k) => k.at))}, measured ${lengths(all)}`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
