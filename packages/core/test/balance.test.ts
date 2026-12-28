import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { balanceColor, balanceShots, shotStats } from "../src/color/balance.ts";
import { detectColor } from "../src/color/detect.ts";
import { buildLut, formatCube, sampleLut } from "../src/color/lut.ts";
import { lutWriter, type PreviewWarning } from "../src/export/preview.ts";
import { exportCutPlan } from "../src/export/index.ts";
import { PACING_TABLE } from "../src/presets/index.ts";
import { scanFolder } from "../src/scan.ts";
import { formatTimecode } from "../src/export/timeline.ts";
import type { Rational } from "../src/time/rational.ts";

const formatTc = (frame: bigint, fps: Rational) => formatTimecode(frame, fps, false);
import type { Manifest } from "../src/manifest/schema.ts";
import { FOOTAGE_DIR } from "../../../scripts/gen-fixtures.ts";

/** n pixels of one 8-bit RGB colour. */
const fill = (n: number, rgb: [number, number, number]) => Uint8Array.from({ length: n * 3 }, (_, i) => rgb[i % 3]!);
const join2 = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

describe("shot statistics", () => {
  it("measure luminance and the gray-world colour of low-saturation pixels, leaving out clipped and black ones", () => {
    const grey = shotStats(fill(100, [128, 128, 128]));
    expect([grey.red, grey.blue]).toEqual([1, 1]);
    expect(grey.luminance).toBeCloseTo((128 / 255) ** 2.4, 6);
    const bluish = shotStats(fill(100, [110, 120, 150]));
    expect(bluish.blue!).toBeGreaterThan(1.3);
    expect(bluish.red!).toBeLessThan(1);
    // Clipped highlights and saturated colours do not count towards the colour.
    expect(shotStats(join2(fill(50, [128, 128, 128]), fill(50, [255, 40, 40]), fill(50, [250, 250, 250]))).red).toBe(1);
    // Nothing near grey: colour not judged.
    expect(shotStats(fill(100, [200, 30, 30])).red).toBeNull();
  });
});

describe("balancing shots", () => {
  const stats = (luminance: number, red: number | null, blue: number | null) => ({ luminance, red, blue });
  const shots = [
    { clipId: "a", stats: stats(0.2, 1, 1) },
    { clipId: "b", stats: stats(0.2, 1, 1) },
    { clipId: "blue", stats: stats(0.2, 0.9, 1.3) },
    { clipId: "dark", stats: stats(0.02, 1, 1) },
    { clipId: "night", stats: stats(0.02, 1, 1), night: true },
    { clipId: "sunset", stats: stats(0.2, 1.4, 0.7), sunset: true },
  ];
  const b = balanceShots(shots);
  const gains = (id: string) => b.clips.find((c) => c.clipId === id)!.gains;

  it("moves each shot towards the film's medians, not to neutral: colour by at most 30 %, exposure at most 2/3 stop", () => {
    expect(b.target).toEqual({ luminance: 0.2, red: 1, blue: 1 });
    expect(gains("a")).toEqual([1, 1, 1]);
    const [r, g, bl] = gains("blue");
    expect(bl).toBeLessThan(g); // less blue
    expect(r).toBeGreaterThan(g); // more red: warmer
    expect(bl / g).toBeGreaterThanOrEqual(0.7 - 0.01);
    expect(gains("dark")).toEqual([1.587, 1.587, 1.587]); // ten times too dark: 2/3 stop at most
    expect(b.clips.find((c) => c.clipId === "dark")!.why).toBe("+0.67 stop");
  });

  it("never brightens a night shot and keeps a sunset's colour", () => {
    expect(gains("night")).toEqual([1, 1, 1]);
    expect(b.clips.find((c) => c.clipId === "night")!.why).toMatch(/night: not brightened/);
    expect(gains("sunset")).toEqual([1, 1, 1]);
    expect(b.clips.find((c) => c.clipId === "sunset")!.why).toMatch(/sunset: colour kept/);
  });

  it("goes into the LUT as a slope of gain^(1/2.4) after the conversion", () => {
    const lut = buildLut({ profileId: "rec709", size: 17, balance: [2, 1, 0.5] });
    const [r, g, bl] = sampleLut(lut, [0.5, 0.5, 0.5]);
    expect(r).toBeCloseTo(0.5 * 2 ** (1 / 2.4), 3);
    expect(g).toBeCloseTo(0.5, 3);
    expect(bl).toBeCloseTo(0.5 * 0.5 ** (1 / 2.4), 3);
    expect(sampleLut(lut, [0.9, 0.5, 0.5])[0]).toBe(1); // clipped, not wrapped
  });
});

