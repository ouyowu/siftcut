import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { time } from "@siftcut/core";
import { exportCommand } from "../src/export-cmd.ts";
import { scanCommand } from "../src/scan-cmd.ts";

// What --lang zh prints, without exporting or scanning anything.
const fake = vi.hoisted(() => ({ exported: null as unknown, scanned: null as unknown }));
vi.mock("@siftcut/core", async (original) => ({
  ...await original<typeof import("@siftcut/core")>(),
  exportCutPlan: async () => fake.exported,
  resolveFolders: () => null,
  scanFolder: async () => fake.scanned,
}));

const out: string[] = [];
const log = vi.spyOn(console, "log").mockImplementation((s = "") => void out.push(String(s)));
afterEach(() => { out.length = 0; log.mockClear(); });
/** Three English words in a row: a sentence that was left untranslated (names of menus and files are shorter). */
const ENGLISH = /\b[a-z]{2,} [a-z]{2,} [a-z]{2,}\b/;

const exported = (status: "pass" | "draft") => ({
  timeline: { width: 1920, height: 1080, fps: time.parseRational("25")!, duration: 250n, pieces: [{ markers: [], media: { clipId: "c1" } }], overlays: [] },
  targetDurationSec: 60,
  files: ["preflight.json", "timeline.fcpxml", "timeline.xml", "timeline-markers.edl", "preview.mp4"].map((f) => join("/w/export", f)),
  warnings: [],
  preflight: { status, exitCode: status === "pass" ? 0 : 2, plan: "cut_plan.json", checked: { segments: 3, clips: 2 }, invalid: [], gaps: status === "pass" ? [] : [{ code: "unbound", at: "segments[1]", message: "m" }] },
  resolveScripts: { importMenu: "SiftCut import demo", lutMenu: "SiftCut LUT demo", lutClipIds: ["c1"], files: [] },
});

it("says everything after an export in Chinese, with what the English says", async () => {
  fake.exported = exported("draft");
  expect(await exportCommand("m", { format: "all", preview: true, lang: "zh" })).toBe(2);
  const text = out.join("\n");
  expect.soft(out.filter((l) => ENGLISH.test(l) && !l.startsWith("缺口 ["))).toEqual([]);
  // Resolve's one-click script and its LUT script, Final Cut Pro, and where to report a Premiere import.
  expect.soft(text).toContain('"SiftCut import demo"');
  expect.soft(text).toContain('"SiftCut LUT demo"');
  expect.soft(text).toMatch(/Final Cut Pro.*timeline\.fcpxml/);
  expect.soft(text).toContain("https://github.com/ouyowu/siftcut/issues");
  // A draft says where its gaps are listed, as the English does.
  expect(text).toContain(join("/w/export", "preflight.json"));
});

it("counts what a passed preflight checked, and says the stills were skipped, in Chinese", async () => {
  fake.exported = { ...exported("pass"), resolveScripts: undefined };
  expect(await exportCommand("m", { format: "all", preview: false, verifyStills: true, lang: "zh" })).toBe(0);
  const text = out.join("\n");
  expect.soft(out.filter((l) => ENGLISH.test(l))).toEqual([]);
  expect.soft(text).toMatch(/预检通过.*3 段.*2 条素材/);
  expect(text).toMatch(/静帧.*--no-preview/);
});

it("refuses an unknown format in Chinese too", async () => {
  await expect(exportCommand("m", { format: "mov", preview: true, lang: "zh" })).rejects.toThrow(/未知的时间线格式.*mov.*fcpxml/);
  await expect(exportCommand("m", { format: "mov", preview: true })).rejects.toThrow(/Unknown timeline format/);
});

it("marks the clips of a scan in Chinese, every mark", async () => {
  const clip = (more: object) => ({
    relPath: "a.mp4", status: "candidate", durationSec: 3, rejectReasons: [], proxy: null, scenes: [{}],
    flags: { vfr: false, longSilence: false, noAudio: false, blurry: false, overexposed: false, underexposed: false },
    creationTime: { valid: true }, video: { nominalFps: "25" }, ...more,
  });
  fake.scanned = { manifestPath: "/w/manifest.json", reused: 0, manifest: { warnings: [{ code: "vfr", clip: "b.mp4", message: "x" }], clips: [
    clip({ flags: { vfr: true, longSilence: true, noAudio: true, blurry: true, overexposed: true, underexposed: true }, scenes: [{}, {}, {}], creationTime: { valid: false, issue: "implausible" } }),
    clip({ relPath: "b.mp4", status: "rejected", rejectReasons: ["misfire", "black", "no_video"], creationTime: { valid: false, issue: "missing" } }),
  ] } };
  await scanCommand(tmpdir(), { lang: "zh" });
  const text = out.join("\n");
  expect.soft(text).not.toMatch(/REJECT|long-silence|no-audio|blurry|overexposed|underexposed|-scenes|time:|misfire|black|no_video|implausible|missing/);
  expect.soft(text).toMatch(/可变帧率.*长时间静音.*无音轨.*模糊.*过曝.*欠曝.*3 个场景.*拍摄时间不可信/);
  expect.soft(text).toMatch(/未入选：误触.*黑屏.*无画面.*无拍摄时间/);
  // The same advice as the English: make the copy before editing; the originals stay as they are.
  expect(text).toMatch(/剪辑前.*固定帧率副本.*原片未改动/);
  fake.scanned = { ...(fake.scanned as object) };
  out.length = 0;
  await scanCommand(tmpdir(), {});
  expect(out.join("\n")).toMatch(/REJECT:misfire.*\n?.*|long-silence no-audio blurry overexposed underexposed 3-scenes time:implausible/);
});

