import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportCutPlan } from "../src/export/index.ts";
import { buildCutPlan, checkCutPlan, createCutPlan, validateCutPlan, type CutPlan } from "../src/plan/index.ts";
import { PACING_TABLE, createEditBrief, writeEditBrief } from "../src/presets/index.ts";
import { applyEdit, loadReview, makeReviewCopies, reviewModel, saveReviewedPlan, type ReviewEdit } from "../src/review/index.ts";
import { scanFolder } from "../src/scan.ts";
import { findTakes } from "../src/takes/index.ts";
import { buildTranscript } from "../src/transcribe/index.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import type { Word } from "../src/transcribe/whisper.ts";
import { FOOTAGE_DIR, GENERATED_DIR, VOICE_DIR, type ExpectedClip, type VoiceScript } from "../../../scripts/gen-fixtures.ts";
import { setup, type S } from "./helpers/plan-input.ts";

const MOUNT = "First, mount the camera on the tripod.";
const A: S = ["Welcome back to the channel everyone.", 1, 3];
const B: S = ["Then check that the lens is clean.", 10, 12];
// A line said three times, a restart, filler, and a sentence with a pause in it.
const input = () =>
  setup({
    a: { sentences: [A, ["Now press the,", 3.5, 4], ["sorry,", 4.2, 4.5], [MOUNT, 5, 7], ["First, um, mount the camera on the tripod.", 7.5, 9.5], ["Um, uh.", 9.7, 9.9], B] },
    b: { sentences: [[MOUNT, 1, 3], ["Last, switch it on and frame your shot.", 4, 8, false, [[5.5, 6.5]]]] },
  });

const order = (p: CutPlan) => p.segments.map((s) => `${s.clipId}:${s.sentenceIds.join("+")}`);
const view = (p: CutPlan, ctx: ReturnType<typeof input>) => reviewModel(p, ctx).items.map((i) => `${i.state === "drop" ? "-" : "+"}${i.key}`);
const edit = (p: CutPlan, ctx: ReturnType<typeof input>, e: ReviewEdit) => {
  const next = applyEdit(p, ctx, e);
  expect(validateCutPlan(next, ctx).filter((x) => x.code !== "missing_alternatives")).toEqual([]);
  return next;
};

