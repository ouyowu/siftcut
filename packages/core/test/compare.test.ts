import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compareCut, compareWithFinished, readFinishedTimeline, type Used } from "../src/compare/index.ts";
import { exportCutPlan } from "../src/export/index.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import type { CutPlan, CutSegment } from "../src/plan/index.ts";
import { createEditBrief } from "../src/presets/index.ts";
import { scanFolder } from "../src/scan.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

// `siftcut compare`: what stayed of a rough cut in the film made of it.

let dir: string;
beforeAll(async () => void (dir = await mkdtemp(join(tmpdir(), "siftcut-compare-"))));
afterAll(() => rm(dir, { recursive: true, force: true }));

const xml = (spine: string, resources = "") => `<?xml version="1.0"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10"><resources>
  <asset id="a" name="A" start="3600s" duration="60s" hasVideo="1" hasAudio="1"><media-rep kind="original-media" src="file:///footage/%E6%B5%B7%20%26%201.MP4"/></asset>
  <asset id="b" name="B" start="0s" duration="60s" hasVideo="1"><media-rep kind="original-media" src="file:///footage/b.mov"/></asset>
  <asset id="song" name="song" start="0s" duration="60s" hasAudio="1"><media-rep kind="original-media" src="file:///music/s.wav"/></asset>
  ${resources}
</resources><library><event><project name="Film"><sequence format="r1"><spine>${spine}</spine></sequence></project></event></library></fcpxml>`;
const read = async (spine: string) => {
  const file = join(dir, "film.fcpxml");
  await writeFile(file, xml(spine));
  const t = await readFinishedTimeline(file);
  return { ...t, rows: t.clips.map((c) => [c.path.split("/").at(-1), c.start, c.end, c.at, c.lane].map((x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : x))) };
};

describe("reading a finished timeline", () => {
  it("reads Final Cut's clips, connected ones in their parent's time, from the file's timecode", async () => {
    const t = await read(`
      <asset-clip ref="a" offset="0s" start="3610s" duration="4s">
        <asset-clip ref="song" lane="-1" offset="3610s" duration="9s"/>
        <asset-clip ref="b" lane="1" offset="7223/2s" start="5s" duration="1s"/>
        <spine lane="2" offset="3612s"><gap offset="0s" duration="1s"/><asset-clip ref="b" offset="1s" start="20s" duration="1/2s"/></spine>
      </asset-clip>
      <transition name="Cross Dissolve" offset="7/2s" duration="1s"/>
      <gap offset="4s" start="3600s" duration="2s"><asset-clip ref="b" lane="1" offset="3601s" duration="1s"/></gap>
      <asset-clip ref="a" offset="6s" duration="2s"/>
      <asset-clip ref="a" offset="8s" start="3600s" duration="2s" enabled="0"/>
      <asset-clip ref="a" offset="10s" start="3600s" duration="2s" srcEnable="audio"/>`);
    expect(t.name).toBe("Film");
    expect(t.rows).toEqual([
      ["海 & 1.MP4", 10, 14, 0, 0],
      ["b.mov", 5, 6, 1.5, 1],
      ["b.mov", 20, 20.5, 3, 2],
      ["b.mov", 0, 1, 5, 1],
      ["海 & 1.MP4", 0, 2, 6, 0],
    ]);
  });

  it("reads Resolve's clips, which hold a video", async () => {
    const t = await read(`
      <clip offset="0/1s" start="3605s" duration="3s" enabled="1"><adjust-conform type="fit"/><video ref="a" offset="3600s" start="3600s" duration="60s"/>
        <asset-clip ref="song" lane="1" offset="3605s" duration="9s" enabled="1"/>
        <clip lane="2" offset="3606s" start="7s" duration="1s"><video ref="b" offset="0s" start="0s" duration="60s"/></clip>
      </clip>`);
    expect(t.rows).toEqual([["海 & 1.MP4", 5, 8, 0, 0], ["b.mov", 7, 8, 1, 2]]);
  });

  it("follows a change of speed, takes an audition's pick, and says what it cannot read", async () => {
    const t = await read(`
      <asset-clip ref="b" offset="0s" start="4s" duration="4s"><timeMap><timept time="0s" value="0s"/><timept time="30s" value="60s"/></timeMap></asset-clip>
      <audition><asset-clip ref="b" offset="4s" start="1s" duration="1s"/><asset-clip ref="b" offset="4s" start="9s" duration="1s"/></audition>
      <ref-clip ref="x" name="Opening" offset="5s" duration="3s"><asset-clip ref="b" lane="1" offset="1s" start="30s" duration="1s"/></ref-clip>`);
    expect(t.rows).toEqual([["b.mov", 8, 16, 0, 0], ["b.mov", 1, 2, 4, 0], ["b.mov", 30, 31, 6, 1]]);
    expect(t.unread).toEqual([{ name: "Opening", duration: 3 }]);
  });

  it("tells clips without their own sound", async () => {
    const t = await read(`
      <asset-clip ref="a" offset="0s" duration="1s"><adjust-volume amount="-96dB"/></asset-clip>
      <asset-clip ref="a" offset="1s" duration="1s" srcEnable="video"/>
      <asset-clip ref="a" offset="2s" duration="1s"><adjust-volume amount="-12dB"/></asset-clip>`);
    expect(t.clips.map((c) => !!c.silent)).toEqual([true, true, false]);
  });

  it("explains a wrong file", async () => {
    await expect(readFinishedTimeline(join(dir, "none.fcpxml"))).rejects.toThrow(/does not exist/);
    await writeFile(join(dir, "film.otio"), "{}");
    await expect(readFinishedTimeline(join(dir, "film.otio"))).rejects.toThrow(/Export XML/);
    await writeFile(join(dir, "two.fcpxml"), xml("").replace("</event>", '<project name="Old"/></event>'));
    await expect(readFinishedTimeline(join(dir, "two.fcpxml"))).rejects.toThrow(/2 timelines \(Film, Old\)/);
  });
});

