import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { time } from "@siftcut/core";
import { exportCommand } from "../src/export-cmd.ts";
import { scanCommand } from "../src/scan-cmd.ts";

// What --lang zh prints, without exporting or scanning anything.
const fake = vi.hoisted(() => ({ exported: null as unknown, scanned: null as unknown, done: null as unknown }));
vi.mock("@siftcut/core", async (original) => ({
  ...await original<typeof import("@siftcut/core")>(),
  exportCutPlan: async () => fake.exported,
  resolveFolders: () => null,
  scanFolder: async () => fake.scanned,
  transcribeManifest: async () => fake.done,
  findTakes: async () => fake.done,
  createCutPlan: async () => fake.done,
  preflightCutPlan: async () => fake.done,
  makeCatalog: async () => fake.done,
  saveSeries: async () => fake.done,
  compareWithFinished: async () => fake.done,
  recordLessons: async () => {},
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

/** Runs a command in Chinese, then in English: both must say something, and only the second in English sentences. */
const both = async (command: (lang: string) => Promise<unknown>) => {
  await command("zh");
  const zh = [...out];
  out.length = 0;
  await command("en");
  expect.soft(zh.filter((l) => ENGLISH.test(l))).toEqual([]);
  expect.soft(out.join("\n")).not.toMatch(/[\u4e00-\u9fff]/);
  return zh.join("\n");
};

it("transcribe: Chinese messages, and that --lang zh is not the language of the speech", async () => {
  const { transcribeCommand } = await import("../src/transcribe-cmd.ts");
  const s = { cutIn: 0, cutOut: 1, text: "Hi." };
  const clips = [{ id: "a", relPath: "a.mp4" }, { id: "b", relPath: "b.mp4" }];
  fake.done = {
    manifest: { clips }, transcribed: 2, reused: 1, vocabulary: "Mia", skipped: [{ clip: "c.mp4", reason: "mostly silent (B-roll)" }, { clip: "d.mp4", reason: "rejected" }, { clip: "e.mp4", reason: "no audio" }],
    transcripts: new Map([["a", { sentences: [{ ...s, ng: true, ngReason: "false_start", retakeOf: "s2" }, { ...s, ng: false }], unheard: [{}], discarded: null }], ["b", { sentences: [], unheard: [], discarded: { reason: "r", sentences: [] } }]]),
  };
  const zh = await both((lang) => transcribeCommand("m", { language: "en", lang }));
  expect.soft(zh).toMatch(/按英语转写.*-l zh/);
  expect.soft(zh).toMatch(/2 句，其中 NG 1 句[\s\S]*NG:没说完 → s2[\s\S]*已弃用[\s\S]*1 句未采用[\s\S]*c\.mp4：大部分静音[\s\S]*d\.mp4：未入选[\s\S]*e\.mp4：无音轨[\s\S]*新转写 2 条素材，复用 1 条/);
  out.length = 0;
  await transcribeCommand("m", { language: "zh", lang: "zh" });
  expect(out.join("\n")).not.toContain("按英语转写");
});

it("takes: Chinese messages", async () => {
  const { takesCommand } = await import("../src/takes-cmd.ts");
  const take = (rank: number) => ({ rank, total: 0.9, clipId: "a", sentenceId: "s1", start: 0, end: 1, reason: "r", scores: { completeness: 1, fluency: 1, audio: 1, picture: null } });
  const group = (reviewReason: string | null) => ({ id: "t1", line: "Hi.", review: !!reviewReason, reviewReason, best: take(1), alternatives: [take(2)] });
  fake.done = { sentences: 9, takesPath: "/w/takes.json", takes: { groups: [group("close"), group("no_complete_take"), group(null)] } };
  expect.soft(await both((lang) => takesCommand("m", { lang }))).toMatch(/分数太接近[\s\S]*完整 1\.00[\s\S]*没有一遍是完整的[\s\S]*9 句里有 3 句说了不止一遍，2 句待核对/);
  out.length = 0;
  fake.done = { sentences: 0 };
  expect(await both((lang) => takesCommand("m", { lang }))).toContain("siftcut transcribe");
});

it("plan and plan --check: Chinese messages, the same exit code", async () => {
  const { planCommand } = await import("../src/plan-cmd.ts");
  const pause = (at: number, keptSec: number) => ({ clipId: "a", start: at, end: at + 2, keptSec });
  const segment = { sentenceIds: [], alternatives: [{}], review: true, start: 0, end: 5, clipId: "a", confidence: 1, reason: "r" };
  const plan = { segments: [segment], dropped: [{ clipId: "b", sentenceIds: [], reason: "r" }], params: { maxPauseSec: 1 }, pauses: [pause(1, 2), pause(5, 1), pause(9, 1)], keepPauses: [{ clipId: "a", time: 6 }], totalDurationSec: 5 };
  fake.done = { plan, planPath: "/w/cut_plan.json", backupPath: "/w/old.json", warnings: [{ code: "x", message: "m" }] };
  const zh = await both((lang) => planCommand("m", { keepPause: [], lang }));
  expect.soft(zh).toMatch(/整条素材  （另有 1 遍可选）/);
  expect.soft(zh).toMatch(/未采用：[\s\S]*超过 1 秒的停顿[\s\S]*：保留[\s\S]*缩短到 1 秒，按你的标记[\s\S]*--force --keep-pause a@10\.0[\s\S]*警告 \[x\][\s\S]*1 段待核对[\s\S]*备份在/);
  await expect(planCommand("m", { keepPause: ["bad"], lang: "zh" })).rejects.toThrow(/写法/);
  await expect(planCommand("m", { keepPause: [], sort: "x", lang: "zh" })).rejects.toThrow(/只能是/);
  out.length = 0;
  fake.done = { report: exported("draft").preflight, checked: { plan } };
  expect.soft(await planCommand("m", { keepPause: [], check: true, lang: "zh" })).toBe(2);
  expect(out.join("\n")).toMatch(/预检：草稿（退出码 2）[\s\S]*1 段，5\.0 秒/);
});

it("check: a plan that cannot be exported, in Chinese", async () => {
  const { checkCommand } = await import("../src/export-cmd.ts");
  fake.done = { writable: false, report: { status: "invalid", exitCode: 1, plan: "cut_plan.json", invalid: [{ at: "x", message: "m", code: "c" }], gaps: [], checked: { segments: 0, clips: 0 } } };
  expect.soft(await checkCommand("m", { lang: "zh" })).toBe(1);
  expect(out.join("\n")).toMatch(/预检：无效（退出码 1），cut_plan\.json 里有 1 个问题/);
});

it("catalog and series: Chinese messages", async () => {
  const { catalogCommand, seriesCommand } = await import("../src/series-cmd.ts");
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  fake.done = { path: "/w/catalog.json", catalog: { sheets: ["1"], clips: [{ id: "a", recordedAt: null, sheet: 1, tile: 2, durationSec: 60, copyOf: "b", opening: "" }] } };
  expect.soft(await both((lang) => catalogCommand(tmpdir(), { lang }))).toMatch(/无拍摄时间.*b 的副本[\s\S]*1 条素材，共 1 分钟，1 张[\s\S]*下一步/);
  stderr.mockRestore();
  out.length = 0;
  const file = join(await mkdtemp(join(tmpdir(), "series-zh-")), "plan.json");
  await writeFile(file, "{}");
  await expect(seriesCommand(tmpdir(), file, { lang: "zh" })).rejects.toThrow(/不是有效的分集方案/);
});

it("compare: Chinese messages", async () => {
  const { compareCommand } = await import("../src/export-cmd.ts");
  const r = { kept: 3, planned: 4, keptSec: 6, plannedSec: 8 };
  fake.done = { files: ["/w/compare/film.md"], comparison: { retention: { shot: r, line: r, broll: null }, lessons: [{ id: "L1", chosen: r, others: r }], added: [{}], moved: 2, unread: [{}] } };
  expect(await both((lang) => compareCommand("m", "film.fcpxml", { lang }))).toMatch(/镜头：4 段留下 3 段（75%）；8 秒里留下 6 秒[\s\S]*对白：[\s\S]*规则 L1：[\s\S]*新增 1 段，换了位置 2 段[\s\S]*警告：1 个/);
});