describe("review page model", () => {
  const ctx = input();
  const plan = buildCutPlan(ctx).plan;

  it("keeps the length the cut was asked to be through an edit, so a draft stays a draft", () => {
    // A montage made with --length carries its length on the plan, not in the brief's params (null here).
    const asked: CutPlan = { ...plan, kind: "montage", targetDurationSec: 600 };
    expect(asked.params.targetDurationSec).toBeNull();
    const line = reviewModel(asked, ctx).items.find((i) => i.state !== "drop")!;
    const next = applyEdit(asked, ctx, { op: "drop", key: line.key });
    // Before: back to the params' null, and the export of a cut far too short said "pass".
    expect(next.targetDurationSec).toBe(600);
  });

  it("lists every line once, in the order of the cut, left-out lines after the line recorded before them", () => {
    // The best take of the line said in both clips is b's, played where a's attempts were.
    expect(order(plan)).toEqual(["a:s1", "b:s1", "a:s7", "b:s2", "b:s2"]);
    expect(view(plan, ctx)).toEqual(["+a#s1", "-a#s2", "-a#s3", "-a#s6", "+b#s1", "+a#s7", "+b#s2"]);
    const items = reviewModel(plan, ctx).items;
    // The kept lines follow the plan.
    expect(items.filter((i) => i.state !== "drop").map((i) => i.key)).toEqual([...new Set(order(plan).map((k) => k.replace(":", "#")))]);
    // The restart and the unfinished line come right after the line before them in clip a.
    const keys = items.map((i) => i.key);
    expect(keys.indexOf("a#s2")).toBe(keys.indexOf("a#s1") + 1);
    expect(keys.indexOf("a#s3")).toBe(keys.indexOf("a#s1") + 2);
    expect(items.find((i) => i.key === "a#s3")).toMatchObject({ state: "drop", dropKind: "Retake", cutAt: null });
    expect(items.find((i) => i.key === "a#s6")).toMatchObject({ dropKind: "Filler" });
  });

  it("shows the other takes of a line with the kept one, not as lines of their own", () => {
    const items = reviewModel(plan, ctx).items;
    const line = items.find((i) => i.takes.length)!;
    expect(line.takes).toHaveLength(3);
    expect(line.takes[0]).toMatchObject({ clipId: line.clipId, sentenceIds: line.sentenceIds });
    for (const t of line.takes.slice(1)) expect(items.some((i) => i.clipId === t.clipId && i.sentenceIds.join() === t.sentenceIds.join())).toBe(false);
    expect(line.takes.every((t) => t.why.length > 0 && t.end > t.start)).toBe(true);
  });

  it("lists each shortened pause once, with the line it is inside or after", () => {
    const items = reviewModel(plan, ctx).items;
    const listed = items.flatMap((i) => i.pauses.map((p) => `${i.key} ${p.start}-${p.end}`));
    expect(listed).toEqual(plan.pauses.map((p) => `${p.clipId}#s2 ${p.start}-${p.end}`));
    expect(items.find((i) => i.key === "b#s2")!.pauses).toEqual([{ start: 5.5, end: 6.5, keptSec: 0.45 }]);
  });

  it("gives each kept line its place in the cut, and one line for a sentence cut at its pause", () => {
    const items = reviewModel(plan, ctx).items.filter((i) => i.cutAt !== null);
    items.reduce((at, i) => (expect(i.cutAt).toBeCloseTo(at, 6), at + plan.segments.filter((s) => s.clipId === i.clipId && s.sentenceIds.join() === i.sentenceIds.join()).reduce((x, s) => x + s.end - s.start, 0)), 0);
    expect(plan.segments.filter((s) => s.clipId === "b" && s.sentenceIds[0] === "s2")).toHaveLength(2);
    expect(items.filter((i) => i.key === "b#s2")).toHaveLength(1);
  });
});

describe("pauses away from an edit", () => {
  it("stay as the plan has them, whatever the rules would make of them now", () => {
    const ctx = input();
    const { plan } = buildCutPlan(ctx);
    // Laid by hand, or by an earlier version: 0.2 s kept of the pause in b's last line, where the rules keep 0.45.
    const [x, y] = plan.segments.slice(-2);
    x!.end = 5.6;
    y!.start = 6.4;
    plan.pauses[0]!.keptSec = 0.2;
    plan.totalDurationSec = Math.round(plan.segments.reduce((sum, s) => sum + s.end - s.start, 0) * 1000) / 1000;
    const next = edit(plan, ctx, { op: "drop", key: "a#s1" });
    expect(next.segments.slice(-2).map((s) => [s.start, s.end])).toEqual([[x!.start, 5.6], [6.4, y!.end]]);
    expect(next.pauses[0]!.keptSec).toBe(0.2);
    // The pause itself can still be changed.
    const longer = edit(next, ctx, { op: "pause", clipId: "b", time: 6, keepSec: 0.8 });
    expect(longer.pauses[0]!.keptSec).toBe(0.8);
  });
});

describe("shots on the review page", () => {
  it("lists the tagged shots in footage without speech, not on lines", () => {
    const ctx = setup({ a: { sentences: [A] }, broll: { durationSec: 9 } });
    const plan = buildCutPlan(ctx).plan;
    const tags = (start: number, end: number, subject: string) => ({ start, end, framing: "long" as const, subject, action: "" });
    const model = reviewModel(plan, ctx, new Map([["broll", [tags(0, 4, "harbour"), tags(4, 9, "boats")]], ["a", [tags(0, 3, "host")]]]));
    expect(model.items.find((i) => i.clipId === "broll")!.shots).toEqual(["0:00.0–0:04.0 long · harbour", "0:04.0–0:09.0 long · boats"]);
    expect(model.items.find((i) => i.clipId === "a")!.shots).toEqual([]);
  });

  it("gives footage without speech its contact sheet, to pick a moment from", () => {
    const ctx = setup({ a: { sentences: [A] }, broll: { durationSec: 9 } });
    for (const c of ctx.manifest.clips) Object.assign(c, { contactSheet: { file: `contact/${c.id}.jpg`, columns: 4, times: [0.5, 2, 4.5, 7] } });
    const items = reviewModel(buildCutPlan(ctx).plan, ctx).items;
    expect(items.find((i) => i.clipId === "broll")!.sheet).toEqual({ columns: 4, times: [0.5, 2, 4.5, 7] });
    expect(items.find((i) => i.clipId === "a")!.sheet).toBeNull();
  });
});

