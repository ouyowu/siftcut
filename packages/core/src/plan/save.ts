import { randomUUID } from "node:crypto";
import { constants, copyFileSync, readFileSync, renameSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { CutPlanSchema, type CutPlan } from "./schema.ts";

/** New plans must still be new after analysis. Stage replacements beside the plan so interrupted
 * writes and linked backups cannot truncate an existing file. */
export async function savePlan(path: string, plan: CutPlan, mode: { backup: string | null } | { editing: CutPlan | undefined }) {
  const text = `${JSON.stringify(plan, null, 2)}\n`;
  if ("backup" in mode && !mode.backup) {
    await writeFile(path, text, { flag: "wx" });
    return;
  }
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, { flag: "wx" });
    // No await between the last check and rename: two edits from this server cannot both win.
    if ("editing" in mode && mode.editing) {
      const current = CutPlanSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      if (JSON.stringify(current) !== JSON.stringify(CutPlanSchema.parse(mode.editing)))
        throw new Error("cut_plan.json changed since this edit began. Reload the cut before editing again.");
    }
    if ("backup" in mode && mode.backup) {
      const copy = `${tmp}.backup`;
      try {
        copyFileSync(path, copy, constants.COPYFILE_EXCL);
        renameSync(copy, mode.backup);
      } catch (error) {
        await rm(copy, { force: true });
        throw error;
      }
    }
    renameSync(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}