describe("siftcut color balance", () => {
  let workDir: string;
  let manifestPath: string;
  let manifest: Manifest;
  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-balance-"));
    ({ manifest, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir }));
    await detectColor(manifestPath);
  }, 180_000);
  afterAll(() => rm(workDir, { recursive: true, force: true }));

  it("protects a file linked as balance.json", async () => {
    const path = join(workDir, "balance.json"), original = join(workDir, "original");
    await writeFile(original, "mine");
    await symlink(original, path);
    try {
      await expect(balanceColor(manifestPath)).rejects.toThrow(/linked/);
      expect(await readFile(original, "utf8")).toBe("mine");
    } finally {
      await rm(path);
    }
  });

  it("brightens the deliberately dark clip, darkens the overexposed one, and writes one LUT per shot", async () => {
    const { balance, luts } = await balanceColor(manifestPath);
    const of = (file: string) => balance.clips.find((c) => c.clipId === manifest.clips.find((m) => m.relPath === file)!.id)!;
    expect(of("clip14_dark.mp4").gains[1]).toBeGreaterThan(1.2);
    expect(of("clip13_overexposed.mp4").gains[1]).toBeLessThan(0.9);
    expect(luts.length).toBe(balance.clips.length);
    for (const l of luts) expect(existsSync(l)).toBe(true);
    // The preview's LUT for a Rec.709 clip now exists, with its balance in it.
    const dark = of("clip14_dark.mp4");
    const tmpDir = join(workDir, "luts-test");
    await mkdir(tmpDir); // the preview makes it before writing LUTs
    const name = await lutWriter({ color: { clips: [], cameraRules: {}, clipRules: {}, officialLuts: {}, look: "none" } as never, tmpDir, workDir, balance }, [])(dark.clipId);
    expect(name).toMatch(/_balanced\.cube$/);
    // With a look: another file, the look on top of the balance; also for a clip without a balance or a colour record.
    const cinematic = lutWriter({ color: { clips: [], cameraRules: {}, clipRules: {}, officialLuts: {}, look: "cinematic" } as never, tmpDir, workDir, balance }, []);
    expect(await cinematic(dark.clipId)).toBe(`${dark.clipId}_balanced_cinematic.cube`);
    const cube = (f: string) => readFile(join(tmpDir, f), "utf8");
    expect(await cube(`${dark.clipId}_balanced_cinematic.cube`)).toBe(formatCube(buildLut({ profileId: "rec709", lookId: "cinematic", range: "legal", size: 33, balance: dark.gains })));
    expect(await cinematic("not-listed")).toBe("rec709_legal_cinematic.cube");
  }, 180_000);

  it("exports the balance as ASC CDL: a .ccc per clip and an EDL of the cut with ASC_SOP, slope = gain^(1/2.4)", async () => {
    const { balance } = await balanceColor(manifestPath);
    const id = (file: string) => manifest.clips.find((m) => m.relPath === file)!.id;
    const [dark, over, plain] = [id("clip14_dark.mp4"), id("clip13_overexposed.mp4"), id("clip1_2398.mp4")];
    // A clip whose balance changes nothing is left out of both files.
    balance.clips = balance.clips.map((c) => (c.clipId === plain ? { ...c, gains: [1, 1, 1] } : c));
    await writeFile(join(workDir, "balance.json"), JSON.stringify(balance));
    const segments = [dark, plain, over].map((clipId) => ({ clipId, sentenceIds: [], start: 0, end: 2, reason: "Test.", confidence: 1, takeRank: null, alternatives: [], review: false }));
    const used = new Set(segments.map((s) => s.clipId));
    await writeFile(join(workDir, "cut_plan.json"), JSON.stringify({
      schema: "siftcut.cut_plan", version: 1, createdAt: "2026-12-02T00:00:00Z", briefPresetId: "montage",
      params: { pacing: "standard", ...PACING_TABLE.standard, dropRetakes: false, keepFillers: true, order: "time", targetDurationSec: null, aspect: "16:9" },
      targetDurationSec: null, segments, dropped: manifest.clips.filter((c) => !used.has(c.id)).map((c) => ({ clipId: c.id, sentenceIds: [], reason: "Test." })),
      keepPauses: [], pauses: [], totalDurationSec: 6, kind: "montage",
    }));
    const resolve = { scripts: join(workDir, "resolve-scripts"), luts: join(workDir, "resolve-luts") };
    await mkdir(resolve.scripts);
    const { files, timeline, resolveScripts } = await exportCutPlan(manifestPath, { preview: false, resolve });
    // In DaVinci Resolve each balanced shot gets its own LUT, plain footage too.
    expect(resolveScripts!.lutClipIds).toEqual(expect.arrayContaining([dark, over]));
    expect(await readFile(join(resolve.scripts, `${resolveScripts!.lutMenu}.lua`), "utf8")).toContain(`["clip14_dark.mp4"] = "${dark}_balanced.cube"`);
    const ccc = await readFile(files.find((f) => f.endsWith("color-balance.ccc"))!, "utf8");
    const edl = await readFile(files.find((f) => f.endsWith("color-balance.edl"))!, "utf8");
    const slope = (clipId: string) => balance.clips.find((c) => c.clipId === clipId)!.gains.map((g) => (g ** (1 / 2.4)).toFixed(6)).join(" ");
    expect(ccc).toContain(`<ColorCorrection id="clip14_dark.mp4">`);
    expect(ccc).toContain(`<Slope>${slope(dark)}</Slope>`);
    expect(ccc).not.toContain("clip1_2398");
    expect(ccc.match(/<ColorCorrection /g)).toHaveLength(2);
    const events = edl.split("\n").filter((l) => /^\d{3}  /.test(l));
    expect(events).toHaveLength(2);
    // Record times are the timeline's: the overexposed clip plays third, after two 2 s pieces.
    const third = timeline.pieces[2]!;
    expect(events[1]).toMatch(/ 00:00:0\d:\d\d 00:00:0\d:\d\d$/);
    expect(events[1]!.split(/\s+/).at(-2)).toBe(formatTc(third.offset, timeline.fps));
    expect(edl).toContain(`*ASC_SOP (${slope(over)})(0.000000 0.000000 0.000000)(1.000000 1.000000 1.000000)`);
    expect(edl).toContain("* FROM CLIP NAME: clip13_overexposed.mp4");
  }, 180_000);

  it("puts no look on log it cannot convert", async () => {
    const clip = { clipId: "a", relPath: "a.MP4", camera: "DJI OsmoPocket3", range: "legal", looksLog: true, evidence: [] };
    const warnings: PreviewWarning[] = [];
    for (const profile of [null, "dji-dlog-m"]) {
      const color = { clips: [{ ...clip, profile }], cameraRules: {}, clipRules: {}, officialLuts: {}, look: "cinematic" };
      expect(await lutWriter({ color: color as never, tmpDir: "/nonexistent", workDir: "/nonexistent" }, warnings)("a")).toBeNull();
    }
    expect(warnings[1]!.message).toContain('--official-lut "dji-dlog-m=');
  });

  it("names clips that look like log in no known format once per camera, with the command that tells SiftCut", async () => {
    const clip = (clipId: string, camera: string | null) =>
      ({ clipId, relPath: `${clipId}.MP4`, camera, range: "legal", profile: null, source: "unknown", confidence: 0, looksLog: true, evidence: [] });
    const color = { clips: [clip("a", "DJI OsmoPocket3"), clip("b", "DJI OsmoPocket3"), clip("c", null)], cameraRules: {}, clipRules: {}, officialLuts: {}, look: "none" };
    const warnings: PreviewWarning[] = [];
    const lut = lutWriter({ color: color as never, tmpDir: "/nonexistent", workDir: "/nonexistent" }, warnings);
    expect(await Promise.all(["a", "b", "c"].map(lut))).toEqual([null, null, null]);
    expect(warnings.map((w) => w.code)).toEqual(["no_lut", "no_lut"]);
    expect(warnings[0]!.message).toMatch(/^2 clips \(a\.MP4, …\) look like log from DJI OsmoPocket3, /);
    expect(warnings[0]!.message).toContain('--camera "DJI OsmoPocket3=dji-dlog-m"');
    expect(warnings[0]!.message).toContain('--official-lut "dji-dlog-m=');
    expect(warnings[1]!.message).toMatch(/^c\.MP4 looks like log, .*--clip "<file>=<profile>"/);
    expect(warnings[1]!.message).not.toContain("dji-dlog-m");
  });
});
