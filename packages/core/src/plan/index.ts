import { readOutline } from "../series/index.ts";
import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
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
  if (!existsSync(briefPath)) throw new Error(`No ${EDIT_BRIEF_FILE} in ${workDir}: run \`siftcut brief\` first.`);
  const exists = existsSync(planPath);
  if (exists && !o.force) throw new Error(`${planPath} already exists and may have been edited by hand. Use --force to replace it (the old one is saved as ${CUT_PLAN_BACKUP_FILE}).`);

  // Only the marks are needed, so an old plan that is otherwise out of date can still be replaced.
  const marked = exists ? z.object({ keepPauses: z.array(KeepPauseSchema) }).parse(JSON.parse(await readFile(planPath, "utf8"))).keepPauses : [];
  const brief = await readEditBrief(briefPath);
  const ctx = await loadContext(manifestPath);
  const added = (o.keepPauses ?? []).map((k) => ({ ...k, clipId: findClipId(ctx.manifest, k.clipId) }));
  const keepPauses = [...marked, ...added].filter((k, i, all) => !all.slice(i + 1).some((x) => x.clipId === k.clipId && x.time === k.time));

  const { plan, warnings } = buildCutPlan({ ...ctx, brief, sort: o.sort, keepPauses });
  const problems = validateCutPlan(plan, ctx);
  if (problems.length) throw new Error(`The plan is not valid, so nothing was written (this is a bug):\n${problems.map((p) => `  ${p.at}: ${p.message}`).join("\n")}`);

  const backupPath = exists ? join(workDir, CUT_PLAN_BACKUP_FILE) : null;
  if (backupPath) await copyFile(planPath, backupPath);
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  return { plan, planPath, backupPath, warnings };
}

function findClipId(manifest: Manifest, nameOrId: string): string {
  const clip = manifest.clips.find((c) => c.id === nameOrId || c.relPath === nameOrId);
  if (!clip) throw new Error(`No clip "${nameOrId}" in the manifest.`);
  return clip.id;
}

/** Reads cut_plan.json. A file that breaks the schema gives one readable error listing every problem. */
export async function readCutPlan(path: string): Promise<CutPlan> {
  if (!existsSync(path)) throw new Error(`No ${path}: run \`siftcut plan\` first.`);
  const r = CutPlanSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
  if (!r.success) throw new Error(`${path} is not a valid cut plan:\n${r.error.issues.map((i) => `  ${i.path.join(".") || "(top level)"}: ${i.message}`).join("\n")}`);
  return r.data;
}

/** Checks a plan, for example after editing it by hand. Default: the cut_plan.json next to the manifest. */
export async function checkCutPlan(manifestPath: string, planPath = join(manifestDir(manifestPath), CUT_PLAN_FILE)): Promise<{ plan: CutPlan; problems: PlanProblem[]; context: PlanContext }> {
  const plan = await readCutPlan(planPath);
  const context = withCutWords(await loadContext(manifestPath), plan);
  return { plan, problems: validateCutPlan(plan, context), context };
}
