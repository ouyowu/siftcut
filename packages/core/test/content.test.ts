import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, symlink, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_LABELS, CONTENT_FILE, UNUSABLE_AT, decodeEmbedding, findShots, labelName, readContent, tagContent, turnedStretches, unusableStretches, type ClipModel } from "../src/content/index.ts";
import { defaultModelsDir } from "../src/paths.ts";
import { getClip } from "../src/director/index.ts";
import { scanFolder } from "../src/scan.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

const frame = (time: number, unusable: number, why = "blurry") => ({ time, unusable, why });

describe("unusable stretches", () => {
  it("run from the first unusable frame to the next usable one, from 0 when the clip starts that way", () => {
    // As CLIP scored 0146 of the real-footage test: a misfire, then the ceremony.
    const misfire = [frame(6.5, 0.73, "back"), frame(10, 0.88, "wall"), frame(16.5, 0.89, "wall"), frame(36.5, 0.77, "back"), frame(46.5, 0.16), frame(55, 0.05)];
    expect(unusableStretches(misfire, 86.3)).toEqual([{ start: 0, end: 46.5, why: "wall" }]);
    const middle = [frame(0, 0.1), frame(40.5, 0.37), frame(43.5, 0.52, "ground"), frame(49.5, 0.5), frame(54, 0.08)];
    expect(unusableStretches(middle, 118)).toEqual([{ start: 43.5, end: 54, why: "ground" }]);
    expect(unusableStretches([frame(0, 0.2), frame(5, 0.9, "dark")], 9)).toEqual([{ start: 5, end: 9, why: "dark" }]);
    expect(unusableStretches([frame(0, UNUSABLE_AT - 0.01)], 9)).toEqual([]);
  });

  it("have names in English and Chinese", () => {
    expect([labelName("back"), labelName("back", "zh"), labelName("food", "zh")]).toEqual(["someone's back", "别人的背影", "美食"]);
    expect(new Set(ALL_LABELS.map((l) => l.id)).size).toBe(ALL_LABELS.length);
  });
});

describe("stretches that are not upright", () => {
  const at = (time: number, score: number, turn: 90 | 180 | 270 = 180, underWater = 0.1) => ({ time, turned: { score, turn }, tags: [{ id: "underwater", score: underWater }] });
  it("run between the upright frames around them, and need three frames in a row", () => {
    // Clip 0066 of the island shoot, a worn camera: upright for a minute, then hanging, with one unsure frame between.
    const hung = [at(56.5, 0.08), at(61, 0.08), at(64.5, 0.86), at(68.5, 0.95), at(72.5, 0.96, 90), at(110, 0.98), at(111.5, 0.07), at(113, 0.98), at(115, 0.83), at(118, 0.12)];
    expect(turnedStretches(hung, 275.9)).toEqual([{ start: 61, end: 111.5, turn: 180 }]);
    expect(turnedStretches([at(0.5, 0.97, 90), at(4, 0.97, 90), at(10.5, 0.97, 90)], 21)).toEqual([{ start: 0, end: 21, turn: 90 }]);
    // Two are not believed: a sign on a wall in Japan, upright, read as turned.
    expect(turnedStretches([at(0.5, 0.95, 90), at(3.5, 0.95, 90)], 5)).toEqual([]);
  });

  it("are not judged under water, where a turtle from above reads as turned", () => {
    // Clip 0005 of the snorkelling trip, upright; clip 0010, a camera on its side half in the water.
    expect(turnedStretches([at(47, 0.98, 90, 0.99), at(52, 0.98, 180, 0.78), at(59.5, 0.97, 180, 0.9)], 63)).toEqual([]);
    expect(turnedStretches([at(3.5, 0.98, 270, 0.76), at(9, 0.98, 270, 0.54), at(15, 0.97, 270, 0.66), at(21, 0.97, 270, 0.37)], 29)).toEqual([{ start: 3.5, end: 29, turn: 270 }]);
  });
});

