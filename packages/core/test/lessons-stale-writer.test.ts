import { expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readLessons, retireLessons } from "../src/lessons/index.ts";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
it("a paused writer cannot silently undo a completed retirement", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "siftcut-"));
  const file = join(dir, "lessons.json");
  const lessons = ["L1","L2"].map(id => ({ id, kind: "montage", rule: "Rule number " + id, because: "b",
    clipIds: ["c"], project: "p", agreed: "yes", addedAt: "2026-12-27T00:00:00.000Z", films: [] }));
  await fs.writeFile(file, JSON.stringify({ schema: "siftcut.lessons", version: 1, lessons, declined: [] }));
  const rename = fs.rename;
  const staged = gate();
  const resume = gate();
  const pause = vi.spyOn(fs,"rename").mockImplementationOnce(async (a,b) => {
    staged.resolve();
    await resume.promise;
    await rename(a,b);
  });
  try {
    const first = retireLessons(["L1"],file);
    await Promise.race([staged.promise, first]);
    await new Promise(r => setTimeout(r, 31000));
    const second = retireLessons(["L2"],file);
    const result = await Promise.allSettled([second]);
    resume.resolve();
    const both = [...await Promise.allSettled([first]), ...result];
    const saved = (await readLessons(file)).lessons.map(l => !!l.retiredAt);
    console.log("retirements", both.map(r => r.status), "on disk", saved);
    expect(saved).toEqual(both.map(r => r.status === "fulfilled"));
  } finally {
    resume.resolve();
    pause.mockRestore();
    await fs.rm(dir, {recursive:true,force:true});
  }
}, 50000);
