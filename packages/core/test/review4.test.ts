import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { preflightCutPlan } from "../src/export/preflight.ts";
import { retireLessons } from "../src/lessons/index.ts";
import { readManifest, scanFolder } from "../src/scan.ts";
import { dropKnownHallucinations, type Word } from "../src/transcribe/whisper.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));

// From a fourth read-only review of the save, scan, export and transcript code. Everything is written under one
// temporary folder, which is also SiftCut's home for these tests.

describe("fourth review", () => {
  let dir: string;
  const home = process.env.SIFTCUT_HOME;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-review4-"));
    process.env.SIFTCUT_HOME = dir;
  });
  afterAll(async () => {
    if (home === undefined) delete process.env.SIFTCUT_HOME;
    else process.env.SIFTCUT_HOME = home;
    await chmod(join(dir, "locked"), 0o755).catch(() => {});
    // The scan that is made to stop leaves ffmpeg at work on the other clip for a moment: it may still be writing here.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  // Guards: whisper's made-up subtitle credit after a sentence that ends in punctuation, or after Latin text. The
  // space that joins the two pieces was counted as part of the credit's own word, so the credit read as mid-phrase.
  it("drops a made-up subtitle credit that follows a finished sentence, and keeps a sentence about subtitles", () => {
    const left = (texts: string[]) => dropKnownHallucinations(texts.map((text, i): Word => ({ text, start: i, end: i + 0.5 }))).map((w) => w.text);
    expect.soft(left(["我们到了。", "中文字幕:CM 李宗盛"])).toEqual(["我们到了。"]);
    expect.soft(left(["OK", "字幕:CM"])).toEqual(["OK"]);
    expect.soft(left(["It is 5", "字幕:CM"])).toEqual(["It is 5"]);
    expect.soft(left(["今天教大家做中文字幕：第一步"])).toEqual(["今天教大家做中文字幕：第一步"]);
    expect(left(["好吃", "中文字幕:CM 李宗盛"])).toEqual(["好吃"]);
  });

  // Guards: a folder that cannot be written must say so. It was reported as "being changed by another SiftCut
  // program", which sends the user waiting for a program that is not there.
  it("says why the lessons file cannot be changed when the reason is not another program", async () => {
    const locked = join(dir, "locked");
    await mkdir(locked);
    await chmod(locked, 0o555);
    const error = await retireLessons(["L1"], join(locked, "lessons.json")).then(() => null, (e: Error) => e);
    await chmod(locked, 0o755);
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).not.toMatch(/another SiftCut program/);
    expect(error!.message).toMatch(/EACCES|EPERM|permission/i);
  });

  // Guards: when the LUT that HDR clips are measured with cannot be made, for any reason, every HDR clip would be
  // left out of the manifest with a warning each, and the scan would count as done.
  it("stops the scan when the measuring LUT cannot be written, whatever the reason", async () => {
    const src = join(dir, "hdr-trip");
    const out = join(dir, "hdr-out");
    await mkdir(src);
    await mkdir(out);
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(src, "sdr.mp4"));
    await copyFile(join(FOOTAGE_DIR, "clip16_hlg.mp4"), join(src, "hlg.mp4"));
    await writeFile(join(out, "luts"), "a file where the luts folder should be");
    await expect(scanFolder(src, { workDir: out })).rejects.toThrow(/luts/);
  }, 120_000);

  it("stages overlapping scans separately and leaves a pre-existing PID link alone", async () => {
    const fs = await import("node:fs/promises");
    const src = join(dir, "scan-trip");
    const workDir = join(dir, "scan-out");
    await mkdir(src);
    await copyFile(join(FOOTAGE_DIR, "clip1_2398.mp4"), join(src, "sdr.mp4"));
    const { manifestPath } = await scanFolder(src, { workDir });
    const other = join(dir, "other");
    await writeFile(other, "mine");
    await fs.symlink(other, manifestPath + "." + process.pid + ".tmp");
    await scanFolder(src, { workDir });
    expect.soft(await fs.readFile(other, "utf8")).toBe("mine");
    const real = fs.rename;
    // Start the second cached scan just before the first publishes its manifest.
    const rename = vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
      await scanFolder(src, { workDir });
      await real(from, to);
    });
    try {
      await scanFolder(src, { workDir });
      expect(rename).toHaveBeenCalledTimes(2);
      expect(await fs.readFile(other, "utf8")).toBe("mine");
      expect((await readManifest(manifestPath)).clips).toHaveLength(1);
      rename.mockRejectedValueOnce(new Error("publish failed"));
      const cleanup = vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("cleanup failed"));
      try {
        await expect(scanFolder(src, { workDir })).rejects.toThrow("publish failed");
      } finally {
        cleanup.mockRestore();
      }
    } finally {
      rename.mockRestore();
    }
  });

  // Guards: "writable" means there is a project to write an answer into. A folder given where the manifest should
  // be is not one, even when a cut_plan.json happens to lie next to it.
  it("does not take a folder for a manifest", async () => {
    const root = join(dir, "not-a-project");
    await mkdir(join(root, "manifest.json"), { recursive: true });
    await writeFile(join(root, "cut_plan.json"), "{}");
    expect((await preflightCutPlan(join(root, "manifest.json"))).writable).toBe(false);
  });
});