describe("review edits", () => {
  const ctx = input();
  const plan = buildCutPlan(ctx).plan;

  it("leaves a line out and brings it back where it was, with the same cut", () => {
    const out = edit(plan, ctx, { op: "drop", key: "b#s2" });
    expect(order(out)).not.toContain("b:s2");
    expect(out.dropped.at(-1)).toEqual({ clipId: "b", sentenceIds: ["s2"], reason: "Left out in review." });
    expect(reviewModel(out, ctx).items.find((i) => i.key === "b#s2")).toMatchObject({ state: "drop", dropKind: "Editor's choice" });
    const back = edit(out, ctx, { op: "keep", key: "b#s2" });
    expect(order(back)).toEqual(order(plan));
    expect(back.totalDurationSec).toBeCloseTo(plan.totalDurationSec, 3);
    expect(back.segments.filter((s) => s.clipId === "b" && s.sentenceIds[0] === "s2").map((s) => s.reason)).toEqual(["Brought back in review.", "Brought back in review. (Continued after a pause.)"]);
  });

  it("brings back a left-out line after the line it was recorded after", () => {
    const back = edit(plan, ctx, { op: "keep", key: "a#s6" });
    expect(order(back)).toEqual(["a:s1", "a:s6", "b:s1", "a:s7", "b:s2", "b:s2"]);
  });

  it("swaps in another take, which keeps the replaced one to swap back", () => {
    const line = reviewModel(plan, ctx).items.find((i) => i.takes.length)!;
    const [current, other] = [line.takes[0]!, line.takes[2]!];
    const swapped = edit(plan, ctx, { op: "take", key: line.key, take: 2 });
    const now = reviewModel(swapped, ctx).items.find((i) => i.takes.length)!;
    expect(now.takes[0]).toMatchObject({ clipId: other.clipId, sentenceIds: other.sentenceIds });
    expect(now.takes.map((t) => `${t.clipId}${t.sentenceIds}`).sort()).toEqual(line.takes.map((t) => `${t.clipId}${t.sentenceIds}`).sort());
    expect(swapped.dropped).toContainEqual({ clipId: current.clipId, sentenceIds: current.sentenceIds, reason: "Another take was chosen in review." });
    expect(now.state).toBe("keep");
    expect(now.reason).toMatch(/^Take chosen in review\./);
    // Back again.
    const back = edit(swapped, ctx, { op: "take", key: now.key, take: now.takes.findIndex((t) => t.clipId === current.clipId && t.sentenceIds.join() === current.sentenceIds.join()) });
    expect(order(back)).toEqual(order(plan));
  });

  it("brings a shot back as the shot it was, not as its whole clip", () => {
    // A montage's piece is part of a clip without speech (2 s of a longer clip here). Left out and kept again in the
    // review page, it came back as the whole clip: on real footage a 124 s montage became 270 s, every cut off the beat.
    const silent = setup({ a: { sentences: [A] }, v: { sentences: [] } });
    const one = { ...buildCutPlan(silent).plan };
    const shot = { ...one.segments[0]!, clipId: "v", sentenceIds: [], start: 3, end: 5, alternatives: [], asShot: true as const };
    one.segments = [one.segments[0]!, shot];
    one.dropped = one.dropped.filter((d) => d.clipId !== "v");
    const key = (p: CutPlan) => reviewModel(p, silent).items.find((i) => i.clipId === "v")!.key;
    const out = applyEdit(one, silent, { op: "drop", key: key(one) });
    const back = applyEdit(out, silent, { op: "keep", key: key(out) });
    const again = back.segments.find((s) => s.clipId === "v")!;
    expect([again.start, again.end]).toEqual([3, 5]);
    // All of it as it was: the same pieces in the same order, the same length, nothing left listed as dropped for it.
    expect(back.segments).toEqual(one.segments);
    expect(back.totalDurationSec).toBeCloseTo(out.totalDurationSec + 2, 3); // the shot's two seconds, not its clip's
    expect(back.dropped.some((d) => d.clipId === "v")).toBe(false);
  });

  it("keeps a montage's chapters on the shots they began at, through an edit", () => {
    const silent = setup({ a: { sentences: [A] }, v: { sentences: [] }, w: { sentences: [] } });
    const one = { ...buildCutPlan(silent).plan };
    const shot = (clipId: string, start: number) => ({ ...one.segments[0]!, clipId, sentenceIds: [], start, end: start + 2, alternatives: [], asShot: true as const });
    one.segments = [one.segments[0]!, shot("v", 0), shot("w", 0), shot("v", 3), shot("w", 3)];
    one.dropped = one.dropped.filter((d) => d.clipId !== "v" && d.clipId !== "w");
    one.chapters = [{ segment: 1, title: "day 1" }, { segment: 3, title: "day 2" }];
    const keys = reviewModel(one, silent).items.filter((i) => i.state !== "drop").map((i) => i.key);
    // A shot before "day 2" goes: "day 2" still begins at the same shot, now one place earlier.
    const fewer = applyEdit(one, silent, { op: "drop", key: keys[2]! });
    expect(fewer.segments.map((s) => `${s.clipId}@${s.start}`).slice(1)).toEqual(["v@0", "v@3", "w@3"]);
    expect(fewer.chapters).toEqual([{ segment: 1, title: "day 1" }, { segment: 2, title: "day 2" }]);
    // The shot a chapter began at goes: the chapter begins at the next one.
    const gone = applyEdit(one, silent, { op: "drop", key: keys[3]! });
    expect(gone.chapters).toEqual([{ segment: 1, title: "day 1" }, { segment: 3, title: "day 2" }]);
    expect(gone.segments[3]).toMatchObject({ clipId: "w", start: 3 });
    // The first shot of all goes, and with it the shot "day 1" began at: both chapters move up; none is lost or doubled.
    const first = applyEdit(fewer, silent, { op: "drop", key: reviewModel(fewer, silent).items.filter((i) => i.state !== "drop")[1]!.key });
    expect(first.chapters).toEqual([{ segment: 1, title: "day 2" }]);
  });

  it("takes out one of several places a clip without speech plays, and lists it as left out with the last", () => {
    const silent = setup({ a: { sentences: [A] }, v: { sentences: [] } });
    const one = { ...buildCutPlan(silent).plan };
    const view2 = { ...one.segments[0]!, clipId: "v", sentenceIds: [], start: 0, end: 2, alternatives: [], asShot: true as const };
    one.segments = [view2, one.segments[0]!, { ...view2, start: 3, end: 5 }];
    one.dropped = one.dropped.filter((d) => d.clipId !== "v");
    const keys = (p: CutPlan) => reviewModel(p, silent).items.filter((i) => i.clipId === "v" && i.state !== "drop").map((i) => i.key);
    const first = edit(one, silent, { op: "drop", key: keys(one)[0]! });
    expect(first.segments.map((s) => s.clipId)).toEqual(["a", "v"]);
    // The shot taken out is remembered (it can be kept again), but the clip is not left out whole: it still plays.
    expect(first.dropped.filter((d) => d.clipId === "v").map((d) => d.was?.map((w) => [w.start, w.end]))).toEqual([[[0, 2]]]);
    expect(reviewModel(first, silent).items.filter((i) => i.clipId === "v").map((i) => `${i.state} ${i.start}-${i.end}`)).toEqual(["drop 0-2", "keep 3-5"]);
    const none = edit(first, silent, { op: "drop", key: keys(first)[0]! });
    expect(none.dropped.filter((d) => d.clipId === "v")).toHaveLength(1);
    expect(none.dropped.find((d) => d.clipId === "v")!.was!.map((w) => w.start)).toEqual([0, 3]);
    // Each comes back as the shot it was, at its own place.
    const backKey = reviewModel(none, silent).items.find((i) => i.clipId === "v" && i.start === 3)!.key;
    const back = edit(none, silent, { op: "keep", key: backKey });
    expect(back.segments.map((s) => `${s.clipId}@${s.start}`)).toEqual(["a@" + back.segments[0]!.start, "v@3"]);
  });

  it("moves a line, and back", () => {
    const first = edit(plan, ctx, { op: "move", key: "a#s7", after: null });
    expect(order(first)).toEqual(["a:s7", "a:s1", "b:s1", "b:s2", "b:s2"]);
    // b's two lines now play as recorded, so the pause between them is shortened like any other.
    expect(first.pauses).toContainEqual({ clipId: "b", start: 3, end: 4, keptSec: 0.45 });
    expect(order(edit(first, ctx, { op: "move", key: "a#s7", after: "b#s1" }))).toEqual(order(plan));
    expect(() => applyEdit(plan, ctx, { op: "move", key: "a#s7", after: "a#s3" })).toThrow(/after a line that is in the cut/);
    // The next line dissolved in from the one moved or left out: now first, it starts with a cut.
    const dissolving = structuredClone(plan);
    dissolving.segments[1]!.transition = { type: "dissolve", sec: 0.3 };
    const down = edit(dissolving, ctx, { op: "move", key: "a#s1", after: "b#s1" });
    expect(order(down).slice(0, 2)).toEqual(["b:s1", "a:s1"]);
    expect(down.segments[0]!.transition).toBeUndefined();
    expect(edit(dissolving, ctx, { op: "drop", key: "a#s1" }).segments[0]!.transition).toBeUndefined();
  });

  it("keeps more or less of one pause, which the next plan keeps too", () => {
    const pause = plan.pauses.find((p) => p.clipId === "b")!;
    expect(pause).toMatchObject({ start: 5.5, end: 6.5, keptSec: 0.45 });
    const longer = edit(plan, ctx, { op: "pause", clipId: "b", time: 6, keepSec: 0.8 });
    expect(longer.pauses.find((p) => p.clipId === "b")).toMatchObject({ keptSec: 0.8 });
    expect(longer.totalDurationSec).toBeCloseTo(plan.totalDurationSec + 0.35, 3);
    // A second mark on the same pause replaces the first.
    expect(edit(longer, ctx, { op: "pause", clipId: "b", time: 5.6, keepSec: 0.2 }).keepPauses).toEqual([{ clipId: "b", time: 5.6, keepSec: 0.2 }]);
    // Between lines that do not play in a row there is nothing to keep.
    expect(() => applyEdit(plan, ctx, { op: "pause", clipId: "a", time: 4.1, keepSec: 1 })).toThrow(/No pause at 4.1s in a/);
  });

  it("uses the given reason", () => {
    expect(edit(plan, ctx, { op: "drop", key: "b#s2", reason: "Off topic, said the user." }).dropped.at(-1)!.reason).toBe("Off topic, said the user.");
  });

  it("marks a line as checked", () => {
    const flagged = { ...plan, segments: plan.segments.map((s, i) => (i === 0 ? { ...s, review: true } : s)) };
    const key = reviewModel(flagged, ctx).items.find((i) => i.state === "review")!.key;
    expect(reviewModel(applyEdit(flagged, ctx, { op: "ok", key }), ctx).items.find((i) => i.key === key)!.state).toBe("keep");
  });

  it("refuses edits that do not fit the line", () => {
    expect(() => applyEdit(plan, ctx, { op: "keep", key: "a#s1" })).toThrow(/already in the cut/);
    expect(() => applyEdit(plan, ctx, { op: "drop", key: "a#s3" })).toThrow(/already left out/);
    expect(() => applyEdit(plan, ctx, { op: "drop", key: "nope" })).toThrow(/reload/);
  });
});

