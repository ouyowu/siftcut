import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readlink, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));
import { chapterLines, chaptersOf } from "../src/export/review.ts";
import type { CutPlan } from "../src/plan/schema.ts";
import { checkOutline, checkSeries, dropInvented, makeCatalog, readCatalog, readOutline, saveSeries, seriesDir, type Catalog, type Episode, type SeriesInput } from "../src/series/index.ts";

const clip = (id: string, min = 5) => ({ id, file: `/f/${id}.mp4`, relPath: `${id}.mp4`, durationSec: min * 60, recordedAt: null, hasAudio: true, sheet: 1, tile: 1, opening: null });
const CATALOG: Catalog = { schema: "siftcut.catalog", version: 1, footageDir: "/f", sheets: [], clips: ["plane", "hotel", "drone", "lunch", "board", "dinner", "advice"].map((id) => clip(id)) };
const section = (title: string, clips: string[], order: "time" | "chosen" = "time") => ({ title, point: "p", order, clips });
const episode = (kind: Episode["kind"], ...sections: Episode["sections"]): Episode => ({ id: "ep01", title: "T", kind, promise: "p", hook: "h", sections });
const check = (episodes: Episode[], unused: { clips: string[]; reason: string }[] = []) => checkSeries({ episodes, unused }, CATALOG).problems.map((p) => p.message);

describe("a series plan", () => {
  const rest = [{ clips: ["plane", "hotel", "advice"], reason: "other film" }];
  it("gives every clip one place or a reason to have none", () => {
    expect(check([episode("topics", section("Air", ["drone"]), section("Boards", ["board"]), section("Food", ["lunch", "dinner"]))], rest)).toEqual([]);
    expect(check([episode("topics", section("Air", ["drone"]), section("Food", ["lunch", "drone", "cake"]))], rest)).toEqual([
      expect.stringContaining("drone is already in ep01, section 1"),
      expect.stringContaining('no clip "cake"'),
      expect.stringContaining("2 clips have no place: board, dinner"),
    ]);
  });

  it("lets a journey only go forward, and topics cross the days", () => {
    const back = [section("Food", ["lunch", "dinner"]), section("Air", ["drone"])];
    expect(check([episode("topics", ...back)], [{ clips: ["plane", "hotel", "advice", "board"], reason: "r" }])).toEqual([]);
    expect(check([episode("journey", ...back)], [{ clips: ["plane", "hotel", "advice", "board"], reason: "r" }])).toEqual([expect.stringContaining("a journey goes forward")]);
  });

  it("does not tell a subject in two goes", () => {
    expect(check([episode("topics", section("Food", ["lunch"]), section("Air", ["drone"]), section("Food", ["dinner"]))], [{ clips: ["plane", "hotel", "advice", "board"], reason: "r" }])).toEqual([expect.stringContaining("same title")]);
  });
});

describe("a cut against its outline", () => {
  const outline = episode("topics", section("Boards", ["board1", "board2"]), section("Food", ["lunch", "dinner"], "chosen"));
  const manifest = { clips: ["lunch", "board1", "dinner", "board2"].map((id, i) => ({ id, creationTime: { valid: true, value: `2026-03-1${i}T00:00:00.000Z` } })) } as never;
  const seg = (clipId: string, section?: string, more: object = {}) => ({ clipId, start: 0, end: 5, ...(section && { section }), ...more });
  const wrong = (...segments: object[]) => checkOutline({ segments } as unknown as CutPlan, outline, manifest).map((p) => p.message);

  it("accepts sections told one after the other, with hook shots from anywhere first", () => {
    expect(wrong(seg("dinner", undefined, { hook: true }), seg("board1", "Boards"), seg("board2", "Boards"), seg("dinner", "Food"), seg("lunch", "Food"))).toEqual([]);
  });
  it("refuses meal, board, meal", () => {
    expect(wrong(seg("board1", "Boards"), seg("lunch", "Food"), seg("board2", "Boards"), seg("dinner", "Food"))).toEqual([expect.stringContaining('"Boards" comes back after "Food"')]);
  });
  it("refuses a clip under another subject, a shot without a section, the wrong order, an empty section", () => {
    expect(wrong(seg("board2", "Boards"), seg("lunch", "Boards"), seg("board1", "Boards"), seg("dinner"))).toEqual([
      expect.stringContaining('lunch belongs to "Food"'),
      expect.stringContaining("plays in recording order"),
      expect.stringContaining("say which section"),
      expect.stringContaining('nothing plays for "Food"'),
    ]);
  });

  it("makes a chapter where each section begins, and YouTube's lines from them", () => {
    const segments = [seg("dinner", undefined, { hook: true }), seg("board1", "Boards"), seg("board2", "Boards"), seg("lunch", "Food")] as never;
    expect(chaptersOf({ segments })).toEqual([{ segment: 1, title: "Boards" }, { segment: 3, title: "Food" }]);
    expect(chapterLines([{ at: 12.4, title: "Boards" }, { at: 3725, title: "Food" }], "Intro")).toBe("0:00 Intro\n0:12 Boards\n1:02:05 Food\n");
    // YouTube wants the first at 0:00 and 10 s between them: a short hook belongs to the first section.
    expect(chapterLines([{ at: 6, title: "Boards" }, { at: 65, title: "Food" }], "Intro")).toBe("0:00 Boards\n1:05 Food\n");
    expect(chapterLines([], "Intro")).toBeNull();
  });
});

