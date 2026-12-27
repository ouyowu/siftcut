import { it, expect, vi } from "vitest";
import { mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retireLessons } from "../src/lessons/index.ts";

it("lessons stops heartbeat on error and releases lock", async()=>{
  const dir=await mkdtemp(join(tmpdir(),"siftcut-"));
  const file=join(dir,"lessons.json");
  const start=vi.spyOn(globalThis,"setInterval"),stop=vi.spyOn(globalThis,"clearInterval");
  try {
    await writeFile(file,"{");
    await expect(retireLessons(["L1"],file)).rejects.toThrow();
    const i=start.mock.calls.findIndex(([,ms])=>ms===5000);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(stop).toHaveBeenCalledWith(start.mock.results[i]!.value);
    expect(await readdir(dir)).toEqual(["lessons.json"]);
  } finally {
    start.mockRestore(); stop.mockRestore(); await rm(dir,{recursive:true,force:true});
  }
});

import * as fs from "node:fs/promises";
vi.mock("node:fs/promises", async original=>({...await original<typeof import("node:fs/promises")>()}));
it("rename error after staging clears timer, temporary file and lock",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"siftcut-"));
  const file=join(dir,"lessons.json");
  const lessons=[{id:"L1",kind:"montage",rule:"Rule number L1",because:"b",clipIds:["c"],project:"p",agreed:"yes",addedAt:"2026-12-27T00:00:00.000Z",films:[]}];
  const content=JSON.stringify({schema:"siftcut.lessons",version:1,lessons,declined:[]});
  await writeFile(file,content);
  const fail=vi.spyOn(fs,"rename").mockRejectedValueOnce(new Error("rename failed"));
  const start=vi.spyOn(globalThis,"setInterval"),stop=vi.spyOn(globalThis,"clearInterval");
  try{
    await expect(retireLessons(["L1"],file)).rejects.toThrow("rename failed");
    const i=start.mock.calls.findIndex(([,ms])=>ms===5000);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(stop).toHaveBeenCalledWith(start.mock.results[i]!.value);
    expect(await readdir(dir)).toEqual(["lessons.json"]);
    expect(await fs.readFile(file,"utf8")).toBe(content);
    await retireLessons(["L1"],file);
    expect(await fs.readFile(file,"utf8")).toContain("retiredAt");
  }finally{
    fail.mockRestore(); start.mockRestore(); stop.mockRestore(); await rm(dir,{recursive:true,force:true});
  }
});
