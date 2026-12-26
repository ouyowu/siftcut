import { randomUUID } from "node:crypto";
import { constants, copyFileSync, mkdirSync, readFileSync, renameSync, rmdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { CutPlanSchema, type CutPlan } from "./schema.ts";

/** New plans must still be new after analysis. Stage replacements beside the plan so interrupted
 * writes and linked backups cannot truncate an existing file. */
export async function savePlan(path: string, plan: CutPlan, mode: { backup: string | null } | { editing: CutPlan }) {
  if ("editing" in mode && !mode.editing) throw new Error("Reload the cut before saving an edit.");
  const text = `${JSON.stringify(plan, null, 2)}\n`;
  const tmp = `${path}.${randomUUID()}.tmp`;
  const lock = path + ".lock";
  let locked = false;
  try {
    await writeFile(tmp, text, { flag: "wx" });
    // Even synchronous reads and renames can interleave across review and MCP processes.
    try {
      mkdirSync(lock);
      locked = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new Error(`Another save may be in progress. No changes written. Reload the cut and retry. If all writers have stopped, remove the stale lock at ${lock}.`);
    }
    if ("backup" in mode && !mode.backup) {
      try {
        copyFileSync(tmp, path, constants.COPYFILE_EXCL);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new Error("cut_plan.json already exists. Reload it or use --force to back it up and replace it.");
        throw error;
      }
      return;
    }
    if ("editing" in mode) {
      let current: CutPlan;
      try {
        current = CutPlanSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      } catch (error) {
        throw new Error("Cannot read cut_plan.json. Repair or restore it, then reload the cut. No edits were written.", { cause: error });
      }
      if (JSON.stringify(current) !== JSON.stringify(CutPlanSchema.parse(mode.editing)))
        throw new Error("cut_plan.json changed since this edit began. Reload the cut before editing again.");
    }
    if ("backup" in mode && mode.backup) {
      const copy = `${mode.backup}.${randomUUID()}.tmp`;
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
    if (locked) rmdirSync(lock);
    await rm(tmp, { force: true });
  }
}
