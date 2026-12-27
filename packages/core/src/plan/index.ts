import { readOutline } from "../series/index.ts";
import { existsSync } from "node:fs";
import { savePlan } from "./save.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Manifest } from "../manifest/schema.ts";
import { EDIT_BRIEF_FILE, readEditBrief } from "../presets/index.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { findTakes } from "../takes/index.ts";
import { readTranscript } from "../transcribe/index.ts";
import type { Transcript } from "../transcribe/schema.ts";
import type { PlanWarning } from "./assemble.ts";
import { buildCutPlan, type SortMode } from "./build.ts";
import { CutPlanSchema, KeepPauseSchema, type CutPlan, type KeepPause } from "./schema.ts";
import { validateCutPlan, type PlanContext, type PlanProblem } from "./validate.ts";
import { withCutWords } from "./words.ts";

export * from "./schema.ts";
export { buildCutPlan, isFillerOnly, sortClips } from "./build.ts";
export type { PlanWarning } from "./assemble.ts";
export type { PlanInput, SortMode } from "./build.ts";
export { validateCutPlan } from "./validate.ts";
export type { PlanContext, PlanProblem } from "./validate.ts";

export const CUT_PLAN_FILE = "cut_plan.json";
export const CUT_PLAN_BACKUP_FILE = "cut_plan.backup.json";

export interface CreateCutPlanOptions {
  sort?: SortMode;
  /** Pauses to keep, added to those already marked. `clipId` may also be the clip's relative path. */
  keepPauses?: KeepPause[];
  /** Replace an existing cut_plan.json (saved as cut_plan.backup.json first; its marked pauses are kept). */
  force?: boolean;
}

export interface CreateCutPlanResult {
  plan: CutPlan;
  planPath: string;
  backupPath: string | null;
  warnings: PlanWarning[];
}

export async function loadContext(manifestPath: string): Promise<PlanContext> {
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);
  const transcripts = new Map<string, Transcript>();
  for (const c of manifest.clips) if (c.status === "candidate" && c.transcript) transcripts.set(c.id, await readTranscript(join(workDir, c.transcript)));
  // Ranked again every time: takes.json may be older than the transcripts.
  const { takes } = await findTakes(manifestPath);
  return { manifest, transcripts, takes: takes.groups, outline: await readOutline(manifest.footageDir) };
}

/** Makes cut_plan.json from the manifest, transcripts, take ranking and edit_brief.json. */
export async function createCutPlan(manifestPath: string, o: CreateCutPlanOptions = {}): Promise<CreateCutPlanResult> {
  const workDir = manifestDir(manifestPath);
  const planPath = join(workDir, CUT_PLAN_FILE);
  const briefPath = join(workDir, EDIT_BRIEF_FILE);
  if (!existsSync(briefPath)) throw new Error(`No ${EDIT_BRIEF_FILE} in ${workDir}. Cut plan unchanged. Run siftcut brief ${JSON.stringify(manifestPath)} first.`);
  const exists = existsSync(planPath);
  if (exists && !o.force) throw new Error(`${planPath} already exists. Your cut is unchanged. To replace it, run siftcut plan ${JSON.stringify(manifestPath)} --force (backs up the current cut to ${CUT_PLAN_BACKUP_FILE}).`);

  // Only the marks are needed, so an old plan that is otherwise out of date can still be replaced.
  const marks = exists ? z.object({ keepPauses: z.array(KeepPauseSchema) }).safeParse(await planJson(planPath)) : null;
  if (marks && !marks.success) throw new Error(`Cannot read keepPauses in ${planPath}. File unchanged. Repair the pause marks or restore a backup before replacing this cut.`);
  const marked = marks?.data.keepPauses ?? [];
  const brief = await readEditBrief(briefPath);
  const ctx = await loadContext(manifestPath);
  const added = (o.keepPauses ?? []).map((k) => ({ ...k, clipId: findClipId(ctx.manifest, k.clipId) }));
  const keepPauses = [...marked, ...added].filter((k, i, all) => !all.slice(i + 1).some((x) => x.clipId === k.clipId && x.time === k.time));

  const { plan, warnings } = buildCutPlan({ ...ctx, brief, sort: o.sort, keepPauses });
  const problems = validateCutPlan(plan, ctx);
  if (problems.length) throw new Error(`The plan is not valid, so nothing was written (this is a bug):\n${problems.map((p) => `  ${p.at}: ${p.message}`).join("\n")}`);

  const backupPath = exists ? join(workDir, CUT_PLAN_BACKUP_FILE) : null;
  await savePlan(planPath, plan, { backup: backupPath });
  return { plan, planPath, backupPath, warnings };
}

function findClipId(manifest: Manifest, nameOrId: string): string {
  const clip = manifest.clips.find((c) => c.id === nameOrId || c.relPath === nameOrId);
  if (!clip) throw new Error(`No clip "${nameOrId}" in the scan. Cut plan unchanged. Use the exact filename or clip ID with --keep-pause.`);
  return clip.id;
}

async function planJson(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8");
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error(`${path} contains invalid JSON. File unchanged. Repair the syntax or restore a backup, then retry.`, { cause });
  }
}

/** Reads cut_plan.json. A file that breaks the schema gives one readable error listing every problem. */
export async function readCutPlan(path: string): Promise<CutPlan> {
  if (!existsSync(path)) throw new Error(`No ${path}. Files unchanged. Check the plan path or run siftcut plan <footage-folder> to create a cut.`);
  const r = CutPlanSchema.safeParse(await planJson(path));
  // Fields this version does not know, and nothing else wrong. Either a name is misspelt (a plan edited by hand),
  // or a newer SiftCut wrote the file (0.1.9 added `places`, which 0.1.8 and earlier do not know): which, cannot be
  // told from here, so both are said. Not "repair the fields or restore a backup": the file is not damaged.
  if (!r.success && r.error.issues.every((i) => i.code === "unrecognized_keys")) {
    const names = [...new Set(r.error.issues.flatMap((i) => (i as { keys?: string[] }).keys ?? []))];
    throw new Error(`${path} has ${names.length === 1 ? "a field" : "fields"} this version of SiftCut does not know: ${names.map((n) => `"${n}"`).join(", ")}. File unchanged. If you edited the file by hand, check the spelling. If not, a newer SiftCut may have written it: update (npm install -g siftcut@latest) and run the command again.`);
  }
  if (!r.success) throw new Error(`${path} is not a valid cut plan. File unchanged. Repair the fields below or restore a backup.\n${r.error.issues.map((i) => `  ${i.path.join(".") || "(top level)"}: ${i.message}`).join("\n")}`);
  return r.data;
}

/** Checks a plan, for example after editing it by hand. Default: the cut_plan.json next to the manifest. */
export async function checkCutPlan(manifestPath: string, planPath = join(manifestDir(manifestPath), CUT_PLAN_FILE)): Promise<{ plan: CutPlan; problems: PlanProblem[]; context: PlanContext }> {
  const plan = await readCutPlan(planPath);
  const context = withCutWords(await loadContext(manifestPath), plan);
  return { plan, problems: validateCutPlan(plan, context), context };
}
