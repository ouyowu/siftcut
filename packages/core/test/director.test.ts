import { existsSync, readFileSync } from "node:fs";
import { readdir, symlink, cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getClip, getPlanMaterial, getProject, saveClipSummary, saveDirection, type Direction } from "../src/director/index.ts";
import { BED_GAIN_DB } from "../src/director/compile.ts";
import { readPlaylist } from "../src/music/index.ts";
import { findShots } from "../src/content/index.ts";
import { organizeFootage } from "../src/export/organize.ts";
import { findTakes } from "../src/takes/index.ts";
import { transcribeManifest } from "../src/transcribe/index.ts";
import { makeReviewCopies } from "../src/review/index.ts";
import { REVIEW_DIR, reviewCopyPath } from "../src/paths.ts";
import { applyEdit, lineKey, loadReview, reviewModel } from "../src/review/index.ts";
import { DROP_KINDS, dropClassifier } from "../src/export/review.ts";
import { exportCutPlan } from "../src/export/index.ts";
import { createCutPlan, readCutPlan, type CutPlan } from "../src/plan/index.ts";
import { createEditBrief, writeEditBrief } from "../src/presets/index.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { scanFolder } from "../src/scan.ts";
import { TranscriptSchema, type Transcript } from "../src/transcribe/schema.ts";
import { framesToSeconds, toNumber } from "../src/time/rational.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

// Real scanned clips with hand-made transcripts. Clip 1 has two takes of a line whose words differ too much for
// the rules, and a pause inside the second one; clip 2 has a third take and a line of its own; clip 3 is silent.
type S = [text: string, start: number, end: number, pauses?: Array<{ start: number; end: number }>];
const TALK = "clip8_talk_ng";
const OTHER = "clip17_takes_best";
const SILENT = "clip1_2398";
const SENTENCES: Record<string, S[]> = {
  [TALK]: [["The link is in the description.", 1, 3], ["Sorry.", 4, 4.5], ["The ling is indeed his caption.", 6, 10, [{ start: 7, end: 9 }]], ["Now it takes ten minutes.", 14, 16]],
  [OTHER]: [["The link is in the description.", 1, 2], ["See you next time everyone.", 3, 4]],
};

let workDir: string;
let manifestPath: string;
// Scanned once; every test gets its own copy.
let scanned: string;
beforeAll(async () => {
  scanned = await mkdtemp(join(tmpdir(), "siftcut-director-scan-"));
  await scanFolder(FOOTAGE_DIR, { workDir: scanned });
});
afterAll(() => rm(scanned, { recursive: true, force: true }));
beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "siftcut-director-"));
  await cp(scanned, workDir, { recursive: true });
  manifestPath = join(workDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  // Three usable clips and the rejected ones are enough.
  const clips = manifest.clips.filter((c) => [TALK, OTHER, SILENT].includes(c.id) || c.status === "rejected");
  await mkdir(join(workDir, "transcripts"));
  for (const clip of clips) if (SENTENCES[clip.id]) clip.transcript = `transcripts/${clip.id}.json`;
  await writeFile(manifestPath, JSON.stringify({ ...manifest, clips }));
  for (const id of Object.keys(SENTENCES)) await writeTranscript(id, SENTENCES[id]!);
  await writeEditBrief(manifestPath, createEditBrief("explainer", { topic: "t", audience: "beginner" }));
});
afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function writeTranscript(clipId: string, sentences: S[]) {
  const t: Transcript = TranscriptSchema.parse({
    schema: "siftcut.transcript", version: 1, clipId, model: "t", language: "en", sourceMtimeMs: 0, durationSec: 20, words: [],
    sentences: sentences.map(([text, start, end, pauses = []], i) => ({
      id: `s${i + 1}`, text, start, end, speechStart: start, speechEnd: end, cutIn: start, cutOut: end, pauses, ng: false, ngReason: null, retakeOf: null, similarity: null,
    })),
  });
  await writeFile(join(workDir, "transcripts", `${clipId}.json`), JSON.stringify(t));
}

/** Tags every scene of a clip, as the director is asked to. */
const tagAll = async (clipId: string, subject = "a person talking to the camera") =>
  (await getClip(manifestPath, clipId)).scenes.map(({ scene }) => ({ scene, framing: "medium" as const, subject, action: scene ? "" : "talks" }));

async function summarise() {
  const results = [
    await saveClipSummary(manifestPath, {
      clipId: TALK,
      summary: "Call to action, then the <payoff>.",
      usable: [{ sentenceIds: ["s1"], score: 0.9, reason: "Clear." }, { sentenceIds: ["s3"], score: 0.4, reason: "Second take." }, { sentenceIds: ["s4"], score: 0.9, reason: "Payoff." }],
      dropped: [{ sentenceIds: ["s2"], reason: "Starts over." }],
      shots: await tagAll(TALK),
    }),
    await saveClipSummary(manifestPath, { clipId: OTHER, summary: "Another take and a goodbye.", usable: [{ sentenceIds: ["s1", "s2"], score: 0.5, reason: "Fine." }], dropped: [], shots: await tagAll(OTHER) }),
    await saveClipSummary(manifestPath, { clipId: SILENT, summary: "A test pattern.", usable: [], dropped: [{ start: 0, end: 4, reason: "Nothing to see." }], shots: await tagAll(SILENT, "colour bars") }),
  ];
  expect(results.map((r) => r.problems)).toEqual([[], [], []]);
}

const DIRECTION: Direction = {
  keep: [
    { clipId: TALK, sentenceIds: ["s4"], reason: "Hook.", confidence: 0.9 },
    { clipId: TALK, sentenceIds: ["s3"], reason: "Second take.", confidence: 0.9, review: true, alternatives: [{ clipId: TALK, sentenceIds: ["s1"] }] },
  ],
  dropped: [{ clipId: TALK, sentenceIds: ["s1"], reason: "First take." }, { clipId: OTHER, reason: "Not needed." }],
  keepPauses: [{ clipId: TALK, time: 8, keepSec: 1.2 }],
};