const seg = (clipId: string, start: number, end: number, more: Partial<CutSegment> = {}): CutSegment => ({ clipId, sentenceIds: [], start, end, reason: `why ${clipId}`, confidence: 0.7, takeRank: null, alternatives: [], review: false, ...more });
const manifest = { clips: ["a", "b", "c", "d", "e", "x", "y"].map((id) => ({ id, relPath: `${id}.mp4` })) } as unknown as Manifest;
const PLAN = { segments: [seg("a", 2, 5), seg("b", 2, 5), seg("c", 2, 5), seg("d", 2, 5), seg("e", 2, 5)], dropped: [{ clipId: "x", sentenceIds: [], reason: "Not needed." }] };
/** A film from [clip, start, end] back to back; `over` lies on lane 1. */
const film = (clips: [string | null, number, number][], over: [string | null, number, number, number][] = []): Used[] => {
  let at = 0;
  const main = clips.map(([clipId, start, end]): Used => ({ clipId, path: `${clipId}.mp4`, start, end, at: (at += end - start) - (end - start), duration: end - start, lane: 0 }));
  return [...main, ...over.map(([clipId, start, end, t]): Used => ({ clipId, path: `${clipId}.mp4`, start, end, at: t, duration: end - start, lane: 1 }))].sort((p, q) => p.at - q.at || p.lane - q.lane);
};
const outcomes = (plan: Parameters<typeof compareCut>[0], used: Used[]) => compareCut(plan, manifest, used).shots.map((s) => s.outcome);

describe("what became of the rough cut", () => {
  it("finds every shot of an untouched cut as it was", () => {
    const r = compareCut(PLAN, manifest, film([["a", 2, 5], ["b", 2, 5], ["c", 2.02, 5.02], ["d", 2, 5], ["e", 2, 5]]));
    expect(r.shots.map((s) => s.outcome)).toEqual(Array(5).fill("same"));
    expect(r).toMatchObject({ added: [], moved: 0 });
  });

  it("tells shortened, longer, moved within the clip, another part and gone apart", () => {
    expect(outcomes(PLAN, film([["a", 2, 4], ["b", 1, 6], ["c", 3, 6], ["d", 20, 23]]))).toEqual(["shorter", "longer", "slipped", "other part", "gone"]);
    // A sliver of it is not the shot.
    expect(outcomes(PLAN, film([["a", 4.8, 8]]))[0]).toBe("other part");
  });

  it("says what stands in a shot's place, the same clip first, and why SiftCut had left it out", () => {
    const r = compareCut(PLAN, manifest, film([["a", 2, 5], ["x", 0, 3], ["c", 10, 13], ["d", 2, 5], ["e", 2, 5], [null, 0, 2]]));
    expect(r.added.map((a) => [a.clipId, a.leftOutBecause])).toEqual([["x", "Not needed."], ["c", null], [null, null]]);
    expect(r.shots.map((s) => s.replacedBy)).toEqual([undefined, 0, 1, undefined, undefined]);
  });

  it("counts the shots that were moved, not the ones they passed", () => {
    expect(compareCut(PLAN, manifest, film([["e", 2, 5], ["a", 2, 5], ["b", 2, 5], ["c", 2, 5], ["d", 2, 5]])).moved).toBe(1);
  });

  it("counts a shot covered by another clip as gone, but a line still heard as kept", () => {
    const used = film([["a", 2, 5], ["b", 2, 5]], [["y", 0, 3, 3]]);
    expect(outcomes({ ...PLAN, segments: PLAN.segments.slice(0, 2) }, used)).toEqual(["same", "gone"]);
    expect(outcomes({ ...PLAN, segments: [seg("a", 2, 5), seg("b", 2, 5, { sentenceIds: ["s1"] })] }, used)).toEqual(["same", "same"]);
    // A title over it hides nothing.
    expect(outcomes({ ...PLAN, segments: PLAN.segments.slice(0, 2) }, film([["a", 2, 5], ["b", 2, 5]], [[null, 0, 3, 3]]))).toEqual(["same", "same"]);
  });

  it("does not take a teaser's muted words for the line", () => {
    const plan = { ...PLAN, segments: [seg("a", 2, 4, { muted: true, sentenceIds: ["s1"] }), seg("b", 2, 5), seg("a", 1, 6, { sentenceIds: ["s1"] })] };
    const silent = (from: number, to: number) => film([["a", from, to], ["b", 2, 5]]).map((u) => ({ ...u, silent: u.clipId === "a" }));
    expect(outcomes(plan, silent(2, 4))).toEqual(["same", "same", "gone"]);
    // The line's sound detached from its picture.
    expect(outcomes({ ...plan, segments: plan.segments.slice(1) }, silent(1, 6))).toEqual(["same", "same"]);
  });

  it("gives a stretch the plan plays twice and the film once to one of them", () => {
    const plan = { ...PLAN, segments: [seg("a", 2, 4), seg("b", 2, 5), seg("a", 1, 6)] };
    expect(outcomes(plan, film([["b", 2, 5], ["a", 1, 6]]))).toEqual(["gone", "same", "same"]);
  });
});

