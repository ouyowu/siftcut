import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { generatedFile } from "../src/generated-file.ts";

it("accepts aliases of the workspace but refuses linked outputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "media-"));
  try {
    const work = join(dir, "work"), alias = join(dir, "alias");
    const file = join(work, "review", "a.mp4");
    await mkdir(join(work, "review"), { recursive: true });
    await symlink(work, alias);
    await writeFile(file, "a");
    await expect.soft(generatedFile(alias, "review", file, ".mp4")).resolves.toBe(file);
    await expect.soft(generatedFile(work, "review/", file, ".mp4")).resolves.toBe(file);
    await expect.soft(generatedFile(work, "review", file + ".mp4", ".mp4")).rejects.toThrow(/regenerate/i);
    await symlink(join(work, "review"), join(work, "other"));
    await expect(generatedFile(work, "other", join(work, "other", "a.mp4"), ".mp4")).rejects.toThrow();
    await link(file, join(dir, "copy"));
    await expect(generatedFile(work, "review", file, ".mp4")).rejects.toThrow(/hard link/i);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("asks to regenerate when the media folder itself is gone, not with a bare ENOENT", async () => {
  const dir = await mkdtemp(join(tmpdir(), "media-"));
  try {
    const work = join(dir, "work");
    await mkdir(work);
    await writeFile(join(work, "other.jpg"), "a");
    await expect.soft(generatedFile(work, "contact", join(work, "other.jpg"), ".jpg")).rejects.toThrow(/regenerate/i);
    await expect(generatedFile(join(dir, "gone"), "contact", join(work, "other.jpg"), ".jpg")).rejects.toThrow(/regenerate/i);
  } finally {
    await rm(dir, { recursive: true });
  }
});