describe("what the director reads", () => {
  it("starts with the brief and a short list of clips", async () => {
    const p = await getProject(manifestPath);
    expect(p.brief.prompt).toContain("keepPauses");
    expect(p.cutPlanExists).toBe(false);
    expect(p.clips.find((c) => c.id === TALK)).toMatchObject({ sentences: 4, summary: "missing" });
    expect(p.clips.find((c) => c.id === "clip6_black")).toMatchObject({ rejected: ["black"] });
  });

  it("gives one clip with its sentences, pauses and contact sheet", async () => {
    const c = await getClip(manifestPath, TALK);
    expect(c.sentences[2]).toEqual({ id: "s3", text: "The ling is indeed his caption.", start: 6, end: 10, pauses: [{ start: 7, end: 9 }] });
    expect(existsSync(c.contactSheet!.path)).toBe(true);
    // The review page's copy, for clients that can watch video, once it exists.
    expect(c).not.toHaveProperty("video");
    await mkdir(join(workDir, REVIEW_DIR));
    await writeFile(reviewCopyPath(workDir, TALK), "");
    expect((await getClip(manifestPath, TALK)).video).toBe(join(workDir, "review", `${TALK}.mp4`));
    await expect(getClip(manifestPath, "../manifest")).rejects.toThrow(/No clip/);
    await expect(getClip(manifestPath, "clip6_black")).rejects.toThrow(/rejected/);
  });

  it("gives the whole cut as summaries, with what the rules know about takes and pauses", async () => {
    expect((await getPlanMaterial(manifestPath)).missingSummaries).toHaveLength(3);
    await summarise();
    const m = await getPlanMaterial(manifestPath);
    expect(m.missingSummaries).toEqual([]);
    const talk = m.clips.find((c) => c.id === TALK)!;
    expect(talk.usable[2]).toMatchObject({ text: expect.stringMatching(/^s\d+ [\d.]+–[\d.]+: Now it takes ten minutes\.$/), start: 14, end: 16 });
    expect(talk.longPauses.map((p) => p.replace(/^[\d.]+–[\d.]+ /, ""))).toEqual(["after s1", "after s2", "in s3", "after s3"]);
    expect(m.repeatedLines.map((g) => g.takes.map((t) => t.clipId).sort())).toEqual([[OTHER, TALK]]);
  });
});