describe("compareWithFinished", () => {
  it("gives 100 % for SiftCut's own export, and less once a shot is out", async () => {
    const work = join(dir, "work");
    await mkdir(work);
    const { manifest: m, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir: work });
    const usable = m.clips.filter((c) => c.video && c.durationSec > 3 && c.status === "candidate").slice(0, 3);
    const plan: CutPlan = {
      schema: "siftcut.cut_plan", version: 1, createdAt: "2026-12-17T00:00:00Z", briefPresetId: "vlog", params: createEditBrief("explainer", { topic: "t", audience: "beginner", pacing: "standard" }, { createdAt: "2026-12-17T00:00:00Z" }).params,
      targetDurationSec: null, kind: "montage", segments: usable.map((c) => seg(c.id, 0.5, 2.5)),
      dropped: m.clips.filter((c) => !usable.includes(c)).map((c) => ({ clipId: c.id, sentenceIds: [], reason: "Not used." })), keepPauses: [], pauses: [], totalDurationSec: 6,
    };
    await writeFile(join(work, "cut_plan.json"), JSON.stringify(plan));
    await exportCutPlan(manifestPath, { preview: false, formats: ["fcpxml"] });
    const exported = join(work, "export", "timeline.fcpxml");
    const same = await compareWithFinished(manifestPath, exported);
    expect(same.comparison.retention).toMatchObject({ shot: { planned: 3, kept: 3 } });
    expect(same.comparison).toMatchObject({ added: [], moved: 0 });

    // The editor switches the second shot off.
    let n = 0;
    const edited = join(dir, "edited.fcpxml");
    await writeFile(edited, (await readFile(exported, "utf8")).replace(/<asset-clip /g, (t) => (++n === 2 ? `${t}enabled="0" ` : t)));
    const { comparison, files } = await compareWithFinished(manifestPath, edited);
    expect(comparison.retention.shot).toMatchObject({ planned: 3, kept: 2 });
    expect(comparison.shots.map((s) => s.outcome)).toEqual(["same", "gone", "same"]);
    expect(await readFile(files[0]!, "utf8")).toContain("Shots: 2 of 3 stayed (67 %)");

    await writeFile(edited, xml('<asset-clip ref="b" offset="0s" duration="2s"/>'));
    await expect(compareWithFinished(manifestPath, edited)).rejects.toThrow(/Is it the film made from this footage folder/);

    // A real clip named like a caption, a rendered reaction and two ambiguous names.
    usable[0]!.file = "/footage/place-Café.mov";
    usable[1]!.file = "/one/b.mov";
    usable[2]!.file = "/two/b.mov";
    await writeFile(manifestPath, JSON.stringify(m));
    plan.titles = [{ kind: "reaction", text: "Yes", over: { clipId: usable[0]!.id, at: 1 }, reason: "Cheers" }];
    await writeFile(join(work, "cut_plan.json"), JSON.stringify(plan));
    const tagged = xml('<asset-clip ref="a" offset="0s" start="7201/2s" duration="2s"/><asset-clip ref="b" offset="2s" duration="2s"/><asset-clip ref="r" offset="4s" duration="2s"/>',
      '<asset id="r" start="0s" duration="2s" hasVideo="1"><media-rep kind="original-media" src="file:///work/titles/reaction-Yes.mov"/></asset>');
    await writeFile(edited, tagged.replace("%E6%B5%B7%20%26%201.MP4", "place-Cafe%CC%81.mov"));
    const { comparison: result } = await compareWithFinished(manifestPath, edited);
    expect(result.shots[0]!.outcome).toBe("same");
    expect(result.added.map((c) => c.clipId)).toEqual([null]);
  });
});
