import { existsSync, readFileSync } from "node:fs";
import { symlink, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { compareWithFinished } from "../src/compare/index.ts";
import { getMontage, replaceShots } from "../src/director/montage.ts";
import { exportCutPlan } from "../src/export/index.ts";
import { MAX_LESSONS, checkLessonIds, getLessons, lessonRecord, lessonsFor, readLessons, recordLessons, retireLessons, saveLessons } from "../src/lessons/index.ts";
import type { CutPlan } from "../src/plan/schema.ts";
import { readCutPlan } from "../src/plan/index.ts";
import { PACING_TABLE } from "../src/presets/index.ts";
import { scanFolder } from "../src/scan.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

// Rules the user agreed to after one film, given to the director on the next, and counted against the finished film.

describe("lessons", () => {
  let dir: string;
  let manifestPath: string;
  let ids: string[];
  let plan: CutPlan;
  let file: string;
  const before = process.env.SIFTCUT_HOME;
  const lesson = (rule: string) => ({ rule, because: "The user swapped two of them.", clipIds: [ids[0]!], agreed: "对，记下来" });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "siftcut-lessons-"));
    // The default file is $SIFTCUT_HOME/lessons.json: never the developer's own.
    process.env.SIFTCUT_HOME = dir;
    file = join(dir, "lessons.json");
    const work = join(dir, "work");
    await mkdir(work);
    const scanned = await scanFolder(FOOTAGE_DIR, { workDir: work });
    manifestPath = scanned.manifestPath;
    const usable = scanned.manifest.clips.filter((c) => c.video && c.durationSec > 3 && c.status === "candidate").slice(0, 4);
    ids = usable.map((c) => c.id);
    plan = {
      schema: "siftcut.cut_plan", version: 1, createdAt: "2026-12-23T00:00:00Z", briefPresetId: "montage",
      params: { pacing: "standard", ...PACING_TABLE.standard, dropRetakes: false, keepFillers: true, order: "time", targetDurationSec: null, aspect: "16:9" },
      targetDurationSec: null, kind: "montage",
      segments: ids.slice(0, 3).map((clipId) => ({ clipId, sentenceIds: [], start: 0.5, end: 2.5, reason: "Picked.", confidence: 0.7, takeRank: null, alternatives: [], review: false })),
      dropped: scanned.manifest.clips.filter((c) => !ids.slice(0, 3).includes(c.id)).map((c) => ({ clipId: c.id, sentenceIds: [], reason: "Not used." })),
      keepPauses: [], pauses: [], totalDurationSec: 6,
    };
  }, 120_000);
  beforeEach(async () => {
    await rm(file, { force: true });
    await writeFile(join(dir, "work", "cut_plan.json"), JSON.stringify(plan));
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.SIFTCUT_HOME;
    else process.env.SIFTCUT_HOME = before;
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps a linked temporary file intact, respects consent and retires only on success", async () => {
    const original = join(dir, "original");
    await writeFile(original, "mine");
    await symlink(original, file + ".tmp");
    const rule = lesson("Give the last shot time.");
    await expect(saveLessons(manifestPath, { add: [{ ...rule, agreed: "" }] })).rejects.toThrow();
    expect(existsSync(file)).toBe(false);
    await saveLessons(manifestPath, { decline: [rule.rule] });
    expect.soft(readFileSync(original, "utf8")).toBe("mine");
    await saveLessons(manifestPath, { add: [rule] });
    expect((await readLessons()).declined).toEqual([]);
    const saved = readFileSync(file);
    expect((await saveLessons(manifestPath, { retire: ["L1"], add: [{ ...rule, clipIds: ["gone"] }] })).saved).toBe(false);
    expect(readFileSync(file)).toEqual(saved);
    await retireLessons(["L1"]);
    expect((await readLessons()).lessons[0]!.retiredAt).toBeTruthy();
  });

  it("keeps both changes when two programs change the lessons at the same moment", async () => {
    const two = join(dir, "two.json");
    const one = (id: string) => ({ id, kind: "montage", rule: `Rule number ${id} for the test.`, because: "b", clipIds: ["c"], project: "p", agreed: "yes", addedAt: "2026-12-27T00:00:00.000Z", films: [] });
    await writeFile(two, JSON.stringify({ schema: "siftcut.lessons", version: 1, lessons: [one("L1"), one("L2")], declined: [] }));
    await Promise.all([retireLessons(["L1"], two), retireLessons(["L2"], two)]);
    expect((await readLessons(two)).lessons.map((l) => !!l.retiredAt)).toEqual([true, true]);
    expect(existsSync(two + ".lock")).toBe(false);
  });

  it("saves what the user agreed to, for that kind of film only, and gives it to the director", async () => {
    expect((await getMontage(manifestPath)).lessons).toEqual([]);
    const r = await saveLessons(manifestPath, { add: [lesson("No screens of ordering machines.")], decline: ["Never open on a crowd."] });
    expect(r).toMatchObject({ problems: [], saved: true, file });
    expect((await getMontage(manifestPath)).lessons).toEqual([{ id: "L1", rule: "No screens of ordering machines.", record: null }]);
    expect(await lessonsFor("explainer")).toEqual([]);
    expect(await getLessons(manifestPath)).toMatchObject({ kind: "montage", declined: ["Never open on a crowd."], changes: null });
    expect((await readLessons()).lessons[0]).toMatchObject({ agreed: "对，记下来", project: "work", clipIds: [ids[0]] });
  });

  it("writes nothing with a problem: an unknown clip, the same rule again, too many", async () => {
    expect((await saveLessons(manifestPath, { add: [{ ...lesson("No screens at all."), clipIds: ["nope"] }] })).problems[0]!.message).toBe("no clip nope");
    expect(existsSync(file)).toBe(false);
    await saveLessons(manifestPath, { add: [lesson("No screens of machines."), lesson("Hold a view for longer."), lesson("End on people, not doors.")] });
    const saved = readFileSync(file, "utf8");
    expect((await saveLessons(manifestPath, { add: [lesson("no screens of machines")] })).problems.map((p) => p.message)).toContain("L1 already says this");
    expect((await saveLessons(manifestPath, { add: [lesson("Something else entirely.")] })).problems[0]!.message).toContain("at most 3");
    expect(readFileSync(file, "utf8")).toBe(saved);
    // The limit for the kind counts all films.
    const all = await readLessons();
    const many = Array.from({ length: MAX_LESSONS }, (_, i) => ({ ...all.lessons[0]!, id: `L${i + 1}`, rule: `Rule number ${i + 1}.`, project: `p${i}` }));
    await writeFile(file, JSON.stringify({ ...all, lessons: many }));
    expect((await saveLessons(manifestPath, { add: [lesson("One more on top.")] })).problems[0]!.message).toContain("which to retire");
    // Retiring one makes room, and its number is not given out again.
    const r = await saveLessons(manifestPath, { retire: ["L3"], add: [lesson("One more on top.")] });
    expect(r.lessons.map((l) => l.id)).toContain(`L${MAX_LESSONS + 1}`);
    expect(r.lessons.map((l) => l.id)).not.toContain("L3");
    await expect(retireLessons(["L3"])).rejects.toThrow(/no active lesson L3/);
  });

  it("marks the shots a lesson chose, and counts them against the finished film", async () => {
    await saveLessons(manifestPath, { add: [lesson("No screens of machines.")] });
    expect((await replaceShots(manifestPath, [{ index: 1, clipId: ids[3]!, start: 0, reason: "A person.", lessons: ["L9"] }])).problems[0]!.message).toContain("no active lesson L9");
    expect(await checkLessonIds("explainer", [{ at: "keep[0]", ids: ["L1"] }])).toHaveLength(1); // another kind
    expect((await replaceShots(manifestPath, [{ index: 1, clipId: ids[3]!, start: 0, reason: "A person.", lessons: ["L1"] }])).problems).toEqual([]);
    expect((await readCutPlan(join(dir, "work", "cut_plan.json"))).segments.map((s) => s.lessons)).toEqual([undefined, ["L1"], undefined]);

    await exportCutPlan(manifestPath, { preview: false, formats: ["fcpxml"] });
    const exported = join(dir, "work", "export", "timeline.fcpxml");
    let n = 0;
    const edited = join(dir, "edited.fcpxml");
    await writeFile(edited, readFileSync(exported, "utf8").replace(/<asset-clip /g, (t) => (++n === 2 ? `${t}enabled="0" ` : t)));
    const report = join(dir, "work", "compare", "edited.md");
    const original = join(dir, "original-report");
    await mkdir(join(dir, "work", "compare"), { recursive: true });
    await writeFile(original, "mine");
    await symlink(original, report);
    await expect.soft(compareWithFinished(manifestPath, edited)).rejects.toThrow(/linked/);
    expect.soft(readFileSync(original, "utf8")).toBe("mine");
    await rm(report);
    const { comparison, files } = await compareWithFinished(manifestPath, edited);
    expect(comparison.lessons).toEqual([{ id: "L1", chosen: { planned: 1, kept: 0 }, others: { planned: 2, kept: 2 } }]);
    expect(readFileSync(files[0]!, "utf8")).toContain("- L1: 0 of the 1 shots it chose stayed; of the others 2 of 2");
    // The same film twice counts once.
    await recordLessons(comparison);
    await recordLessons(comparison);
    expect((await readLessons()).lessons[0]!.films).toHaveLength(1);
    expect((await lessonsFor("montage"))[0]!.record).toMatchObject({ films: 1, chosen: { planned: 1, kept: 0 }, undone: false }); // one shot says nothing yet
    expect((await getLessons(manifestPath)).changes).toMatchObject({ film: "edited.fcpxml", changed: [{ clipId: ids[3], outcome: "gone", lessons: ["L1"] }] });
  });

  it("says when a lesson's shots are taken out more often than the others", () => {
    const film = (kept: number) => ({ films: [{ film: "a", chosen: { planned: 6, kept }, others: { planned: 40, kept: 30 } }] });
    expect(lessonRecord(film(2))!.undone).toBe(true);
    expect(lessonRecord(film(5))!.undone).toBe(false);
    expect(lessonRecord({ films: [] })).toBeNull();
  });

  it("does not go on over a file it cannot read", async () => {
    await writeFile(file, "{ not json");
    await expect(saveLessons(manifestPath, { add: [lesson("No screens of machines.")] })).rejects.toThrow(/cannot be read/);
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });
});
