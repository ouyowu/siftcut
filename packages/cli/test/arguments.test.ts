import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";

const entry = join(import.meta.dirname, "../src/index.ts");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href; // by address, so a command can run in a folder that has no node_modules
const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", entry, ...args], { encoding: "utf8" });
/** The same command in a folder of its own: whatever it writes beside itself is seen, and never lands in the repository. */
const cliIn = (cwd: string, ...args: string[]) => spawnSync(process.execPath, ["--import", tsx, entry, ...args], { encoding: "utf8", cwd, env: { ...process.env, ...(cliHome && { SIFTCUT_HOME: cliHome }) } });
/** Where cliIn's commands keep work folders and models, when a test wants to see what they put there. */
let cliHome: string | undefined;
const everything = (dir: string, under = ""): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [`${under}${e.name}/`, ...everything(join(dir, e.name), `${under}${e.name}/`)] : [`${under}${e.name}`]));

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

it("takes --lang on export as on the other commands", () => {
  const dir = mkdtempSync(join(tmpdir(), "lang-"));
  try {
    const r = cliIn(dir, "export", "missing-folder", "--lang", "zh");
    expect(r.stderr).not.toMatch(/unknown option/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it("says the footage folder is not there, in words, when its name is mistyped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "typo-"));
  try {
    for (const args of [["scan", join(dir, "tripp")], ["go", join(dir, "tripp"), "--music", "song.mp3", "--length", "30"]]) {
      const r = cli(...args);
      expect.soft(r.status, args[0]).toBe(1);
      expect.soft(r.stderr, args[0]).toMatch(/There is no folder .*tripp.*Nothing was written/s);
      expect.soft(r.stderr, args[0]).not.toMatch(/ENOENT|realpath/);
    }
    const zh = cli("scan", join(dir, "tripp"), "--lang", "zh");
    expect.soft(zh.stderr).toMatch(/没有这个文件夹.*tripp.*没有写入任何文件/s);
    expect.soft(zh.stderr).not.toMatch(/There is no folder|ENOENT/);
    expect((await import("node:fs")).readdirSync(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("writes nothing where there is no cut to check: not an export folder beside a mistyped name", () => {
  const dir = mkdtempSync(join(tmpdir(), "nothing-"));
  try {
    for (const command of ["export", "check"]) {
      const r = cliIn(dir, command, "missing-folder");
      expect.soft(r.status, command).toBe(1);
      expect.soft(r.stdout + r.stderr, command).toMatch(/No .*cut_plan\.json/);
      // "Files unchanged" has to be true: before, export/preflight.json was written beside the name that was typed.
      expect.soft(readdirSync(dir), command).toEqual([]);
    }
    // A work folder that is there but has no cut yet is left as it is too.
    const r = cliIn(dir, "check", dir);
    expect.soft(r.status).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// Every command that takes a footage folder, run on a name that is not there and on a folder never scanned. None may
// leave anything: not beside where it was typed, not in the folder, not in SiftCut's own home (work folders, models).
describe("a command that has nothing to work on writes nothing", () => {
  const commands: string[][] = [
    ["scan", "@"], ["transcribe", "@"], ["tag", "@"], ["music", "@", "song.mp3"], ["montage", "@"], ["plan", "@"], ["brief", "@"], ["takes", "@"],
    ["review", "@", "--no-open", "--port", "0"], ["organize", "@"], ["compare", "@", "final.mp4"], ["color", "detect", "@"], ["catalog", "@"],
    ["find", "@", "beach"], ["go", "@"], ["export", "@"], ["check", "@"],
  ];
  it.each(commands.flatMap((c) => [["a folder that is not there", c], ["a folder never scanned", c]] as const))("%s: %j", (kind, command) => {
    const dir = mkdtempSync(join(tmpdir(), "nothing-"));
    cliHome = mkdtempSync(join(tmpdir(), "nothing-home-"));
    try {
      if (kind === "a folder never scanned") mkdirSync(join(dir, "shoot"));
      const r = cliIn(dir, ...command.map((a) => (a === "@" ? (kind === "a folder never scanned" ? "shoot" : "missing-folder") : a)));
      expect.soft(r.status, r.stderr).toBe(1);
      expect.soft(everything(dir).filter((f) => f !== "shoot/")).toEqual([]);
      expect(everything(cliHome)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true });
      rmSync(cliHome, { recursive: true });
      cliHome = undefined;
    }
  }, 60_000);
});

// The commands that work on a scanned folder say in words that the folder is not there, or not scanned: one check for all.
describe("a footage folder that is not there, or not scanned, is said in words", () => {
  const commands: string[][] = [["music", "@", "song.mp3"], ["transcribe", "@"], ["tag", "@"], ["brief", "@"], ["takes", "@"], ["organize", "@"], ["compare", "@", "final.fcpxml"], ["color", "detect", "@"], ["catalog", "@"]];
  it.each(commands)("%s %s %s", (...command) => {
    const dir = mkdtempSync(join(tmpdir(), "words-"));
    cliHome = mkdtempSync(join(tmpdir(), "words-home-"));
    try {
      const run = (target: string, ...more: string[]) => cliIn(dir, ...command.filter(Boolean).map((a) => (a === "@" ? target : a)), ...more);
      const missing = run("tripp");
      expect.soft(missing.stderr).toMatch(/There is no folder .*tripp\. Check the spelling.*Nothing was written\./);
      expect.soft(missing.stderr).not.toMatch(/ENOENT/);
      mkdirSync(join(dir, "shoot"));
      const unscanned = run("shoot");
      expect.soft(unscanned.stderr).not.toMatch(/ENOENT/);
      if (command[0] !== "catalog") expect.soft(unscanned.stderr).toMatch(/has not been scanned.*siftcut scan .*shoot.*Nothing was written\./);
      // In Chinese where the command takes --lang.
      if (["tag", "brief", "organize", "color"].includes(command[0]!)) {
        expect.soft(run("tripp", "--lang", "zh").stderr).toMatch(/没有这个文件夹：.*tripp。请检查拼写.*没有写入任何文件。/);
        expect.soft(run("shoot", "--lang", "zh").stderr).toMatch(/还没有扫描过.*siftcut scan .*shoot.* --lang zh.*没有写入任何文件。/);
      }
    } finally {
      rmSync(dir, { recursive: true });
      rmSync(cliHome!, { recursive: true });
      cliHome = undefined;
    }
  }, 60_000);
});

// SC02-7 (Codex's review): a manifest.json that is not there, in a folder that holds a music.json from before.
it("music leaves the playlist as it is when the manifest it is given is not there", () => {
  const dir = mkdtempSync(join(tmpdir(), "playlist-"));
  try {
    const playlist = join(dir, "music.json");
    const before = JSON.stringify({ schema: "siftcut.playlist", version: 1, songs: [{ schema: "siftcut.music", version: 1, file: "previous.wav", durationSec: 12, bpm: 90, beats: [] }] });
    writeFileSync(playlist, before);
    writeFileSync(join(dir, "song.mp3"), "");
    const r = cliIn(dir, "music", join(dir, "manifest.json"), join(dir, "song.mp3"));
    expect.soft(r.status).toBe(1);
    expect.soft(r.stderr).toMatch(/There is no file .*manifest\.json.*Nothing was written\./);
    expect(readFileSync(playlist, "utf8")).toBe(before);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// A manifest.json that is there but is no manifest (empty, cut short): the same.
it("music leaves the playlist as it is when the manifest cannot be read", () => {
  const dir = mkdtempSync(join(tmpdir(), "playlist-"));
  try {
    const playlist = join(dir, "music.json");
    const before = JSON.stringify({ schema: "siftcut.playlist", version: 1, songs: [{ schema: "siftcut.music", version: 1, file: "previous.wav", durationSec: 12, bpm: 90, beats: [] }] });
    writeFileSync(playlist, before);
    for (const broken of ["", "{", "{}"]) {
      writeFileSync(join(dir, "manifest.json"), broken);
      const r = cliIn(dir, "music", join(dir, "manifest.json"), resolve("fixtures/generated/footage/clip11_quiet_talk.mp4"));
      expect.soft(r.status, JSON.stringify(broken)).toBe(1);
      expect.soft(readFileSync(playlist, "utf8"), JSON.stringify(broken)).toBe(before);
    }
    expect(readdirSync(dir).sort()).toEqual(["manifest.json", "music.json"]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