describe("clip summaries", () => {
  it("have to account for every sentence exactly once, with real ids and ranges", async () => {
    const part = { score: 0.5, reason: "x" };
    const problems = async (usable: Array<{ sentenceIds?: string[]; start?: number; end?: number }>, clipId = OTHER) =>
      (await saveClipSummary(manifestPath, { clipId, summary: "x", usable: usable.map((u) => ({ ...u, ...part })), dropped: [], shots: await tagAll(clipId) })).problems.map((p) => p.message).join();
    expect(await problems([{ sentenceIds: ["s1"] }])).toContain("neither usable nor dropped: s2");
    expect(await problems([{ sentenceIds: ["s1", "s2"] }, { sentenceIds: ["s1"] }])).toContain("also in usable[0]");
    expect(await problems([{ sentenceIds: ["s2", "s1"] }])).toContain("in order");
    expect(await problems([{ sentenceIds: ["s9"] }])).toContain("no sentence s9");
    expect(await problems([{ sentenceIds: ["s1", "s2"], start: 1 }])).toContain("leave out start");
    expect(await problems([{ start: 1, end: 99 }], SILENT)).toContain("not a range");
    expect(await problems([], SILENT)).toContain("say in dropped why");
    expect(existsSync(join(workDir, "summaries"))).toBe(false);
  });

  it("tag every scene once, for cutaways", async () => {
    const scenes = (await getClip(manifestPath, SILENT)).scenes;
    const save = async (shots: Awaited<ReturnType<typeof tagAll>>) =>
      (await saveClipSummary(manifestPath, { clipId: SILENT, summary: "x", usable: [], dropped: [{ start: 0, end: 1, reason: "x" }], shots })).problems.map((p) => p.message).join();
    const all = await tagAll(SILENT);
    expect(await save([])).toContain(`tag every scene in shots; missing: ${scenes.map((s) => s.scene).join(", ")}`);
    expect(await save([...all, all[0]!])).toContain(`scene 0 is tagged twice`);
    expect(await save([...all, { ...all[0]!, scene: scenes.length }])).toContain(`has ${scenes.length} scenes`);
    expect(await save(all)).toBe("");
  });

  it("make a readable report", async () => {
    await summarise();
    const report = await readFile(join(workDir, "report.md"), "utf8");
    expect(report).toContain("3 of 3 clips summarised");
    expect(report).toContain("then the \\<payoff\\>.");
    expect(report).toContain("- 0:14.0–0:16.0 (0.90): Payoff. “Now it takes ten minutes.”");
    expect(report).toMatch(/Shots:\n\n- 0:00\.0–\S+ medium · a person talking to the camera · talks\n/);
    expect(report).toContain("medium · colour bars");
    // The director plans with the shots, and the ledger lists them under each clip.
    expect((await getPlanMaterial(manifestPath)).clips.find((c) => c.id === TALK)!.shots).toHaveLength((await getClip(manifestPath, TALK)).scenes.length);
    expect((await saveDirection(manifestPath, DIRECTION)).problems).toEqual([]);
    await exportCutPlan(manifestPath, { formats: [], preview: false });
    const ledger = await readFile(join(workDir, "export", "decisions.md"), "utf8");
    expect(ledger).toMatch(/## clip\S+\n\nShots: 0:00\.0–\S+ medium · a person talking to the camera · talks/);
    // Cutaways: only footage without speech, with where it is in the cut (here: left out).
    const broll = ledger.slice(ledger.indexOf("## B-roll, by framing"), ledger.indexOf("## To review"));
    expect(broll).toMatch(/\| medium \| \S+ \| \S+ \| not used \| colour bars · talks \|/);
    // The talking clip (speech from 1 s to 16 s of 19 s) is not a cutaway.
    expect(broll).not.toMatch(new RegExp(`\\| ${TALK}\\.mp4 \\|`));
    // Two short lines (1–4 s) in a 7 s shot: still a cutaway.
    expect(broll).toMatch(new RegExp(`\\| ${OTHER}\\.mp4 \\|`));
    expect(report).toContain("clip6\\_black.mp4: black");
  });

  it("are out of date when the sentences change", async () => {
    await summarise();
    await writeTranscript(OTHER, [["The link is in the description.", 1, 2], ["Goodbye everyone.", 3, 4]]);
    expect((await getPlanMaterial(manifestPath)).missingSummaries).toEqual([OTHER]);
    expect((await saveDirection(manifestPath, DIRECTION)).problems).toEqual([{ at: OTHER, message: expect.stringContaining("no up-to-date summary") }]);
  });
});

describe("the director's cut", () => {
  beforeEach(summarise);

  it("becomes a complete plan: times, pauses, alternatives and reasons for everything left out", async () => {
    const { plan, problems, warnings, planPath } = await saveDirection(manifestPath, DIRECTION);
    expect([problems, warnings]).toEqual([[], []]);
    expect(await readCutPlan(planPath!)).toEqual(plan);
    expect(plan!.segments.map((s) => [s.sentenceIds.join(), s.start, s.end, s.review])).toEqual([["s4", 13.88, 16.12, false], ["s3", 5.88, 7.6, true], ["s3", 8.4, 10.12, true]]);
    expect(plan!.pauses).toEqual([{ clipId: TALK, start: 7, end: 9, keptSec: 1.2 }]);
    expect(plan!.keepPauses).toEqual([{ clipId: TALK, time: 8, keepSec: 1.2, by: "director" }]);
    // The take the director found has the score of the group the rules know it from.
    expect(plan!.segments[1]!.alternatives).toEqual([{ clipId: TALK, sentenceIds: ["s1"], start: 0.88, end: 3.12, score: expect.any(Number) }]);
    expect(plan!.dropped).toContainEqual({ clipId: TALK, sentenceIds: ["s2"], reason: "Starts over." });
    expect(plan!.dropped).toContainEqual({ clipId: SILENT, sentenceIds: [], reason: "Nothing to see." });
    expect(plan!.dropped).toContainEqual({ clipId: "clip6_black", sentenceIds: [], reason: "Rejected by scan: black." });
  });

  it("gets the ranked takes as alternatives, and no score for a take that was not ranked", async () => {
    const keep = [{ clipId: TALK, sentenceIds: ["s1"], reason: "x", confidence: 0.5, alternatives: [{ clipId: TALK, sentenceIds: ["s3"] }] }];
    const { plan, problems } = await saveDirection(manifestPath, { keep, dropped: [{ clipId: TALK, sentenceIds: ["s3", "s4"], reason: "x" }, { clipId: OTHER, reason: "x" }] }, { checkOnly: true });
    expect(problems).toEqual([]);
    expect(plan!.segments[0]!.review).toBe(true);
    expect(plan!.segments[0]!.alternatives.map((a) => [a.clipId, a.score === null])).toEqual([[TALK, true], [OTHER, false]]);
  });

  it("may use part of a silent clip", async () => {
    const direction: Direction = { ...DIRECTION, keep: [...DIRECTION.keep, { clipId: SILENT, start: 1, end: 2.5, reason: "Cutaway.", confidence: 0.7 }] };
    expect((await saveDirection(manifestPath, direction, { checkOnly: true })).plan!.segments.at(-1)).toMatchObject({ clipId: SILENT, sentenceIds: [], start: 1, end: 2.5 });
  });

  it("may keep a stretch of a clip with speech as it is, picture and pauses, and lists its sentences", async () => {
    // A vlog clip: the picture around a line matters, or a bad stretch between lines has to go (real-footage retest).
    const keep: Direction["keep"] = [DIRECTION.keep[0]!, { clipId: TALK, start: 5, end: 12, reason: "The line and the view after it.", confidence: 0.8, alternatives: [{ clipId: TALK, sentenceIds: ["s1"] }] }];
    const { plan, problems } = await saveDirection(manifestPath, { ...DIRECTION, keep, keepPauses: [] }, { checkOnly: true });
    expect(problems).toEqual([]);
    expect(plan!.segments[1]).toMatchObject({ clipId: TALK, sentenceIds: ["s3"], start: 5, end: 12, review: false });
    expect(plan!.segments[1]!.alternatives.map((a) => a.sentenceIds)).toEqual([["s1"]]);
    expect(plan!.pauses).toEqual([]); // s3's pause plays in full
    expect(plan!.segments[1]!.asShot).toBe(true);
    // Review edits next to it (here: leaving out the line before a stretch around s4, a line in one part) keep its edges.
    const around = { clipId: TALK, start: 12, end: 17.5, reason: "The payoff, with the view around it.", confidence: 0.8 };
    await saveDirection(manifestPath, { ...DIRECTION, keep: [DIRECTION.keep[1]!, around], keepPauses: [], dropped: [...DIRECTION.dropped!] });
    const { plan: saved, context } = await loadReview(manifestPath);
    const edited = applyEdit(saved, context, { op: "drop", key: lineKey(TALK, ["s3"]) });
    expect(edited.segments).toEqual([expect.objectContaining({ sentenceIds: ["s4"], start: 12, end: 17.5, asShot: true })]);
    // A range may end in a sentence's pause, leaving out its words after it (trailing chatter), but not in its words.
    const trimmed = await saveDirection(manifestPath, { ...DIRECTION, keep: [DIRECTION.keep[0]!, { ...keep[1]!, start: 5, end: 8.5 }], keepPauses: [] }, { checkOnly: true });
    expect(trimmed.problems).toEqual([]);
    expect(trimmed.plan!.segments[1]).toMatchObject({ sentenceIds: ["s3"], start: 5, end: 8.5, asShot: true });
    const cut = await saveDirection(manifestPath, { ...DIRECTION, keep: [{ ...keep[1]!, start: 5, end: 9.5 }] }, { checkOnly: true });
    expect(cut.problems.map((p) => p.message)).toContainEqual("5–9.5 cuts into s3, spoken at 9–10: start and end the range outside it or in one of its pauses, or leave it out");
    // It may run over a line the summary leaves out (s2, "Sorry."; on real footage whisper's 0.02 s inventions), and a
    // muted range over any line: the validator agrees with the compiler (REPORT-3 §2.3).
    const over = await saveDirection(manifestPath, { ...DIRECTION, keep: [DIRECTION.keep[0]!, { ...keep[1]!, start: 3.5, end: 10 }], keepPauses: [] }, { checkOnly: true });
    expect(over.problems).toEqual([]);
    expect(over.plan!.segments[1]).toMatchObject({ sentenceIds: ["s3"], start: 3.5, end: 10, asShot: true });
    // Over nothing but what the summary left out (engine noise written as words), wherever it starts and ends.
    const s2 = (await loadReview(manifestPath)).context.transcripts.get(TALK)!.sentences[1]!;
    const noise = { clipId: TALK, start: s2.speechStart + 0.1, end: s2.speechEnd + 1, reason: "The view.", confidence: 0.8 };
    const view = await saveDirection(manifestPath, { ...DIRECTION, keep: [...DIRECTION.keep, noise] }, { checkOnly: true });
    expect(view.problems).toEqual([]);
    expect(view.plan!.segments.at(-1)).toMatchObject({ clipId: TALK, sentenceIds: [], asShot: true });
    const quiet = { clipId: TALK, start: 0.5, end: 5, reason: "The room.", confidence: 0.8, muted: true };
    const muted = await saveDirection(manifestPath, { ...DIRECTION, keep: [...DIRECTION.keep, quiet], dropped: [{ clipId: OTHER, reason: "Not needed." }] }, { replace: true });
    expect(muted.problems).toEqual([]);
    expect(muted.plan!.segments.at(-1)).toMatchObject({ clipId: TALK, start: 0.5, end: 5, muted: true, sentenceIds: [] });
  });

  it("says when it left something out for the picture, which outweighs whisper's retake marks", async () => {
    await summarise();
    const s = await saveClipSummary(manifestPath, {
      clipId: TALK, summary: "Call to action, then the payoff.",
      usable: [{ sentenceIds: ["s1"], score: 0.9, reason: "Clear." }, { sentenceIds: ["s3"], score: 0.4, reason: "Second take." }, { sentenceIds: ["s4"], score: 0.9, reason: "Payoff." }],
      dropped: [{ sentenceIds: ["s2"], reason: "Camera knocked over.", badFootage: true }],
      shots: await tagAll(TALK),
    });
    expect(s.problems).toEqual([]);
    const { plan } = await saveDirection(manifestPath, DIRECTION);
    expect(plan!.dropped).toContainEqual({ clipId: TALK, sentenceIds: ["s2"], reason: "Camera knocked over.", badFootage: true });
    const { context } = await loadReview(manifestPath);
    const kind = dropClassifier(context);
    const clip = context.manifest.clips.find((c) => c.id === TALK)!;
    const sorry = context.transcripts.get(TALK)!.sentences[1]!;
    expect([kind(clip, sorry), kind(clip, sorry, { badFootage: true })]).toEqual(["retake", "bad_footage"]);
    expect(reviewModel(plan!, context).items.find((i) => i.sentenceIds.join() === "s2")?.dropKind).toBe(DROP_KINDS.bad_footage.label);
  });

  it("opens with teaser shots: muted, the song of music.json under them, each cut moved to a beat, then low under the rest", async () => {
    await summarise();
    const beats = Array.from({ length: 120 }, (_, i) => ({ time: (i + 1) * 0.5, energy: i > 40 && i < 80 ? 0.9 : 0.2 }));
    await writeFile(join(workDir, "music.json"), JSON.stringify({ schema: "siftcut.music", version: 1, file: "/music/song.mp3", durationSec: 60, bpm: 120, confidence: 4, beats }));
    const teaser = { clipId: SILENT, start: 0.5, end: 2.6, reason: "The chart.", confidence: 0.8, teaser: true };
    const late = await saveDirection(manifestPath, { ...DIRECTION, keep: [...DIRECTION.keep, teaser] }, { checkOnly: true });
    expect(late.problems.map((p) => p.message)).toEqual(["teaser shots come first, before the first line"]);
    // B-roll between lines: picture only, wherever it is; its end stays (only the teaser's cuts move to beats).
    const broll = { clipId: SILENT, start: 2.7, end: 3.9, reason: "The chart again.", confidence: 0.8, muted: true };
    const [line, ...rest] = DIRECTION.keep;
    const { plan, problems } = await saveDirection(manifestPath, { ...DIRECTION, keep: [teaser, line!, broll, ...rest] }, { checkOnly: true });
    expect(problems).toEqual([]);
    expect(plan!.segments[0]).toMatchObject({ clipId: SILENT, start: 0.5, end: 2.5, muted: true, motion: "in" }); // 2.1 s, to the beat at 2 s
    // It dissolves into the first line where both files have the footage; the B-roll after the line does not move.
    const into = plan!.segments[1]!;
    expect(into.transition ?? null).toEqual(into.start >= 0.25 ? { type: "dissolve", sec: 0.5 } : null);
    expect(plan!.segments.find((s) => s.start === 2.7)!.motion).toBeUndefined();
    expect(plan!.segments.find((s) => s.start === 2.7)).toMatchObject({ clipId: SILENT, end: 3.9, muted: true, sentenceIds: [] });
    const [loud, ...bed] = plan!.music!;
    expect(loud).toEqual({ file: "/music/song.mp3", durationSec: 60, bpm: 120, start: expect.any(Number), at: 0, length: 2 });
    expect(loud!.start).toBeGreaterThan(19); // the loud stretch
    // The song goes on where the teaser left it, BED_GAIN_DB lower, to the end of the cut (from the top when it ends).
    expect(bed[0]).toMatchObject({ start: loud!.start + 2, at: 2, gainDb: BED_GAIN_DB, rises: true });
    expect(bed.reduce((a, m) => a + m.length!, 2)).toBeCloseTo(plan!.totalDurationSec, 2);
    // An edit keeps the teaser's song as it was and lays the bed again.
    const { relayMusic } = await import("../src/director/compile.ts");
    const shorter = { ...structuredClone(plan!), totalDurationSec: plan!.totalDurationSec - 1 };
    relayMusic(shorter);
    expect(shorter.music![0]).toEqual(loud);
    expect(shorter.music!.slice(1).reduce((a, m) => a + m.length!, 2)).toBeCloseTo(plan!.totalDurationSec - 1, 2);
    expect(shorter.music![1]).toEqual(bed[0] && { ...bed[0], length: expect.any(Number) });
    // Muted B-roll right after the teaser is not teaser: no movement, and the loud song only under the teaser.
    const after = (await saveDirection(manifestPath, { ...DIRECTION, keep: [teaser, broll, line!, ...rest] }, { checkOnly: true })).plan!;
    expect(after.segments.map((s) => [s.teaser ?? false, s.motion ?? null])).toEqual([[true, "in"], [false, null], [false, null], [false, null], [false, null]]);
    expect(after.music![0]!.length).toBe(2);
    // A second teaser shot from the clip's very start: moved later, as long as it was, so it can dissolve in.
    const second = { clipId: SILENT, start: 0, end: 1.5, reason: "The chart, early.", confidence: 0.8, teaser: true };
    const two = (await saveDirection(manifestPath, { ...DIRECTION, keep: [teaser, second, line!, ...rest] }, { checkOnly: true })).plan!;
    expect(two.segments[1]).toMatchObject({ start: 0.25, transition: { type: "dissolve", sec: 0.5 } });
    expect(two.segments[1]!.end - two.segments[1]!.start).toBeCloseTo(1.5, 3);
    const muted = await saveDirection(manifestPath, { ...DIRECTION, keep: [{ ...broll, sentenceIds: ["s1"] }, ...DIRECTION.keep] }, { checkOnly: true });
    expect(muted.problems.map((p) => p.message)).toContain("a muted or teaser shot is a start–end range of picture, without sentenceIds");
  });

  it("plays the songs of music.json in turn under the cut, and says when they repeat", async () => {
    await summarise();
    const song = (file: string, durationSec: number) => ({ schema: "siftcut.music", version: 1, file, durationSec, bpm: 120, beats: [{ time: 0.5, energy: 0.5 }] });
    await writeFile(join(workDir, "music.json"), JSON.stringify({ schema: "siftcut.playlist", version: 1, songs: [song("/a.mp3", 2), song("/b.mp3", 1.5)] }));
    const { plan, warnings } = await saveDirection(manifestPath, DIRECTION);
    // The last song ends the cut, playing to its own end; the others take turns before it.
    expect(plan!.music!.map((m) => [m.file, m.at, m.start])).toEqual([["/a.mp3", 0, 0], ["/a.mp3", 2, 0], ["/a.mp3", 4, 0], ["/b.mp3", 4.18, 0]]);
    expect(plan!.music!.at(-1)!.at + plan!.music!.at(-1)!.length!).toBeCloseTo(plan!.totalDurationSec, 2);
    expect(plan!.music!.reduce((a, m) => a + m.length!, 0)).toBeCloseTo(plan!.totalDurationSec, 2);
    expect(warnings.map((w) => w.code)).toEqual(["music_repeats"]);
    // An edit keeps the music, laid again over the new length.
    const { context } = await loadReview(manifestPath);
    const edited = applyEdit(plan!, context, { op: "drop", key: lineKey(TALK, ["s4"]) });
    expect(edited.totalDurationSec).toBeLessThan(plan!.totalDurationSec);
    expect(edited.music!.map((m) => m.file)).toEqual(["/a.mp3", "/b.mp3"]);
    expect(edited.music!.reduce((a, m) => a + m.length!, 0)).toBeCloseTo(edited.totalDurationSec, 2);
  });

  it("dissolves where an episode's next section begins picture to picture, and nowhere else", async () => {
    await summarise();
    const shot = (start: number, section: string) => ({ clipId: SILENT, start, end: start + 0.8, reason: "A shot.", confidence: 0.8, muted: true, section });
    const { plan, problems } = await saveDirection(manifestPath, { ...DIRECTION, keep: [shot(0.2, "Reef"), shot(1.2, "Reef"), shot(2.2, "Turtles"), ...DIRECTION.keep] }, { checkOnly: true });
    expect(problems).toEqual([]);
    expect(plan!.segments.slice(0, 4).map((s) => s.transition?.type ?? null)).toEqual([null, null, "dissolve", null]);
    // The place's own sound is kept low where asked, and only a shot without its own sound can ask.
    const wet = await saveDirection(manifestPath, { ...DIRECTION, keep: [{ ...shot(0.2, "Reef"), ambient: true }, { ...DIRECTION.keep[0]!, ambient: true }] }, { checkOnly: true });
    expect(wet.problems.map((p) => [p.at, p.message])).toEqual([["keep[1]", expect.stringContaining("ambient is for a muted or teaser shot")]]);
    // Muted shots that open a film are not a teaser unless they are marked as one: no push in, and the bed is under them.
    expect(plan!.segments.some((s) => s.motion)).toBe(false);
  });

  it("starts the bed's last song earlier rather than play a few seconds of another before it", async () => {
    const { relayMusic } = await import("../src/director/compile.ts");
    const bed = { bpm: 120, start: 0, at: 0, length: 1, gainDb: BED_GAIN_DB };
    const plan = { kind: "talking", segments: [], dropped: [], totalDurationSec: 115.5, music: [{ ...bed, file: "/a.mp3", durationSec: 30 }, { ...bed, file: "/b.mp3", durationSec: 80 }] } as unknown as CutPlan;
    relayMusic(plan);
    // 30 s of a, then 5.5 s of a again before b would flash by: the first ends 9.5 s early, the second plays 15 s.
    expect(plan.music!.map((m) => [m.file, m.at, m.start, m.length])).toEqual([["/a.mp3", 0, 0, 20.5], ["/a.mp3", 20.5, 0, 15], ["/b.mp3", 35.5, 0, 80]]);
  });

  it("cuts one episode of a series: only its clips need summaries and are listed as left out", async () => {
    await rm(join(workDir, "summaries"), { recursive: true });
    await saveClipSummary(manifestPath, {
      clipId: TALK,
      summary: "Call to action, then the payoff.",
      usable: [{ sentenceIds: ["s1"], score: 0.9, reason: "Clear." }, { sentenceIds: ["s3"], score: 0.4, reason: "Second take." }, { sentenceIds: ["s4"], score: 0.9, reason: "Payoff." }],
      dropped: [{ sentenceIds: ["s2"], reason: "Starts over." }],
      shots: await tagAll(TALK),
    });
    const episode: Direction = { keep: DIRECTION.keep, dropped: [{ clipId: TALK, sentenceIds: ["s1"], reason: "First take." }] };
    const whole = await saveDirection(manifestPath, episode, { checkOnly: true });
    expect(whole.problems.map((p) => p.at).sort()).toEqual([OTHER, SILENT].sort());
    const { plan, problems } = await saveDirection(manifestPath, { ...episode, clips: [TALK] });
    expect(problems).toEqual([]);
    expect(new Set(plan!.dropped.map((d) => d.clipId))).toEqual(new Set([TALK]));
    expect(plan!.clips).toEqual([TALK]);
    const { context } = await loadReview(manifestPath);
    expect(applyEdit(plan!, context, { op: "drop", key: lineKey(TALK, ["s4"]) }).clips).toEqual([TALK]);
    const cutaway = { over: { clipId: TALK, sentenceId: "s3" }, clipId: SILENT, start: 0.5, end: 3, reason: "The chart." };
    const outside = await saveDirection(manifestPath, { ...episode, keep: [...episode.keep, { clipId: OTHER, sentenceIds: ["s2"], reason: "Bye.", confidence: 0.9 }], cutaways: [cutaway], clips: [TALK, "nope"] }, { checkOnly: true });
    expect(outside.problems.map((p) => p.at)).toEqual(["clips", "keep[2]", "cutaways[0]"]);
  });

  it("keeps titles and subtitle fixes over kept lines through edits, and refuses them over lines it leaves out", async () => {
    await summarise();
    const title = { kind: "place" as const, text: "Osaka", over: { clipId: TALK, sentenceId: "s3" }, reason: "Arrival." };
    const fix = { clipId: TALK, sentenceId: "s4", text: "The hook, as said." };
    const bad = await saveDirection(manifestPath, { ...DIRECTION, titles: [{ ...title, over: { clipId: TALK, sentenceId: "s1" } }], subtitles: [{ ...fix, sentenceId: "s9" }] }, { checkOnly: true });
    expect(bad.problems.map((p) => p.at)).toEqual(["titles[0]", "subtitles[0]"]);
    const { plan, problems } = await saveDirection(manifestPath, { ...DIRECTION, titles: [title], subtitles: [fix] });
    expect(problems).toEqual([]);
    expect([plan!.titles, plan!.subtitles]).toEqual([[title], [fix]]);
    const { context } = await loadReview(manifestPath);
    const moved = applyEdit(plan!, context, { op: "move", key: lineKey(TALK, ["s3"]), after: null });
    expect([moved.titles, moved.subtitles]).toEqual([[title], [fix]]);
  });

  it("puts B-roll over kept lines: in the plan, kept through edits, on a second video track with a marker, and a list at export", async () => {
    await summarise();
    const cutaway = { over: { clipId: TALK, sentenceId: "s3" }, clipId: SILENT, start: 0.5, end: 3, reason: "Show the chart while it is named." };
    const bad = await saveDirection(manifestPath, { ...DIRECTION, cutaways: [{ ...cutaway, over: { clipId: TALK, sentenceId: "s9" } }, { ...cutaway, end: 99 }] }, { checkOnly: true });
    expect(bad.problems.map((p) => p.message)).toEqual([`clip ${TALK} has no sentence "s9"`, expect.stringContaining("99 is not a range within the clip")]);
    const { plan, problems } = await saveDirection(manifestPath, { ...DIRECTION, cutaways: [cutaway] });
    expect(problems).toEqual([]);
    expect(plan!.cutaways).toEqual([cutaway]);
    const { context } = await loadReview(manifestPath);
    expect(applyEdit(plan!, context, { op: "move", key: lineKey(TALK, ["s3"]), after: null }).cutaways).toEqual([cutaway]);
    // edit_cut sets or takes away the B-roll over a line, one per line, and leaves the segments as they were.
    const other = { op: "cutaway" as const, ...cutaway, start: 1, end: 2.5, reason: "A shorter look." };
    const swapped = applyEdit(plan!, context, other);
    expect(swapped.cutaways).toEqual([{ ...cutaway, start: 1, end: 2.5, reason: "A shorter look." }]);
    expect(swapped.segments).toEqual(plan!.segments);
    expect(applyEdit(swapped, context, { op: "no_cutaway", over: cutaway.over }).cutaways).toBeUndefined();
    expect(() => applyEdit(plan!, context, { ...other, end: 99 })).toThrow(/does not fit/);
    expect(() => applyEdit(plan!, context, { op: "no_cutaway", over: { clipId: TALK, sentenceId: "s1" } })).toThrow(/no B-roll/);
    // A second one later in the same line, at the moment it names something (s3 is spoken at 6–7 and 9–10).
    const later = { op: "cutaway" as const, ...cutaway, over: { ...cutaway.over, at: 9.4 }, start: 1, end: 1.5 };
    const both = applyEdit(plan!, context, later);
    expect(both.cutaways).toHaveLength(2);
    expect(applyEdit(both, context, { ...later, end: 1.4 }).cutaways).toEqual([cutaway, expect.objectContaining({ end: 1.4 })]);
    expect(applyEdit(both, context, { op: "no_cutaway", over: later.over }).cutaways).toEqual([cutaway]);
    expect(applyEdit(both, context, { op: "no_cutaway", over: cutaway.over }).cutaways).toBeUndefined();
    expect(() => applyEdit(plan!, context, { ...later, over: { ...cutaway.over, at: 12 } })).toThrow(/12 is not inside s3, spoken at 6–10/);
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify(both));
    const two = (await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false })).timeline;
    const second = two.pieces.find((p) => toNumber(framesToSeconds(p.sourceFrame, p.media.fps)) > 7.5 && p.media.clipId === TALK && toNumber(framesToSeconds(p.sourceFrame, p.media.fps)) < 9)!;
    const inClip = toNumber(framesToSeconds(two.overlays![1]!.offset - second.offset, two.fps)) + toNumber(framesToSeconds(second.sourceFrame, second.media.fps));
    expect(inClip).toBeCloseTo(9.4, 1);
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify(plan));

    const { timeline } = await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false });
    expect(timeline.pieces.every((p) => p.media.clipId !== SILENT)).toBe(true); // not in the main track
    expect(timeline.overlays?.map((o) => o.media.clipId)).toEqual([SILENT]);
    const s3 = timeline.pieces.find((p) => p.markers.some((m) => m.title.startsWith("B-roll")))!;
    const [own, broll] = [s3.markers.find((m) => !m.extra)!, s3.markers.find((m) => m.extra)!];
    expect(broll).toMatchObject({ title: "B-roll: clip1_2398.mp4 0.5–3.0s", note: cutaway.reason, color: "BLUE", at: own.at + 1n });
    const md = readFileSync(join(workDir, "export", "decisions.md"), "utf8");
    expect(md).toContain("## Suggested cutaways");
    expect(md).toMatch(/\| \d+:\d\d\.\d \| The ling is indeed his caption\. \| clip1_2398\.mp4 0:00\.5–0:03\.0 \| Show the chart while it is named\. \|/);
    expect(readFileSync(join(workDir, "export", "timeline.fcpxml"), "utf8")).toContain("B-roll: clip1_2398.mp4");

    // Over a line inside a range kept as shot, it starts where the line does, not where the range does (REPORT-3 §2.5).
    const range = { clipId: TALK, start: 3.5, end: 10, reason: "The line and the room before it.", confidence: 0.8 };
    await saveDirection(manifestPath, { ...DIRECTION, keep: [DIRECTION.keep[0]!, range], keepPauses: [], cutaways: [cutaway] }, { replace: true });
    const late = (await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false })).timeline;
    const piece = late.pieces.find((p) => p.media.clipId === TALK && p.sourceFrame > 0n && p.duration > late.pieces[0]!.duration)!;
    const sec = (f: bigint) => toNumber(framesToSeconds(f, late.fps));
    expect(sec(late.overlays![0]!.offset - piece.offset)).toBeCloseTo(6 - 3.5, 1);
    expect(readFileSync(join(workDir, "export", "decisions.md"), "utf8")).toContain(`| 0:${(sec(piece.offset) + 2.5).toFixed(1).padStart(4, "0")} | The ling`);
  }, 180_000);

  it("leaves out what nobody mentioned, and names it", async () => {
    const { plan, problems, warnings } = await saveDirection(manifestPath, { ...DIRECTION, dropped: [] }, { checkOnly: true });
    expect(problems).toEqual([]);
    const said = warnings.find((w) => w.code === "not_chosen")!.message;
    expect(said).toMatch(/neither kept nor in dropped/);
    const auto = plan!.dropped.filter((d) => d.reason === "Usable, not chosen for this cut.");
    expect(auto.length).toBeGreaterThan(0);
    for (const d of auto) expect(said).toContain(d.clipId);
    // Everything mentioned: nothing to say.
    expect((await saveDirection(manifestPath, DIRECTION, { checkOnly: true })).warnings.map((w) => w.code)).not.toContain("not_chosen");
  });

  it("is not written while it has problems", async () => {
    const k = { reason: "x", confidence: 0.9 };
    const problems = async (keep: Direction["keep"], more: Partial<Direction> = {}) => (await saveDirection(manifestPath, { ...DIRECTION, ...more, keep })).problems.map((p) => `${p.at}: ${p.message}`).join();
    expect(await problems([{ clipId: "nope", sentenceIds: ["s1"], ...k }])).toContain('keep[0]: no clip "nope"');
    expect(await problems([{ clipId: "clip6_black", start: 0, end: 1, ...k }])).toContain("rejected by scan");
    expect(await problems([{ clipId: TALK, sentenceIds: ["s1", "s3"], ...k }])).toContain("not next to each other");
    expect(await problems([{ clipId: TALK, sentenceIds: ["s4"], start: 1, ...k }])).toContain("leave out start and end");
    expect(await problems([{ clipId: SILENT, ...k }])).toContain("needs sentenceIds, or start and end");
    expect(await problems([{ clipId: TALK, start: 0.5, end: 2, ...k }])).toMatch(/segments\[0\] \(\S+ 0\.5–2\): cuts into s1/); // a real line, left out or not
    expect(await problems([{ ...DIRECTION.keep[0]!, alternatives: [{ clipId: OTHER, sentenceIds: ["s7"] }] }])).toContain("no sentence s7");
    expect(existsSync(join(workDir, "cut_plan.json"))).toBe(false);
  });

  it("replaces a plan only when told to, with a backup; a human's marks stay and win, the director's are replaced", async () => {
    await createCutPlan(manifestPath, { keepPauses: [{ clipId: TALK, time: 8.5, keepSec: 0.8 }] });
    const before = await readFile(join(workDir, "cut_plan.json"), "utf8");
    await expect(saveDirection(manifestPath, DIRECTION)).rejects.toThrow(/Ask the user/);
    expect((await saveDirection(manifestPath, DIRECTION, { checkOnly: true })).planPath).toBeNull();
    expect(await readFile(join(workDir, "cut_plan.json"), "utf8")).toBe(before);

    const first = await saveDirection(manifestPath, DIRECTION, { replace: true });
    expect(await readFile(first.backupPath!, "utf8")).toBe(before);
    expect(first.plan!.pauses[0]!.keptSec).toBe(0.8);
    const second = await saveDirection(manifestPath, { ...DIRECTION, keepPauses: [] }, { replace: true });
    expect(second.plan!.keepPauses).toEqual([{ clipId: TALK, time: 8.5, keepSec: 0.8 }]);
  });

  it("needs a brief", async () => {
    await rm(join(workDir, "edit_brief.json"));
    await expect(getProject(manifestPath)).rejects.toThrow(/siftcut brief/);
  });
});