it("says that OTIO leaves out the place's own sound of the shots that keep it, in both languages", async () => {
  const withAmbient = () => {
    const e = exported("pass") as ReturnType<typeof exported> & { timeline: { pieces: object[] } };
    e.timeline.pieces = [{ markers: [], media: { clipId: "c1" }, ambient: true }, { markers: [], media: { clipId: "c1" }, ambient: true }, { markers: [], media: { clipId: "c1" } }];
    return { ...e, files: [...e.files, join("/w/export", "timeline.otio")], resolveScripts: undefined };
  };
  fake.exported = withAmbient();
  await exportCommand("m", { format: "all", preview: true });
  expect.soft(out.join("\n")).toMatch(/timeline\.otio.*2 shots.*own sound.*timeline\.fcpxml/s);
  out.length = 0;
  await exportCommand("m", { format: "all", preview: true, lang: "zh" });
  expect.soft(out.join("\n")).toMatch(/timeline\.otio.*2 个镜头.*现场声.*timeline\.fcpxml/s);
  // Nothing to say without OTIO, or without such shots.
  out.length = 0;
  fake.exported = { ...withAmbient(), files: exported("pass").files };
  await exportCommand("m", { format: "all", preview: true });
  fake.exported = { ...exported("pass"), files: [...exported("pass").files, join("/w/export", "timeline.otio")] };
  await exportCommand("m", { format: "all", preview: true });
  expect(out.join("\n")).not.toMatch(/own sound/);
});

// The words agreed for --lang zh (the table is in the review of 2026-12-27): one word for one thing.
it("keeps to one Chinese word for one thing after an export, and names Resolve's menus as its window shows them", async () => {
  fake.exported = { ...exported("draft"), warnings: [{ code: "x", message: "m" }], verify: { file: "/w/export/verify.jpg", tiles: [], frames: 250, expectedFrames: 250, decodeErrors: [], loudness: { integrated: -16, truePeak: -1 }, ok: true } };
  await exportCommand("m", { format: "all", preview: true, verifyStills: true, lang: "zh" });
  const text = out.join("\n");
  // What the preflight left open is a 缺口; 待核对 is only for the lines to check in the cut.
  expect.soft(text).toMatch(/1 个缺口/);
  expect.soft(text).not.toMatch(/项待核对/);
  expect.soft(text).toMatch(/\d 处待核对/);
  expect.soft(text).toMatch(/^缺口 \[unbound\]/m);
  expect.soft(text).toMatch(/^警告 \[x\]/m);
  // 达芬奇, its 项目, and menu names in English with the Chinese beside them, steps joined by →.
  expect.soft(text).toContain("达芬奇（DaVinci Resolve）");
  expect.soft(text).not.toMatch(/工程|DaVinci Resolve：| > /);
  expect.soft(text).toMatch(/Workspace（工作区）→ Scripts（脚本）→/);
  expect.soft(text).toMatch(/File（文件）→ Import（导入）→ XML/);
  // A web address is followed by a space, not by Chinese punctuation a terminal would take into the link.
  expect.soft(text).toMatch(/siftcut\/issues /);
  // The stills check, in Chinese.
  expect.soft(text).toMatch(/静帧校验：\/w\/export\/verify\.jpg[\s\S]*解码：每一帧都能解码。[\s\S]*帧数：250，和时间线一致。[\s\S]*声音：-16\.0 LUFS，真峰值 -1\.0 dBTP。/);
  expect(out.filter((l) => ENGLISH.test(l))).toEqual([]);
});

it("says a draft that is short has not reached its length, not that it is 60 seconds short", async () => {
  fake.exported = { ...exported("draft"), preflight: { ...exported("draft").preflight, gaps: [{ code: "short_of_target", at: "totalDurationSec", message: "m" }] } };
  await exportCommand("m", { format: "all", preview: true, lang: "zh" });
  expect.soft(out.join("\n")).toMatch(/粗剪已做好：10\.0 秒（你要 60 秒；素材不够长/);
  expect(out.join("\n")).not.toMatch(/短于目标 60 秒/);
});

it("says what a colour balance did to each shot in Chinese", async () => {
  const { whyZh } = await import("../src/color-cmd.ts");
  expect.soft(whyZh("+0.15 stop, warmer")).toBe("曝光 +0.15 档，调暖");
  expect.soft(whyZh("-0.27 stop, cooler")).toBe("曝光 -0.27 档，调冷");
  expect.soft(whyZh("night: not brightened, sunset: colour kept")).toBe("夜景：没有提亮，日落：颜色保持原样");
  expect.soft(whyZh("colour not judged: too little near grey")).toBe("没有判断颜色：画面里接近灰色的部分太少");
  expect.soft(whyZh("already close")).toBe("已经接近，没有调整");
  // Every reason balance.ts can give is known here: none comes out in English.
  const source = await (await import("node:fs/promises")).readFile(new URL("../../core/src/color/balance.ts", import.meta.url), "utf8");
  const reasons = [...source.matchAll(/why\.push\((?:[^"`]*\? )?"([^"]+)"(?: : "([^"]+)")?\)/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean) as string[];
  expect(reasons.length).toBeGreaterThanOrEqual(5);
  expect(reasons.map(whyZh).filter((t) => ENGLISH.test(t) || /^[a-z ]+$/.test(t))).toEqual([]);
});

it("calls a shot taken by accident 误触 everywhere", async () => {
  const { labelName } = await import("@siftcut/core");
  expect(labelName("accident", "zh")).toBe("误触");
});