describe("what was heard for the catalogue", () => {
  it("leaves out a line whisper wrote into clip after clip, not one said twice", () => {
    const clip = (id: string, opening: string | null, later?: string) => ({ id, opening, ...(later && { later }) });
    const clips = [clip("a", "I can see you", "The hotel"), clip("b", "I can see you"), clip("c", "Here we are", "I can see you"), clip("d", "Take two"), clip("e", "Take two"), clip("f", null)];
    dropInvented(clips);
    expect(clips).toEqual([clip("a", null, "The hotel"), clip("b", null), clip("c", "Here we are"), clip("d", "Take two"), clip("e", "Take two"), clip("f", null)]);
  });
});

describe("a catalogue of real files", () => {
  let dir: string;
  let home: string | undefined;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-series-"));
    home = process.env.SIFTCUT_HOME;
    process.env.SIFTCUT_HOME = join(dir, "home");
    await mkdir(join(dir, "home"));
    await mkdir(join(dir, "trip", "drone"), { recursive: true });
    const make = (file: string, created: string, sec: number) =>
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc2=s=320x180:r=25:d=${sec}`, "-metadata", `creation_time=${created}`, "-c:v", "libx264", "-preset", "ultrafast", join(dir, "trip", file)]);
    // Cameras write UTC; the first two names say the place's time is 8 hours on.
    make("DJI_20260318120000_0001_D.MP4", "2026-03-18T04:00:00Z", 2);
    make("DJI_20260318150000_0002_D.MP4", "2026-03-18T07:00:00Z", 4);
    make("IMG_9.MOV", "2026-03-18T05:00:00Z", 1);
    make("drone/IMG_9.MOV", "2026-03-18T06:00:00Z", 3);
    await copyFile(join(dir, "trip", "IMG_9.MOV"), join(dir, "trip", "IMG_9 copy.MOV"));
  });
  afterAll(async () => {
    if (home === undefined) delete process.env.SIFTCUT_HOME;
    else process.env.SIFTCUT_HOME = home;
    await rm(dir, { recursive: true, force: true });
  });

  it("lists every clip in recording order on the place's clock, writes sheets, knows copies, leaves the footage alone", async () => {
    const before = await readdir(join(dir, "trip"));
    const { catalog } = await makeCatalog(join(dir, "trip"));
    expect(catalog.clips.map((c) => [c.id, c.recordedAt, !!c.copyOf])).toEqual([
      ["DJI_20260318120000_0001_D", "2026-03-18 12:00", false],
      ["IMG_9", "2026-03-18 13:00", false],
      ["IMG_9-copy", "2026-03-18 13:00", true],
      ["drone__IMG_9", "2026-03-18 14:00", false],
      ["DJI_20260318150000_0002_D", "2026-03-18 15:00", false],
    ]);
    const size = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", join(dir, "home", "projects", (await readdir(join(dir, "home", "projects")))[0]!, "series", catalog.sheets[0]!)]).toString().trim();
    expect(size).toBe("1944,260");
    expect(await readdir(join(dir, "trip"))).toEqual(before);
  });

  it("makes a folder of links per episode, with the outline in the ids scan will use", async () => {
    const plan: SeriesInput = {
      episodes: [{ id: "ep01-air", title: "From the air", kind: "topics", promise: "p", hook: "h", sections: [section("Bay", ["drone__IMG_9", "IMG_9"]), section("Boats", ["DJI_20260318120000_0001_D"])] }],
      unused: [{ clips: ["IMG_9-copy"], reason: "a copy" }],
    };
    expect((await saveSeries(join(dir, "trip"), plan)).problems).toEqual([expect.objectContaining({ message: expect.stringContaining("DJI_20260318150000_0002_D") })]);
    plan.unused![0]!.clips.push("DJI_20260318150000_0002_D");
    const { problems, episodes } = await saveSeries(join(dir, "trip"), plan);
    expect(problems).toEqual([]);
    const folder = episodes[0]!.folder;
    expect((await readdir(folder)).sort()).toEqual(["DJI_20260318120000_0001_D.MP4", "IMG_9.MOV", "drone__IMG_9.MOV", "outline.json"]);
    expect(await readlink(join(folder, "drone__IMG_9.MOV"))).toBe(join(dir, "trip", "drone", "IMG_9.MOV"));
    const outline = (await readOutline(folder))!;
    expect(outline.sections.map((s) => s.clips)).toEqual([["drone__IMG_9", "IMG_9"], ["DJI_20260318120000_0001_D"]]);
    const { clips } = await readCatalog(join(dir, "trip"));
    expect(clips).toHaveLength(5);
    const text = await readFile(join(folder, "..", "..", "series.md"), "utf8");
    expect(text).toContain("| 1 | Bay |");
    expect(existsSync(join(folder, "..", "..", "series_plan.json"))).toBe(true);

    // A file gone since the catalogue: said, and nothing written. Its link would lead nowhere and the outline name no clip.
    const boat = join(dir, "trip", "DJI_20260318120000_0001_D.MP4");
    const written = await readFile(join(folder, "outline.json"), "utf8");
    await rename(boat, `${boat}.away`);
    expect((await saveSeries(join(dir, "trip"), plan)).problems).toEqual([{ at: "episodes[0]", message: expect.stringContaining(boat) }]);
    expect(await readFile(join(folder, "outline.json"), "utf8")).toBe(written);
    await rename(`${boat}.away`, boat);

    // Saved again with a clip taken out: its link goes, files that are not links stay.
    await writeFile(join(folder, "notes.txt"), "mine");
    plan.episodes[0]!.sections[0]!.clips = ["IMG_9"];
    plan.unused![0]!.clips.push("drone__IMG_9");
    expect((await saveSeries(join(dir, "trip"), plan)).problems).toEqual([]);
    expect((await readdir(folder)).sort()).toEqual(["DJI_20260318120000_0001_D.MP4", "IMG_9.MOV", "notes.txt", "outline.json"]);
    expect(existsSync(join(dir, "trip", "drone", "IMG_9.MOV"))).toBe(true);

    const real = join(folder, "IMG_9.MOV");
    await rm(real);
    await writeFile(real, "the only copy");
    await expect(saveSeries(join(dir, "trip"), plan)).rejects.toThrow(/IMG_9.MOV/);
    expect(await readFile(real, "utf8")).toBe("the only copy");
  });

  it("has no outline in an ordinary folder", async () => {
    await writeFile(join(dir, "trip", "notes.txt"), "x");
    expect(await readOutline(join(dir, "trip"))).toBeNull();
  });
});

describe("catalogue edge cases", () => {
  it("handles a percent in the temporary path and moved or colliding filenames", async () => {
    const dir = await mkdtemp(join(tmpdir(), "catalog-"));
    const trip = join(dir, "trip");
    try {
      vi.stubEnv("SIFTCUT_HOME", dir);
      const tmp = join(dir, "100%");
      await mkdir(tmp);
      vi.stubEnv("TMPDIR", tmp);
      await mkdir(join(trip, "a"), { recursive: true });
      await expect.soft(makeCatalog(trip)).rejects.toThrow(/choose|check/i);
      const src = join(trip, "a", "x.mp4");
      await writeFile(src, "not a video");
      await expect(makeCatalog(trip)).rejects.toThrow(/readable video/i);
      await rm(src);
      const make = (path: string, n: number) => execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:d=" + n, path]);
      make(src, 1);
      const save = async () => {
        const { catalog } = await makeCatalog(trip);
        const plan = { episodes: [episode("topics", section("Shots", catalog.clips.map((c) => c.id)))] };
        return (await saveSeries(trip, plan)).episodes[0]!.folder;
      };
      const folder = await save();
      const series = join(folder, "..", "..");
      await rename(series, series + ".bak");
      const linked = join(dir, "linked");
      await mkdir(join(linked, "sheets"), { recursive: true });
      await writeFile(join(linked, "sheets", "only.txt"), "mine");
      await symlink(linked, series);
      await expect(makeCatalog(trip)).rejects.toThrow(/linked/);
      expect(await readFile(join(linked, "sheets", "only.txt"), "utf8")).toBe("mine");
      await rm(series);
      await rename(series + ".bak", series);
      const outside = join(dir, "outside");
      await mkdir(outside);
      await rename(folder, folder + ".old");
      await symlink(outside, folder);
      await expect(save()).rejects.toThrow(/linked/);
      expect(await readdir(outside)).toEqual([]);
      await rm(folder);
      await rename(folder + ".old", folder);
      await mkdir(join(trip, "b"));
      const moved = join(trip, "b", "x.mp4");
      await rename(src, moved);
      await save();
      expect(await readlink(join(folder, "x.mp4"))).toBe(moved);
      make(src, 2);
      await mkdir(join(trip, "other"));
      make(join(trip, "other", "a__x.mp4"), 3);
      await save();
      expect((await readdir(folder)).filter((f) => f.endsWith(".mp4"))).toHaveLength(3);
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true });
    }
  });
});

it("says why the save failed and what could not be put back, when the rollback fails too", async () => {
  const trip = await mkdtemp(join(tmpdir(), "series-undo-"));
  const fsp = await import("node:fs/promises");
  const real = fsp.rename;
  // Putting the old series_plan.json back fails: everything else is undone.
  const stuck = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (String(from).includes(".series-save") && String(to).endsWith("series_plan.json")) throw new Error("EBUSY: the old plan could not be moved back");
    return real(from, to);
  });
  try {
    vi.stubEnv("SIFTCUT_HOME", trip);
    const out = seriesDir(trip);
    await mkdir(out, { recursive: true });
    const clips = ["a", "b"].map((id) => ({ ...clip(id), file: join(trip, id + ".mp4") }));
    for (const c of clips) await writeFile(c.file, c.id);
    await writeFile(join(out, "catalog.json"), JSON.stringify({ ...CATALOG, footageDir: trip, clips }));
    const save = (a: string, b: string) => saveSeries(trip, { episodes: [a, b].map((id, i) => ({ ...episode("subject", section(id, [id])), id: "ep" + i })) });
    await save("a", "b");
    await rm(join(out, "series.md"));
    await mkdir(join(out, "series.md")); // the last write fails
    const error = await save("b", "a").catch((e: Error) => e) as Error;
    // One message a command line or an AI client shows whole: why the save failed, and what is still out of place.
    expect.soft(error.message).toMatch(/series\.md/);
    expect.soft(error.message).toMatch(/could not be moved back/);
    expect.soft(error.message).toMatch(/\.series-save/);
    // The old plan is still in the backups, under a name that says what it is.
    await fsp.utimes(join(out, ".series-save"), 1, 1);
    await expect(save("a", "b")).rejects.toThrow(/check the backups/);
    expect((await readdir(join(out, ".series-save"))).some((n) => n.endsWith("series_plan.json"))).toBe(true);
  } finally {
    stuck.mockRestore();
    vi.unstubAllEnvs();
    await rm(trip, { recursive: true });
  }
});

it("rolls back both episodes and the plan if the final summary cannot be written", async () => {
  const trip = await mkdtemp(join(tmpdir(), "series-save-"));
  try {
    vi.stubEnv("SIFTCUT_HOME", trip);
    const out = seriesDir(trip);
    await mkdir(out, { recursive: true });
    const clips = ["a", "b"].map((id) => ({ ...clip(id), file: join(trip, id + ".mp4") }));
    for (const c of clips) await writeFile(c.file, c.id);
    await writeFile(join(out, "catalog.json"), JSON.stringify({ ...CATALOG, footageDir: trip, clips }));
    const save = (a: string, b: string) => saveSeries(trip, { episodes: [a, b].map((id, i) =>
      ({ ...episode("subject", section(id, [id])), id: "ep" + i })) });
    const check = await saveSeries(trip, { episodes: [episode("subject", section("all", ["a", "b"]))] }, { checkOnly: true });
    expect(check.problems).toEqual([]);
    expect(await readdir(out)).toEqual(["catalog.json"]);
    const { episodes } = await save("a", "b");
    const plan = join(out, "series_plan.json");
    const before = await readFile(plan, "utf8");
    const summary = join(out, "series.md");
    await rm(summary);
    await mkdir(summary);
    await expect(save("b", "a")).rejects.toThrow(/series.md/);
    expect.soft(await readFile(plan, "utf8")).toBe(before);
    for (const [i, c] of clips.entries()) {
      const folder = episodes[i]!.folder;
      expect.soft((await readOutline(folder))!.sections[0]!.clips).toEqual([c.id]);
      expect.soft(await readdir(folder)).toContain(c.id + ".mp4");
      expect(await readFile(c.file, "utf8")).toBe(c.id);
    }
    expect(await readdir(summary)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await rm(trip, { recursive: true });
  }
});

it("rolls back if a clip disappears after linking but before the episode scan", async () => {
  const trip = await mkdtemp(join(tmpdir(), "series-missing-"));
  const fsp = await import("node:fs/promises");
  const real = fsp.symlink;
  const link = vi.spyOn(fsp, "symlink");
  try {
    vi.stubEnv("SIFTCUT_HOME", trip);
    const out = seriesDir(trip);
    await mkdir(out, { recursive: true });
    const file = join(trip, "a.mp4");
    await writeFile(file, "a");
    await writeFile(join(out, "catalog.json"), JSON.stringify({ ...CATALOG, footageDir: trip, clips: [{ ...clip("a"), file }] }));
    link.mockImplementationOnce(async (target, path) => {
      await real(target, path);
      await rename(file, file + ".moved");
    });
    await expect(saveSeries(trip, { episodes: [episode("subject", section("A", ["a"]))] })).rejects.toThrow(/a\.mp4.*ep01/);
    expect(await readdir(out)).toEqual(["catalog.json"]);
  } finally {
    link.mockRestore();
    vi.unstubAllEnvs();
    await rm(trip, { recursive: true });
  }
});

it("reports failed cleanup after rollback and lets a later series save proceed", async () => {
  const trip = await mkdtemp(join(tmpdir(), "series-cleanup-"));
  const fsp = await import("node:fs/promises");
  const real = fsp.rm;
  const cleanup = vi.spyOn(fsp, "rm").mockImplementation(async (path, options) => {
    if (String(path).includes(".series-save")) throw new Error("EBUSY removing lock");
    await real(path, options);
  });
  try {
    vi.stubEnv("SIFTCUT_HOME", trip);
    const out = seriesDir(trip);
    await mkdir(out, { recursive: true });
    const file = join(trip, "a.mp4");
    await writeFile(file, "a");
    await writeFile(join(out, "catalog.json"), JSON.stringify({ ...CATALOG, footageDir: trip, clips: [{ ...clip("a"), file }] }));
    const save = () => saveSeries(trip, { episodes: [episode("subject", section("A", ["a"]))] });
    await mkdir(join(out, "series.md"));
    await expect(save()).rejects.toThrow(/series\.md.*\.series-save.*EBUSY/);
    cleanup.mockRestore();
    await rm(join(out, "series.md"), { recursive: true });
    expect((await save()).episodes).toHaveLength(1);
  } finally {
    cleanup.mockRestore();
    vi.unstubAllEnvs();
    await rm(trip, { recursive: true });
  }
});
