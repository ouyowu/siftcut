import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { placedMarkers } from "../src/export/markers-edl.ts";
import { seamSection, writeSeams } from "../src/export/seams.ts";
import { placeTitles } from "../src/export/titles.ts";
import { parseFps, formatTimecode, type Timeline } from "../src/export/timeline.ts";
import { rat } from "../src/time/rational.ts";

const piece = { offset: 0n, duration: 1n, sourceFrame: 0n, media: { clipId: "x", fps: rat(25n) }, markers: [{ at: 0n, color: "" }] };
const t = { pieces: [piece, piece], duration: 2n, fps: rat(25n) } as unknown as Timeline;
it("never writes negative markers or an empty colour", () => {
  expect.soft(placedMarkers({ ...t, duration: -1n })).toEqual([]);
  expect(placedMarkers(t)[0]?.color).toBe("Green");
});
it("avoids negative frame requests and reports seam conflicts without removing folders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "seams-"));
  try {
    const tools = { ffmpeg: "false" };
    await expect.soft(writeSeams("preview", { ...t, duration: 0n }, dir, tools)).resolves.toEqual([]);
    const seams = await writeSeams("preview", t, dir, { ffmpeg: "true" });
    expect.soft(seamSection(seams, String, String).join(" ")).not.toContain("No preview was made");
    await mkdir(join(dir, "seams-1.jpg"));
    await expect(writeSeams(null, t, dir, tools)).rejects.toThrow(/move.*seams-1/i);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("distinguishes titles whose text maps to the same file", () => {
  const titles = ["A/B", "A:B", "A/B"].map((text) => ({ kind: "place" as const, text, reason: "label", over: { clipId: "x", at: 0 } }));
  const names = placeTitles({ titles }, new Map(), t).map((p) => p.file);
  expect(new Set(names).size).toBe(2);
  expect(names[0]).toBe(names[2]);
});
it("rejects rates which round to zero frames per second before writing timecodes", () => {
  expect(() => formatTimecode(1n, parseFps("1/10"), false)).toThrow(/frame rate/);
});

it("takes a frame rate a timeline can have and no other", () => {
  expect.soft(parseFps("15.0")).toEqual(rat(15n));
  expect.soft(parseFps("12")).toEqual(rat(12n));
  expect.soft(parseFps("29.97")).toEqual(rat(30000n, 1001n));
  for (const bad of ["1/2", "0.5", "1000000", "241", "0", "-25", "abc"]) expect.soft(() => parseFps(bad), bad).toThrow(/frame rate/);
});