describe("review on generated footage", () => {
  let workDir: string;
  let manifestPath: string;

  beforeAll(async () => {
    const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
    const expected = (JSON.parse(readFileSync(join(GENERATED_DIR, "expected.json"), "utf8")) as { clips: ExpectedClip[] }).clips;
    workDir = await mkdtemp(join(tmpdir(), "siftcut-review-"));
    const scanned = await scanFolder(FOOTAGE_DIR, { workDir, fixVfr: true });
    manifestPath = scanned.manifestPath;
    await mkdir(join(workDir, "transcripts"));
    const clip = scanned.manifest.clips.find((c) => c.relPath === "clip17_takes_best.mp4")!;
    const words = expected.find((e) => e.file === clip.relPath)!.lines!.flatMap((l): Word[] => {
      const tokens = voice.lines.find((v) => v.id === l.id)!.text.split(" ");
      const step = (l.endSec - l.startSec) / tokens.length;
      return tokens.map((text, k) => ({ text, start: l.startSec + k * step, end: l.startSec + (k + 1) * step }));
    });
    clip.transcript = `transcripts/${clip.id}.json`;
    await writeFile(join(workDir, clip.transcript), JSON.stringify(buildTranscript(words, await readWavMono16(join(workDir, clip.audioWav!)), { clipId: clip.id, model: "truth", language: "en", sourceMtimeMs: clip.mtimeMs })));
    await writeFile(manifestPath, JSON.stringify(scanned.manifest));
    const brief = createEditBrief("selects", { purpose: "edit" });
    await writeEditBrief(manifestPath, { ...brief, params: { ...brief.params, pacing: "standard", ...PACING_TABLE.standard } });
    await findTakes(manifestPath);
    await createCutPlan(manifestPath);
  }, 120_000);
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("makes small H.264 copies a browser can play, once", async () => {
    const { files } = await makeReviewCopies(manifestPath);
    const { plan, context } = await loadReview(manifestPath);
    const shown = new Set(reviewModel(plan, context).items.map((i) => i.clipId));
    const withVideo = context.manifest.clips.filter((c) => shown.has(c.id) && c.video);
    expect([...files.keys()].sort()).toEqual(withVideo.map((c) => c.id).sort());
    for (const file of files.values()) {
      const [codec, width, height] = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0", file], { encoding: "utf8" }).trim().split(",");
      expect(codec).toBe("h264");
      expect(Math.min(Number(width), Number(height))).toBeLessThanOrEqual(540);
    }
    const times = (f: Map<string, string>) => Object.fromEntries([...f].map(([id, path]) => [id, statSync(path).mtimeMs]));
    const before = times(files);
    // Made already: not even probed again; some of its clips are rejected, which color.json leaves out.
    expect(context.manifest.clips.some((c) => shown.has(c.id) && c.status === "rejected")).toBe(true);
    expect(times((await makeReviewCopies(manifestPath, { tools: { ffprobe: "false" } })).files)).toEqual(before);
  }, 120_000);

  it("saves an edit as a valid plan that exports", async () => {
    const { plan, context } = await loadReview(manifestPath);
    const line = reviewModel(plan, context).items.find((i) => i.state !== "drop" && i.sentenceIds.length)!;
    await saveReviewedPlan(manifestPath, applyEdit(plan, context, { op: "drop", key: line.key }), plan);
    const saved = readFileSync(join(workDir, "cut_plan.json"));
    // The review window still has the old plan when another editor has just saved.
    await expect(saveReviewedPlan(manifestPath, plan, plan)).rejects.toThrow(/changed/);
    expect(readFileSync(join(workDir, "cut_plan.json"))).toEqual(saved);
    const { problems } = await checkCutPlan(manifestPath);
    expect(problems.filter((p) => p.code !== "missing_alternatives")).toEqual([]);
    const { timeline } = await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false });
    expect(timeline.pieces.length).toBeGreaterThan(0);
  }, 120_000);
});
