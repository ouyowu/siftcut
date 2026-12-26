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
