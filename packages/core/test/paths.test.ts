import { existsSync } from "node:fs";
import { link, symlink, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rejectLinkedOutput, reviewCopyPath, checkSiftcutHome, defaultModelsDir, defaultWorkDir, resolveManifestPath } from "../src/paths.ts";
import { scanFolder } from "../src/scan.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

describe("data locations", () => {
  it("rejects a regular file as the home folder", () => {
    expect(() => checkSiftcutHome({ SIFTCUT_HOME: import.meta.filename })).toThrow(/directory|folder/);
  });

  const home = "/Volumes/Media/SiftCut";

  it("keeps the old defaults when SIFTCUT_HOME is not set", () => {
    expect(defaultWorkDir("/x/旅行素材", {})).toBe("/x/旅行素材/.siftcut");
    expect(defaultModelsDir({})).toBe(join(homedir(), ".cache", "siftcut", "models"));
  });

  it("moves models and analysis under SIFTCUT_HOME", () => {
    expect(defaultModelsDir({ SIFTCUT_HOME: home })).toBe(`${home}/models`);
    expect(defaultWorkDir("/Users/me/Desktop/旅行素材", { SIFTCUT_HOME: home })).toMatch(new RegExp(`^${home}/projects/旅行素材-[0-9a-f]{8}$`));
  });

  it("keeps same-named footage folders apart and is stable", () => {
    const a = defaultWorkDir("/a/trip", { SIFTCUT_HOME: home });
    expect(defaultWorkDir("/b/trip", { SIFTCUT_HOME: home })).not.toBe(a);
    expect(defaultWorkDir("/a/trip/", { SIFTCUT_HOME: home })).toBe(a);
  });

  it("lets SIFTCUT_MODELS_DIR override the models folder", () => {
    expect(defaultModelsDir({ SIFTCUT_HOME: home, SIFTCUT_MODELS_DIR: "/m" })).toBe("/m");
  });
});

describe("resolveManifestPath", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-paths-"));
    await mkdir(join(dir, "footage", ".siftcut"), { recursive: true });
    await writeFile(join(dir, "footage", ".siftcut", "manifest.json"), "{}");
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("accepts the manifest, its work folder, or the footage folder", () => {
    const m = join(dir, "footage", ".siftcut", "manifest.json");
    expect(resolveManifestPath(m, {})).toBe(m);
    expect(resolveManifestPath(join(dir, "footage", ".siftcut"), {})).toBe(m);
    expect(resolveManifestPath(join(dir, "footage"), {})).toBe(m);
    expect(resolveManifestPath(join(dir, "footage"), { SIFTCUT_HOME: "/h" })).toBe(join(defaultWorkDir(join(dir, "footage"), { SIFTCUT_HOME: "/h" }), "manifest.json"));
  });
});

describe("scan with SIFTCUT_HOME", () => {
  let home: string;
  const saved = process.env.SIFTCUT_HOME;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "siftcut-home-"));
    process.env.SIFTCUT_HOME = home;
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.SIFTCUT_HOME;
    else process.env.SIFTCUT_HOME = saved;
    await rm(home, { recursive: true, force: true });
  });

  it("refuses to run when SIFTCUT_HOME is missing (drive unplugged) instead of recreating it on the system disk", async () => {
    process.env.SIFTCUT_HOME = join(home, "not-plugged-in");
    await expect(scanFolder(FOOTAGE_DIR)).rejects.toThrow(/does not exist/);
    expect(existsSync(join(home, "not-plugged-in"))).toBe(false);
    process.env.SIFTCUT_HOME = home;
  });

  it("writes nothing next to the footage", async () => {
    const r = await scanFolder(FOOTAGE_DIR);
    expect(r.manifestPath.startsWith(join(home, "projects"))).toBe(true);
    expect(resolveManifestPath(FOOTAGE_DIR)).toBe(r.manifestPath);
  }, 120_000);
});

it("distinguishes broken home links and detects directory links with a final slash", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paths-"));
  try {
    const file = join(dir, "link");
    await symlink(join(dir, "target"), file);
    expect.soft(() => checkSiftcutHome({ SIFTCUT_HOME: file })).toThrow(/link/i);
    await mkdir(join(dir, "target"));
    expect(() => checkSiftcutHome({ SIFTCUT_HOME: file })).not.toThrow();
    expect(() => rejectLinkedOutput(file + "/")).toThrow(/linked.*choose/i);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("resolves explicit model folders and ignores a blank override", () => {
  expect.soft(defaultModelsDir({ SIFTCUT_MODELS_DIR: " " })).toBe(defaultModelsDir({}));
  expect(defaultModelsDir({ SIFTCUT_MODELS_DIR: "models" })).toBe(join(process.cwd(), "models"));
});

it("keeps distinct review copies for hand-edited ids", () => {
  expect(reviewCopyPath(".", "海")).not.toBe(reviewCopyPath(".", "山"));
  expect(reviewCopyPath(".", "a b")).not.toBe(reviewCopyPath(".", "a_b"));
});

it("reads a models folder pasted with spaces around it", () => {
  expect(defaultModelsDir({ SIFTCUT_MODELS_DIR: " /m " })).toBe("/m");
});

it("says which kind of link it will not overwrite: a hard link shows no arrow in a file listing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "siftcut-links-"));
  try {
    await writeFile(join(dir, "a"), "a");
    await link(join(dir, "a"), join(dir, "hard"));
    await symlink(join(dir, "a"), join(dir, "soft"));
    expect.soft(() => rejectLinkedOutput(join(dir, "hard"))).toThrow(/hard link.*2 names.*choose/is);
    expect(() => rejectLinkedOutput(join(dir, "soft"))).toThrow(/symbolic link.*choose/is);
  } finally {
    await rm(dir, { recursive: true });
  }
});