describe("siftcut tag", () => {
  let workDir: string;
  let manifestPath: string;
  let manifest: Manifest;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-content-"));
    ({ manifest, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir }));
  }, 120_000);
  afterAll(() => rm(workDir, { recursive: true, force: true }));

  /** Stands in for CLIP: every frame after 2 s of a clip is "someone's back", the rest food. */
  const standIn = (calls: string[][]): ClipModel => ({
    embedText: async (texts) => texts.map(() => new Float32Array(4)),
    // Asked again with other labels, every frame is under water.
    probs: () => [Float32Array.from(ALL_LABELS, (l) => Number(l.id === "underwater")), Float32Array.of(1, 0, 0)],
    classify: async (paths) => {
      calls.push(paths);
      return paths.map((p) => {
        const late = Number(/t(\d{8})\.jpg$/.exec(p)![1]) / 1000 > 2;
        const probs = new Float32Array(ALL_LABELS.length);
        probs[ALL_LABELS.findIndex((l) => l.id === (late ? "back" : "food"))] = 0.9;
        probs[ALL_LABELS.findIndex((l) => l.id === "landscape")] = 0.1;
        const framing = late ? Float32Array.of(0.1, 0.2, 0.7) : Float32Array.of(0.6, 0.3, 0.1);
        // Late frames point another way, so a search can tell them apart.
        return { embedding: late ? Float32Array.of(0, 1, 0, 0) : Float32Array.of(1, 0, 0, 0), probs: [probs, framing] };
      });
    },
  });

  it("tags every scene frame, marks unusable stretches, and reuses unchanged clips", async () => {
    const calls: string[][] = [];
    const { content, path } = await tagContent(manifestPath, { model: standIn(calls) });
    expect(path).toBe(join(workDir, CONTENT_FILE));
    expect(await readContent(path)).toEqual(content);
    const withFrames = manifest.clips.filter((c) => c.scenes.some((s) => s.frames.length));
    expect(content.clips.map((c) => c.clipId)).toEqual(withFrames.map((c) => c.id));
    for (const c of content.clips) {
      const clip = manifest.clips.find((x) => x.id === c.clipId)!;
      expect(c.frames.map((f) => f.time)).toEqual(clip.scenes.flatMap((s) => s.frames.map((f) => f.time)).sort((a, b) => a - b));
      for (const f of c.frames) {
        expect(f.tags[0]!.id).toBe(f.time > 2 ? "landscape" : "food");
        expect(f.unusable).toBeCloseTo(f.time > 2 ? 0.9 : 0, 3);
        expect([...decodeEmbedding(f.embedding)]).toEqual(f.time > 2 ? [0, 1, 0, 0] : [1, 0, 0, 0]);
        expect(f.framing).toEqual(f.time > 2 ? { id: "close", score: 0.7 } : { id: "wide", score: 0.6 });
      }
      const late = c.frames.find((f) => f.time > 2);
      expect(c.unusable).toEqual(late ? [{ start: c.frames[0] === late ? 0 : late.time, end: clip.durationSec, why: "back" }] : []);
    }
    // The AI director sees the first pass as hints, without the image vectors.
    const one = content.clips.find((c) => c.unusable.length && manifest.clips.find((x) => x.id === c.clipId)!.status === "candidate")!;
    const forDirector = await getClip(manifestPath, one.clipId);
    expect(forDirector.unusableStretches).toEqual(one.unusable);
    expect(forDirector.localTags![0]).toEqual({ time: one.frames[0]!.time, shows: one.frames[0]!.tags.map((t) => `${t.id} ${t.score.toFixed(2)}`), framing: one.frames[0]!.framing.id, unusable: one.frames[0]!.unusable });
    expect(JSON.stringify(forDirector)).not.toContain("embedding");
    const before = await readFile(path, "utf8");
    calls.length = 0;
    await tagContent(manifestPath, { model: standIn(calls) });
    expect(calls).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(before);
    // Tagged by a SiftCut with other labels: the labels are asked again about the stored vectors, not the pictures.
    await writeFile(path, JSON.stringify({ ...content, labels: content.labels.filter((l) => l !== "underwater") }));
    const { content: relabelled } = await tagContent(manifestPath, { model: standIn(calls) });
    expect(calls).toEqual([]);
    expect(relabelled.labels).toEqual(content.labels);
    for (const [i, c] of relabelled.clips.entries()) {
      expect(c).toMatchObject({ unusable: [], turned: content.clips[i]!.turned });
      expect(c.frames.map((f) => [f.time, f.tags[0]!.id, f.embedding, f.turned])).toEqual(content.clips[i]!.frames.map((f) => [f.time, "underwater", f.embedding, f.turned]));
    }
    await writeFile(path, before);

    // Tags from before the orientation check: only that is added, CLIP is not asked again.
    const older = structuredClone(content);
    for (const c of older.clips) { delete c.turned; for (const f of c.frames) delete f.turned; }
    await writeFile(path, JSON.stringify(older));
    const long = content.clips.find((c) => c.frames.length >= 3 && manifest.clips.find((x) => x.id === c.clipId)!.status === "candidate")!;
    const upright = { look: async (paths: string[]) => paths.map((p) => ({ score: long.frames.some((f) => p.endsWith(f.file)) ? 0.95 : 0.05, turn: 90 as const })) };
    const { content: again } = await tagContent(manifestPath, { model: standIn(calls), upright });
    expect(calls).toEqual([]);
    const duration = manifest.clips.find((c) => c.id === long.clipId)!.durationSec;
    for (const c of again.clips) expect(c.turned, c.clipId).toEqual(c.clipId === long.clipId ? [{ start: 0, end: duration, turn: 90 }] : []);
    expect((await getClip(manifestPath, long.clipId)).notUpright).toEqual([{ start: 0, end: duration, turnClockwise: 90 }]);
    expect(forDirector.notUpright).toBeUndefined();
  }, 120_000);

  it("finds shots by a description, in English or by a label's Chinese name", async () => {
    // The stand-in reads every text as "late" (someone's back), the other way from the early frames.
    const model = { ...standIn([]), embedText: async (texts: string[]) => texts.map(() => Float32Array.of(0, 1, 0, 0)) };
    const found = await findShots(manifestPath, "someone's back", { model, limit: 3 });
    expect(found).toHaveLength(3);
    for (const f of found) expect([f.time > 2, f.score]).toEqual([true, 1]);
    const prompts: string[] = [];
    await findShots(manifestPath, "美食", { model: { ...model, embedText: async (t) => (prompts.push(...t), t.map(() => Float32Array.of(1, 0, 0, 0))) } });
    expect(prompts).toEqual(["a photo of food"]);
    await expect(findShots(manifestPath, "海边的日落", { model })).rejects.toThrow(/English only/);
  });

  it("reclassifies a replaced source even if its frame paths and times are unchanged", async () => {
    const calls: string[][] = [];
    const model = standIn(calls);
    await tagContent(manifestPath, { model });
    calls.length = 0;
    const next = structuredClone(manifest);
    next.clips.find((c) => c.scenes.some((s) => s.frames.length))!.mtimeMs++;
    await writeFile(manifestPath, JSON.stringify(next));
    try {
      await tagContent(manifestPath, { model });
      expect(calls).toHaveLength(1);
    } finally {
      await writeFile(manifestPath, JSON.stringify(manifest));
    }
  });

  it("protects linked content files", async () => {
    const { path } = await tagContent(manifestPath, { model: standIn([]) });
    await rename(path, path + ".old");
    await symlink(path + ".old", path);
    try {
      await expect(tagContent(manifestPath, { model: standIn([]) })).rejects.toThrow(/linked/);
    } finally {
      await rm(path);
      await rename(path + ".old", path);
    }
  });

  // The real model, only where it was downloaded already (as the whisper tests need whisper.cpp).
  const downloaded = existsSync(join(defaultModelsDir(), "transformers", "Xenova", "clip-vit-base-patch32"));
  it.skipIf(!downloaded)("runs CLIP on this computer", async () => {
    await rm(join(workDir, CONTENT_FILE), { force: true });
    const { content } = await tagContent(manifestPath);
    const tags = content.clips.flatMap((c) => c.frames.map((f) => f.tags[0]!.id));
    expect(tags.length).toBeGreaterThan(0);
    for (const c of content.clips) for (const f of c.frames) expect(decodeEmbedding(f.embedding).reduce((s, x) => s + x * x, 0)).toBeCloseTo(1, 3);
    // Generated test patterns are no real scene, so only the mechanics are checked here; search quality was checked on
    // real frames.
    const found = await findShots(manifestPath, "a city street at night", { limit: 5 });
    expect(found).toHaveLength(5);
    expect(found.map((f) => f.score)).toEqual([...found.map((f) => f.score)].sort((a, b) => b - a));
  }, 300_000);
});
