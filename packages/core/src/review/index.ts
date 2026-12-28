import { existsSync } from "node:fs";
import { savePlan } from "../plan/save.ts";
import { mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { BALANCE_FILE, readBalance } from "../color/index.ts";
import { colorPlanFor, exportMedia, mediaPath } from "../export/index.ts";
import { lutWriter, type PreviewWarning } from "../export/preview.ts";
import { CUT_PLAN_FILE, checkCutPlan } from "../plan/index.ts";
import type { CutPlan } from "../plan/schema.ts";
import { rejectLinkedOutput, REVIEW_DIR, reviewCopyPath } from "../paths.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { hardwareDecode, resolveToolPaths, type ToolPaths } from "../tools.ts";
import { mapLimit, run } from "../util/exec.ts";
import { reviewModel } from "./model.ts";

export { applyEdit, editPlan, editPlanBatch } from "./edit.ts";
export type { ReviewEdit, WordsRequest } from "./edit.ts";
export { lineKey, planUnits, reviewModel } from "./model.ts";
export type { ReviewItem, ReviewModel, ReviewTake } from "./model.ts";

export { REVIEW_DIR } from "../paths.ts";
/** Small H.264 copies of the clips for the review page (reviewCopyPath). Browsers cannot play most camera files. */
const SHORT_SIDE = 540;

/** The plan and everything it refers to. Unlike export, a plan with problems can still be reviewed and fixed. */
export async function loadReview(manifestPath: string) {
  const { plan, problems, context } = await checkCutPlan(manifestPath);
  return { plan, problems, context, workDir: manifestDir(manifestPath) };
}

/** Writes the edited plan over cut_plan.json: the human's version is the one that counts. */
export async function saveReviewedPlan(manifestPath: string, plan: CutPlan, original: CutPlan): Promise<string> {
  const path = join(manifestDir(manifestPath), CUT_PLAN_FILE);
  await savePlan(path, plan, { editing: original });
  return path;
}

export interface ReviewCopiesOptions {
  tools?: Partial<ToolPaths>;
  onProgress?: ProgressHandler;
}

/**
 * Makes (or reuses) a review copy of every clip the review page can play: kept, left out, or another take. HDR and
 * log footage gets the same conversion as the preview, so it looks right in a browser. Returns clip id → file.
 */
export async function makeReviewCopies(manifestPath: string, o: ReviewCopiesOptions = {}): Promise<{ files: Map<string, string>; warnings: string[] }> {
  const tools = resolveToolPaths(o.tools);
  const emit = o.onProgress ?? noopProgress;
  const { plan, context, workDir } = await loadReview(manifestPath);
  const manifest = await readManifest(manifestPath);
  const model = reviewModel(plan, context);
  const wanted = new Set(model.items.flatMap((i) => [i.clipId, ...i.takes.map((t) => t.clipId)]));
  const clips = manifest.clips.filter((c) => wanted.has(c.id));
  const dir = join(workDir, REVIEW_DIR);
  const lutDir = join(dir, ".luts");
  rejectLinkedOutput(dir);
  rejectLinkedOutput(lutDir);
  await mkdir(lutDir, { recursive: true });
  const lutWarnings: PreviewWarning[] = [];
  const warnings: string[] = [];
  // color.json never holds rejected clips: asked for one, it was detected anew at every start.
  const graded = new Set(clips.filter((c) => c.status !== "rejected").map((c) => c.id));
  const color = await colorPlanFor(manifestPath, workDir, graded, { tools: o.tools, onProgress: o.onProgress });
  const balance = existsSync(join(workDir, BALANCE_FILE)) ? await readBalance(join(workDir, BALANCE_FILE)) : null;
  const lutFor = lutWriter({ color, tmpDir: lutDir, workDir, balance }, lutWarnings);
  const files = new Map<string, string>();
  let done = 0;
  emit({ type: "stage", stage: "review", message: `${clips.length} clips` });
  await mapLimit(clips, 2, async (clip) => {
    const out = reviewCopyPath(workDir, clip.id);
    try {
      // Compared before the clip is probed: 74 copies already made took 10–17 s of ffprobe (REPORT-REVIEW-BROWSER).
      rejectLinkedOutput(out);
      const source = mediaPath(clip, workDir);
      const colorFile = join(workDir, "color.json");
      const fresh = existsSync(out) && existsSync(source) && (await stat(out)).mtimeMs >= Math.max((await stat(source)).mtimeMs, existsSync(colorFile) ? (await stat(colorFile)).mtimeMs : 0);
      if (!fresh) {
        const m = await exportMedia(clip, workDir, tools);
        const short = Math.min(SHORT_SIDE, m.width, m.height) & ~1;
        const lut = await lutFor(clip.id);
        const video = [
          m.width >= m.height ? `scale=-2:${short}` : `scale=${short}:-2`,
          "setsar=1",
          ...(lut ? [`lut3d=file=${lut}`, "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709"] : []),
          "format=yuv420p",
        ];
        const tmp = `${out}.part.mp4`;
        rejectLinkedOutput(tmp);
        // A keyframe every half second, so the page can jump to any line at once. cwd: the LUT is passed by bare name.
        await run(
          tools.ffmpeg,
          ["-nostdin", "-v", "error", "-y", ...(await hardwareDecode(tools)), "-i", m.path, "-map", "0:v:0", "-map", "0:a:0?", "-vf", video.join(","), "-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-g", "15",
            "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", tmp],
          { cwd: lutDir },
        );
        await rename(tmp, out);
      }
      files.set(clip.id, out);
    } catch (e) {
      warnings.push(`${clip.relPath} cannot be played on the review page: ${(e as Error).message}`);
    }
    emit({ type: "progress", stage: "review", done: ++done, total: clips.length, item: clip.relPath });
  });
  return { files, warnings: [...lutWarnings.map((w) => w.message.replace("The preview shows", "The review page shows")), ...warnings] };
}
