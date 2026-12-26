import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";

const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", join(import.meta.dirname, "../src/index.ts"), ...args], { encoding: "utf8" });

it.each([
  ["find", "missing", "view", "--limit", "-1"],
  ["transcribe", "missing", "--threads", "1.5"],
  ["montage", "missing", "--length", "NaN"],
  ["go", "missing", "--port", "65536"],
  ["go", "missing", "--music", "song", "--length", "-5"],
])("rejects invalid options before accessing footage (%s %s %s %s)", (...args) => {
  const r = cli(...args);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain(args.at(-2)!);
});

it("does not report a successful scan of an empty folder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "empty-"));
  try {
    await mkdir(join(dir, "trip"));
    await mkdir(join(dir, "work"));
    const manifest = join(dir, "work", "manifest.json");
    await writeFile(manifest, "previous");
    const r = cli("scan", join(dir, "trip"), "--work-dir", join(dir, "work"));
    expect.soft(await readFile(manifest, "utf8")).toBe("previous");
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/No video files.*unchanged.*--recursive/i);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("does not create a misspelled source folder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "typo-"));
  const path = join(dir, "missing");
  try {
    const r = spawnSync(process.execPath, ["--import", "tsx", join(import.meta.dirname, "../src/index.ts"), "scan", path], { env: { ...process.env, SIFTCUT_HOME: "" } });
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(r.status).toBe(1);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("retains the last manifest when no input video could be decoded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "unreadable-"));
  try {
    const trip = join(dir, "trip");
    await mkdir(trip);
    await writeFile(join(trip, "broken.mov"), "broken");
    await writeFile(join(dir, "manifest.json"), "previous");
    const r = cli("scan", trip, "--work-dir", dir);
    expect.soft(r.status).toBe(1);
    expect(await readFile(join(dir, "manifest.json"), "utf8")).toBe("previous");
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("runs the source script from the install instructions without a listening socket", async () => {
  const root = join(import.meta.dirname, "../../..");
  const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const [command, ...args] = scripts.siftcut.split(" ");
  const r = spawnSync(command, [...args, "--version"], { cwd: root, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
});

it("reports an invalid format before writing export files", () => {
  const r = cli("export", "missing", "--format", "mp4");
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/mp4.*nothing was written.*--format all/i);
});