it.each(["edit_brief.json", "takes.json", "organize.fcpxml", "report.md", "summaries", "review", "transcripts", "manifest.json"])("protects originals linked at %s", async (path) => {
  const outside = join(workDir, "original");
  const target = join(workDir, path);
  const folder = ["summaries", "review", "transcripts"].includes(path);
  if (folder) await mkdir(outside);
  else await writeFile(outside, path === "manifest.json" ? await readFile(manifestPath) : "mine");
  const before = folder ? null : readFileSync(outside);
  await rm(target, { force: true, recursive: true });
  await symlink(outside, target);
  const run = async () => {
    if (path === "edit_brief.json") return writeEditBrief(manifestPath, createEditBrief("selects", { purpose: "edit" }));
    if (path === "takes.json") return findTakes(manifestPath);
    if (path === "organize.fcpxml") return organizeFootage(manifestPath);
    if (path === "review") {
      await createCutPlan(manifestPath);
      return makeReviewCopies(manifestPath);
    }
    if (path === "transcripts" || path === "manifest.json") return transcribeManifest(manifestPath, { tools: { whisper: "false" }, model: manifestPath + ".bin" });
    return saveClipSummary(manifestPath, { clipId: SILENT, summary: "A pattern.", usable: [], dropped: [{ start: 0, end: 4, reason: "Pattern." }], shots: await tagAll(SILENT) });
  };
  await expect.soft(run()).rejects.toThrow(/linked/);
  if (folder) expect(await readdir(outside)).toEqual([]);
  else expect(readFileSync(outside)).toEqual(before);
});

