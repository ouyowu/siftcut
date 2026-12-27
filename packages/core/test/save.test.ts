import { execFileSync } from "node:child_process";
import { createEditBrief } from "../src/presets/index.ts";
import * as fs from "node:fs/promises";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { savePlan } from "../src/plan/save.ts";
import type { CutPlan } from "../src/plan/schema.ts";
vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));
vi.mock("node:fs", async (original) => ({ ...await original<typeof import("node:fs")>() }));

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

it("takes over a lock left by a save that died, and still honours a fresh one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-lock-"));
  const file = join(dir, "cut_plan.json");
  const lock = file + ".lock";
  try {
    // A fresh lock is another program in the middle of its save: refuse, write nothing.
    await mkdir(lock);
    // It names the lock for what it is (a folder: `rm` alone will not remove it) and says how old it is.
    await expect(savePlan(file, {} as CutPlan, { backup: null })).rejects.toThrow(/Another save may be in progress.*lock folder.*\d+ s old.*30 s/s);
    expect((await fs.readdir(dir)).sort()).toEqual(["cut_plan.json.lock"]);
    // The same lock a minute later: its owner was killed while it held it. Saves must not stay refused for good.
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    await savePlan(file, {} as CutPlan, { backup: null });
    expect((await fs.readdir(dir)).sort()).toEqual(["cut_plan.json"]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({});
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("names both ways to replace a cut that already exists, the command's and the AI director's", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-"));
  const file = join(dir, "cut_plan.json");
  try {
    await writeFile(file, "mine");
    await expect(savePlan(file, {} as CutPlan, { backup: null })).rejects.toThrow(/--force.*replace: true/s);
    expect(await readFile(file, "utf8")).toBe("mine");
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("puts a first cut in place whole: a link to the finished file, never a copy that can stop half way", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-"));
  const file = join(dir, "cut_plan.json");
  const copy = vi.spyOn(await import("node:fs"), "copyFileSync");
  try {
    await savePlan(file, {} as CutPlan, { backup: null });
    expect(copy).not.toHaveBeenCalled();
    expect(await fs.readdir(dir)).toEqual(["cut_plan.json"]);
    expect((await fs.stat(file)).nlink).toBe(1);
  } finally {
    copy.mockRestore();
    await rm(dir, { recursive: true });
  }
});


it("still says why a save was refused when its lock cannot be removed, and leaves no temporary file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save-"));
  const file = join(dir, "cut_plan.json");
  const sync = await import("node:fs");
  const real = sync.rmSync;
  const release = vi.spyOn(sync, "rmSync").mockImplementation((path, options) => {
    if (String(path).endsWith(".lock")) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    return real(path, options);
  });
  try {
    await writeFile(file, "mine");
    await expect(savePlan(file, {} as CutPlan, { backup: null })).rejects.toThrow(/already exists/);
    expect((await fs.readdir(dir)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(await readFile(file, "utf8")).toBe("mine");
  } finally {
    release.mockRestore();
    await rm(dir, { recursive: true });
  }
});
