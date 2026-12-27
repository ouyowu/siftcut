import { randomUUID } from "node:crypto";
import { constants, copyFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { CutPlanSchema, type CutPlan } from "./schema.ts";

/** What the lock guards is synchronous and takes milliseconds, so a lock this old was left by a save that was killed
 * while it held it. Without this every later save would be refused until someone removed the folder by hand. */
const LOCK_STALE_MS = 30_000;

/** Takes the lock, or says why not. */
export function takeLock(lock: string) {
  // The lock is a folder (`rm` alone does not remove one), and its age tells a save in progress from a dead one.
  const busy = (age?: number) => new Error(`Another save may be in progress. No changes written. Reload the cut and retry.${age === undefined ? "" : ` The lock folder ${lock} is ${Math.round(age / 1000)} s old; after ${LOCK_STALE_MS / 1000} s it is taken over by itself.`}`);
  try {
    return mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const checkStale = () => {
    let age: number;
    try {
      age = Date.now() - statSync(lock).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw busy();
      throw error;
    }
    if (age < LOCK_STALE_MS) throw busy(age);
  };
  checkStale();
  // Serialize stale takers, then check again: the first may already have installed a fresh lock.
  // A crash during takeover leaves a guard subject to the same expiry rule.
  const guard = lock + ".takeover";
  takeLock(guard);
  try {
    checkStale();
    const aside = `${lock}.${randomUUID()}.stale`;
    try {
      renameSync(lock, aside);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw busy();
      throw error;
    }
    rmSync(aside, { recursive: true, force: true });
    try {
      mkdirSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw busy();
      throw error;
    }
  } finally {
    releaseLock(guard);
  }
}

/** Never throws: what went wrong in the save is what the user must hear, not that its lock stayed behind. */
export function releaseLock(lock: string) {
  try {
    rmSync(lock, { recursive: true, force: true });
  } catch {
    // left behind; taken over after LOCK_STALE_MS
  }
}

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
    takeLock(lock);
    locked = true;
    if ("backup" in mode && !mode.backup) {
      const exists = () => new Error("cut_plan.json already exists. Reload it, or back it up and replace it: --force on the command line, replace: true from the AI director.");
      try {
        // A link appears whole or not at all; a copy that runs out of space leaves half a plan that blocks every later save.
        linkSync(tmp, path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST") throw exists();
        if (code !== "EXDEV" && code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "ENOSYS") throw error;
        try { // disks without hard links (exFAT, some network shares)
          copyFileSync(tmp, path, constants.COPYFILE_EXCL);
        } catch (copyError) {
          if ((copyError as NodeJS.ErrnoException).code === "EEXIST") throw exists();
          // A failed exclusive copy does not give us ownership of the destination.
          throw copyError;
        }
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
        rmSync(copy, { force: true }); // no await while the lock is held
        throw error;
      }
    }
    renameSync(tmp, path);
  } finally {
    // A newly linked plan must have only one name when the next writer sees it.
    try {
      rmSync(tmp, { force: true });
    } finally {
      if (locked) releaseLock(lock);
    }
  }
}