it("rejects path separators in clip IDs before creating transcript files", async () => {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.clips[0].id = "../cut_plan";
  await writeFile(manifestPath, JSON.stringify(manifest));
  await expect(transcribeManifest(manifestPath, { model: manifestPath + ".bin" })).rejects.toThrow(/clip id/i);
});

it("keeps the user's cut on unknown lessons and unreadable originals", async () => {
  vi.stubEnv("SIFTCUT_HOME", workDir);
  try {
    await summarise();
    const path = join(workDir, "cut_plan.json");
    await createCutPlan(manifestPath);
    const saved = await readFile(path);
    const keep = DIRECTION.keep.map((k) => ({ ...k, lessons: ["L99"] }));
    const result = await saveDirection(manifestPath, { ...DIRECTION, keep }, { replace: true });
    expect(result.problems[0]!.message).toMatch(/no active lesson L99/);
    expect(await readFile(path)).toEqual(saved);
    await writeFile(path, "{");
    await expect(saveDirection(manifestPath, DIRECTION, { replace: true })).rejects.toThrow(/restore/i);
    expect(await readFile(path, "utf8")).toBe("{");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("explains how to recover absent tags and broken playlists", async () => {
  await expect.soft(findShots(manifestPath, "ocean")).rejects.toThrow(/content.json.*siftcut tag .+/);
  const file = join(workDir, "music.json");
  for (const text of ["null", "{", "{}"]) {
    await writeFile(file, text);
    await expect.soft(readPlaylist(file)).rejects.toThrow(/music.json.*unchanged.*siftcut music/i);
    expect(await readFile(file, "utf8")).toBe(text);
  }
});
