import { execFileSync } from "node:child_process";
import { createEditBrief } from "../src/presets/index.ts";
import * as fs from "node:fs/promises";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { savePlan } from "../src/plan/save.ts";
import type { CutPlan } from "../src/plan/schema.ts";
vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));

it("never replaces an existing cut without a snapshot or forced backup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-"));
  const file = join(dir, "cut_plan.json");
  try {
    await writeFile(file, "mine");
    await expect(savePlan(file, {} as CutPlan, { editing: undefined } as never)).rejects.toThrow(/reload/i);
    await expect(savePlan(file, {} as CutPlan, { backup: null })).rejects.toThrow(/--force/);
    await expect(savePlan(file, {} as CutPlan, { editing: {} as CutPlan })).rejects.toThrow(/cut_plan.json.*repair/i);
    expect(await readFile(file, "utf8")).toBe("mine");
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("does not leave a truncated new plan when the write runs out of space", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-"));
  const file = join(dir, "cut_plan.json");
  const write = vi.spyOn(fs, "writeFile").mockImplementationOnce(async (target) => {
    await writeFile(target, "{");
    throw new Error("ENOSPC");
  });
  try {
    await expect(savePlan(file, {} as CutPlan, { backup: null })).rejects.toThrow("ENOSPC");
    expect(await fs.readdir(dir)).toEqual([]);
  } finally {
    write.mockRestore();
    await rm(dir, { recursive: true });
  }
});

it("admits only one of two processes editing the same snapshot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-race-"));
  const file = join(dir, "cut_plan.json");
  const { params } = createEditBrief("explainer", { topic: "Cameras", audience: "beginner" });
  const original = { schema: "siftcut.cut_plan", version: 1, createdAt: "original", briefPresetId: "explainer",
    params, targetDurationSec: null, segments: [], dropped: [], keepPauses: [], pauses: [], totalDurationSec: 0 };
  // Run the other writer exactly between the first writer's stale check and rename.
  const worker = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { execFileSync } from "node:child_process";
    import { savePlan } from "${new URL("../src/plan/save.ts", import.meta.url).href}";
    const [file, name] = process.argv.slice(1);
    const editing = JSON.parse(fs.readFileSync(file, "utf8"));
    if (name === "first") {
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to === file) process.stdout.write(execFileSync(process.execPath, [...process.execArgv, file, "second"]));
        rename(from, to);
      };
      syncBuiltinESMExports();
    }
    try {
      await savePlan(file, { ...editing, createdAt: name }, { editing });
      console.log(name + " saved");
    } catch (e) {
      if (!/reload/i.test(e.message)) throw e;
      console.log(name + " refused");
    }
  `;
  try {
    await writeFile(file, JSON.stringify(original));
    const result = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", worker, file, "first"], { encoding: "utf8" });
    expect(result.trim().split("\n")).toEqual(["second refused", "first saved"]);
    expect(JSON.parse(await readFile(file, "utf8")).createdAt).toBe("first");
    expect(await fs.readdir(dir)).toEqual(["cut_plan.json"]);
  } finally {
    await rm(dir, { recursive: true });
  }
});
