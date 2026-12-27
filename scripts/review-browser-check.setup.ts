/**
 * Builds a small project with a cut (the generated talking clip that has retakes) for scripts/review-browser-check.mjs.
 *   node --import tsx scripts/review-browser-check.setup.ts <empty-work-folder> [draft]   → prints the manifest path
 * Needs fixtures/generated (pnpm fixtures). Nothing here is part of the product.
 */
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCutPlan } from "../packages/core/src/plan/index.ts";
import { PACING_TABLE, createEditBrief, writeEditBrief } from "../packages/core/src/presets/index.ts";
import { scanFolder } from "../packages/core/src/scan.ts";
import { findTakes } from "../packages/core/src/takes/index.ts";
import { buildTranscript } from "../packages/core/src/transcribe/index.ts";
import { readWavMono16 } from "../packages/core/src/transcribe/wav.ts";
import { FOOTAGE_DIR } from "./gen-fixtures.ts";

const workDir = process.argv[2]!;
const scanned = await scanFolder(FOOTAGE_DIR, { workDir, fixVfr: true });
await mkdir(join(workDir, "transcripts"), { recursive: true });
const clip = scanned.manifest.clips.find((c) => c.relPath === "clip17_takes_best.mp4")!;
// One line said three times and one said once, spread over the clip: the first has takes to swap with T.
const said = ["First mount the camera on the tripod.", "First mount the camera on the tripod.", "First mount the camera on the tripod.", "Then check that the lens is clean."];
const slot = clip.durationSec / said.length;
const words = said.flatMap((line, n) => {
  const tokens = line.split(" ");
  const step = (slot - 1) / tokens.length;
  return tokens.map((text, k) => ({ text, start: n * slot + 0.3 + k * step, end: n * slot + 0.3 + (k + 1) * step }));
});
clip.transcript = `transcripts/${clip.id}.json`;
await writeFile(join(workDir, clip.transcript), JSON.stringify(buildTranscript(words, await readWavMono16(join(workDir, clip.audioWav!)), { clipId: clip.id, model: "truth", language: "en", sourceMtimeMs: clip.mtimeMs })));
await writeFile(scanned.manifestPath, JSON.stringify(scanned.manifest));
const brief = createEditBrief("selects", { purpose: "edit" });
await writeEditBrief(scanned.manifestPath, { ...brief, params: { ...brief.params, pacing: "standard", ...PACING_TABLE.standard } });
await findTakes(scanned.manifestPath);
await createCutPlan(scanned.manifestPath);
// "draft": the plan is marked as a montage that was asked to be an hour long, which this footage cannot fill, so its
// export is a draft with one gap (short_of_target). Only for looking at what the page says about a draft.
if (process.argv[3] === "draft") {
  const planPath = join(workDir, "cut_plan.json");
  const plan = JSON.parse(readFileSync(planPath, "utf8"));
  await writeFile(planPath, JSON.stringify({ ...plan, kind: "montage", targetDurationSec: 3600 }));
}
console.log(scanned.manifestPath);
