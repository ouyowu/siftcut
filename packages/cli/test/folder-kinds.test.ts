import { it, expect } from "vitest";
import { mkdtemp, writeFile, rm, mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

it("folder checks explain file vs directory mismatches", async () => {
  const dir = await mkdtemp(join(tmpdir(),"siftcut-"));
  try {
    const trip = join(dir,"trip"), file = join(dir,"clip.mp4");
    await mkdir(join(trip,"manifest.json"),{recursive:true});
    await writeFile(file,"test");
    for(const args of [["brief",trip,"--lang","zh","--yes"],["catalog",file]]) {
      const r = spawnSync(process.execPath,["--import","tsx","packages/cli/src/index.ts",...args],
        {encoding:"utf8",env:{...process.env,SIFTCUT_HOME:dir}});
      expect(r.status).toBe(1);
      expect.soft(r.stderr).not.toMatch(/EISDIR|ENOTDIR/);
    }
    expect((await readdir(dir)).sort()).toEqual(["clip.mp4","trip"]);
    expect(await readdir(trip)).toEqual(["manifest.json"]);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
