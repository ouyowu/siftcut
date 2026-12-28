import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { symlink, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mediaOf, exportDir, DROP_KINDS, NOISY_AUDIO_BELOW, SEAM_DIR, readSeams, buildTimeline, checkCuts, cutMargin, dropClassifier, exportCutPlan, organizeFootage, recordingDay, parseFps, SOFT_FADE_SEC, BED_FADE_SEC, splitNames, subtitleCues, subtitleLines, taiwanese, timelineCaptions, titlePieces, zoomKeys, softenCutsInSound, type CutCheck, formatTimecode, parseTimecode, toFcpxml, toOtio, toXmeml, type ExportMedia, type Timeline } from "../src/export/index.ts";
import type { TakeGroup } from "../src/takes/schema.ts";
import type { Sentence, Transcript } from "../src/transcribe/schema.ts";
import { AMBIENT_LUFS, measureLoudness } from "../src/export/loudness.ts";
import { samplesAt } from "../src/export/timeline.ts";
import { writeSeams } from "../src/export/seams.ts";
import { toMarkersEdl } from "../src/export/markers-edl.ts";
import { chapterMarkers } from "../src/export/review.ts";
import type { Manifest } from "../src/manifest/schema.ts";
import { getClip, saveClipSummary } from "../src/director/index.ts";
import { checkCutPlan, createCutPlan, readCutPlan, type CutPlan, type CutSegment } from "../src/plan/index.ts";
import { PACING_TABLE, createEditBrief, writeEditBrief } from "../src/presets/index.ts";
import { projectName } from "../src/paths.ts";
import { scanFolder } from "../src/scan.ts";
import { resolveToolPaths } from "../src/tools.ts";
import { cmp, div, framesToSeconds, mul, parseRational, rat, toNumber, toString, type Rational } from "../src/time/rational.ts";
import { buildTranscript } from "../src/transcribe/index.ts";
import { readWavMono16 } from "../src/transcribe/wav.ts";
import { groupSentences, parseWhisperWords, type Word } from "../src/transcribe/whisper.ts";
import { FOOTAGE_DIR, GENERATED_DIR, VOICE_DIR, type ExpectedClip, type VoiceScript } from "../../../scripts/gen-fixtures.ts";

// ---------------------------------------------------------------------------
// A fixed project covering what real footage mixes; no files are read, so the golden files are the same everywhere.
// ---------------------------------------------------------------------------

const media = (clipId: string, path: string, fps: string, seconds: number, more: Partial<ExportMedia> & { timecode?: string } = {}): ExportMedia => {
  const rate = parseFps(fps);
  const { timecode, ...rest } = more;
  const tc = parseTimecode(timecode ?? null, rate);
  const total = mul(rat(seconds), rate);
  return {
    clipId, path, fps: rate, frames: total.num / total.den, startFrame: tc.frame, dropFrame: tc.dropFrame,
    width: 1920, height: 1080, audioChannels: 2, audioRate: 48000, color: "rec709", ...rest,
  };
};
it.each(["..json", "...json", "seams.json", ".tmp.json", ".verify.json"])("keeps %s out of shared export and scratch folders", (name) => {
  expect(() => exportDir("/work/manifest.json", name)).toThrow(/plan/i);
});

it.each(["preflight.json", "timeline.fcpxml", "preview.mp4", "seams", "alternate", ""])("does not overwrite links in export/%s", async (name) => {
  const work = await mkdtemp(join(tmpdir(), "siftcut-links-"));
  try {
    if (name) await mkdir(join(work, "export"));
    await writeFile(join(work, "original"), "mine");
    await symlink(name && name.includes(".") ? join(work, "original") : work, join(work, "export", name));
    await expect(exportCutPlan(join(work, "manifest.json"), { preview: false, planPath: name === "alternate" ? join(work, "alternate.json") : undefined })).rejects.toThrow(/linked/);
    expect(readFileSync(join(work, "original"), "utf8")).toBe("mine");
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

it("limits a rotated 59.94 picture to its frames even with a longer audio track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "siftcut-duration-"));
  try {
    const src = join(dir, "a.mp4");
    const out = join(dir, "旅 & #100% ' test.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=60000/1001:d=1", "-f", "lavfi", "-i", "anullsrc=d=2", "-c:v", "libx264", src]);
    execFileSync("ffmpeg", ["-v", "error", "-display_rotation", "90", "-i", src, "-c", "copy", out]);
    expect(await mediaOf(out, "a", resolveToolPaths())).toMatchObject({ width: 90, height: 160, frames: 60n });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const MEDIA = new Map(
  [
    media("film", "/footage/法会 & \"day 1\"/clip #1 100%.mp4", "24000/1001", 20),
    media("drop", "/footage/drop.mov", "30000/1001", 20, { timecode: "01:00:00;00" }),
    media("ndf", "/footage/ndf.mp4", "30", 20, { timecode: "10:00:00:00", audioChannels: 1 }),
    media("phone", "/footage/IMG_1403.MOV", "60", 20, { gainDb: 6.5 }),
    media("pal", "/footage/silent.mp4", "25", 10, { audioChannels: 0, audioRate: 0 }),
    media("hlg", "/footage/DJI_0001.MP4", "30000/1001", 20, { width: 3840, height: 2160, color: "hlg", timecode: "00:59:59:29" }),
    media("vertical", "/footage/vertical.mp4", "60000/1001", 10, { width: 1080, height: 1920 }),
    media("proxy", "/work/proxies/vfr_cfr.mp4", "30", 6),
  ].map((m) => [m.clipId, m]),
);

const seg = (clipId: string, start: number, end: number, more: Partial<CutSegment> = {}): CutSegment => ({
  clipId, sentenceIds: ["s1"], start, end, reason: "The only take of this line.", confidence: 0.8, takeRank: null, alternatives: [], review: false, ...more,
});
const planWith = (aspect: CutPlan["params"]["aspect"], segments: CutSegment[]): CutPlan =>
  ({ params: { aspect }, segments }) as unknown as CutPlan;

const PROJECT = (aspect: CutPlan["params"]["aspect"] = "16:9") =>
  planWith(aspect, [
    seg("film", 1.234, 4.321),
    // One piece: the second sentence continues where the first ends.
    seg("drop", 2, 5.005, { sentenceIds: ["s1"] }),
    seg("drop", 5.005, 8.1, {
      sentenceIds: ["s2"], confidence: 0.4, review: true, takeRank: 1,
      reason: 'Best of 2: complete & fluent. "Too close" <to call>\nsecond line',
      alternatives: [{ clipId: "ndf", sentenceIds: ["s4"], start: 3.1, end: 5.25, score: 0.87 }],
    }),
    // Not one piece: a pause was cut out.
    seg("drop", 9, 10.5, { sentenceIds: ["s3"] }),
    seg("ndf", 0, 2.5),
    seg("phone", 4.4667, 8.19),
    seg("pal", 0, 10, { sentenceIds: [], confidence: 0.3, review: true, reason: "No speech: the whole clip is kept to choose from." }),
    seg("hlg", 12.0001, 20),
    seg("vertical", 1, 3),
    seg("proxy", 2, 4.5),
    // The end is past the last whole frame, and this one is shorter than two fades.
    seg("phone", 19.98, 20),
  ]);

it("keeps two framings of one take apart, though the second begins where the first ends", () => {
  const two = (a: Partial<CutSegment>, b: Partial<CutSegment>) => buildTimeline(planWith("9:16", [seg("film", 1, 3, a), seg("film", 3, 5, b)]), MEDIA, { name: "t" }).pieces;
  expect.soft(two({}, {})).toHaveLength(1);
  expect.soft(two({ frameX: 0.2 }, { frameX: 0.2 })).toHaveLength(1);
  expect.soft(two({ frameX: 0.2 }, { frameX: 0.8 }).map((p) => p.frameX)).toEqual([0.2, 0.8]);
  expect(two({}, { fit: "blur" })).toHaveLength(2);
});

it("keeps invalid XML characters out of editor exports while preserving emoji", () => {
  const t = buildTimeline(PROJECT(), MEDIA, { name: "trip\uffff 🌴" });
  for (const xml of [toFcpxml(t), toXmeml(t)]) {
    expect(xml).not.toContain("\uffff");
    expect(xml).toContain("🌴");
  }
});

const COMBINATIONS: Array<{ name: string; fps: string; aspect: CutPlan["params"]["aspect"] }> = [
  { name: "23.976-16x9", fps: "23.976", aspect: "16:9" },
  { name: "29.97-16x9", fps: "29.97", aspect: "16:9" },
  { name: "30-16x9", fps: "30", aspect: "16:9" },
  { name: "60-16x9", fps: "60", aspect: "16:9" },
  { name: "29.97-9x16", fps: "29.97", aspect: "9:16" },
  { name: "29.97-1x1", fps: "29.97", aspect: "1:1" },
];
// With a rendered place card on V3, cut short by an emphasis word after it.
const timelineFor = (c: (typeof COMBINATIONS)[number]) => {
  const t = buildTimeline(PROJECT(c.aspect), MEDIA, { name: "法会 & tests", fps: parseFps(c.fps) });
  const card = media("titles/place-大阪.mov", "/work/titles/place-大阪.mov", "29.97", 3, { audioChannels: 0, audioRate: 0 });
  const word = media("titles/emphasis-好吃.mov", "/work/titles/emphasis-好吃.mov", "29.97", 2, { audioChannels: 0, audioRate: 0 });
  t.titles = titlePieces(
    [
      { title: { kind: "place", text: "大阪", file: "titles/place-大阪.mov", start: 2, end: 5 }, media: card },
      { title: { kind: "emphasis", text: "好吃", file: "titles/emphasis-好吃.mov", start: 4.5, end: 6.5 }, media: word },
    ],
    t,
  );
  return t;
};
const GOLDEN = join(import.meta.dirname, "golden", "export");

// A montage: picture only, two songs back to back, dissolves, shots moved in a vertical frame, chapter markers.
const MONTAGE = (): Timeline => {
  const shot = (clipId: string, start: number, end: number, more: Partial<CutSegment> = {}) =>
    seg(clipId, start, end, { sentenceIds: [], reason: "On the beat.", frameX: 0.3, ...more });
  const plan = {
    ...planWith("9:16", [
      shot("film", 2, 4.5),
      shot("hlg", 3, 5.1, { frameX: 0.5, motion: "in" }),
      shot("phone", 6, 8.2, { transition: { type: "dissolve", sec: 0.4 } }),
      shot("vertical", 2, 4, { frameX: undefined }),
      shot("drop", 10, 12.6, { frameX: 0.75, transition: { type: "dissolve", sec: 0.4 } }),
    ]),
    kind: "montage",
    chapters: [{ segment: 0, title: "2026-11-20 09:00" }, { segment: 2, title: "2026-11-21 14:05" }],
  } as unknown as CutPlan;
  const pictures = new Map([...MEDIA].map(([id, m]) => [id, { ...m, audioChannels: 0 }]));
  const t = buildTimeline(plan, pictures, { name: "法会 montage", fps: parseFps("29.97"), moreMarkers: chapterMarkers(plan), onTotal: true });
  const half = t.duration / 2n;
  t.music = [
    { at: 0n, path: "/music/first song.mp3", start: 120n, duration: half, available: half + 120n, channels: 2, sampleRate: 44100, gainDb: 0 },
    { at: half, path: "/music/二.m4a", start: 0n, duration: t.duration - half, available: 9000n, channels: 2, sampleRate: 48000, gainDb: -6 },
  ];
  return t;
};

it("makes the timeline the size most of the cut is shot in, not its first shot's", () => {
  const shot = (clipId: string, start: number, end: number) => seg(clipId, start, end, { sentenceIds: [], reason: "On the beat." });
  const plan = { ...planWith("16:9", [shot("film", 2, 3), shot("hlg", 3, 8), shot("hlg", 9, 12)]), kind: "montage" } as unknown as CutPlan;
  const t = buildTimeline(plan, MEDIA, { name: "size", fps: parseFps("29.97"), onTotal: true });
  expect(Math.min(MEDIA.get("film")!.width, MEDIA.get("film")!.height)).toBeLessThan(Math.min(MEDIA.get("hlg")!.width, MEDIA.get("hlg")!.height));
  expect(t.height).toBe(Math.min(MEDIA.get("hlg")!.width, MEDIA.get("hlg")!.height));
});

// The Japan montage in Resolve 21.2.1 (REPORT-RESOLVE-3): 25 fps clips in a 23.976 timeline start where the FCPXML's do
// when the source time is the start timecode at the timeline's rate plus whole timeline frames (and half a frame).
it("writes OTIO source times Resolve reads, so 25 fps clips in a 23.976 timeline start where they should", () => {
  const pal = (clipId: string, timecode: string) => media(clipId, `/footage/${clipId}.MP4`, "25", 30, { timecode });
  const clips = new Map([pal("0150", "02:30:57:16"), pal("0212", "00:18:31:13")].map((m) => [m.clipId, m]));
  const plan = { ...planWith("16:9", [seg("0150", 0, 2.5, { sentenceIds: [] }), seg("0212", 41 / 25, 4, { sentenceIds: [] })]), kind: "montage" } as unknown as CutPlan;
  const t = buildTimeline(plan, clips, { name: "pal", fps: parseFps("23.976"), onTotal: true });
  type Clip = { source_range: { start_time: { rate: number; value: number } }; markers: Array<{ marked_range: { start_time: { value: number } }; metadata: { Resolve_OTIO: { Note: string } }; comment: string }> };
  const otio = JSON.parse(toOtio(t)) as { tracks: { children: Array<{ children: Clip[] }> } };
  const [a, b] = otio.tracks.children[0]!.children;
  expect(a!.source_range.start_time.rate).toBeCloseTo(24000 / 1001, 9);
  expect(a!.source_range.start_time.value).toBeCloseTo((226441 / 25) * (24000 / 1001) + 0.5, 6);
  expect(b!.source_range.start_time.value).toBeCloseTo((27788 / 25) * (24000 / 1001) + Math.round((41 / 25) * (24000 / 1001)) + 0.5, 6);
  // Markers the same way, with the note where Resolve reads it.
  expect(b!.markers[0]!.marked_range.start_time.value).toBe(b!.source_range.start_time.value);
  expect(b!.markers[0]!.metadata.Resolve_OTIO.Note).toBe(b!.markers[0]!.comment);
});

it("keeps user files beside generated seam sheets on re-export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "siftcut-seams-"));
  try {
    const file = join(dir, "notes.txt");
    await writeFile(file, "my notes");
    await writeSeams(null, buildTimeline(PROJECT(), MEDIA, { name: "trip" }), dir, resolveToolPaths());
    expect(readFileSync(file, "utf8")).toBe("my notes");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("keeps colliding end markers inside the timeline and the EDL title on one line", () => {
  const t = buildTimeline(planWith("16:9", [seg("vertical", 0, 1)]), MEDIA, { name: "my\ntrip" });
  const p = t.pieces[0]!;
  const last = { ...p.markers[0]!, at: t.duration - 1n };
  p.markers = [last, last];
  const edl = toMarkersEdl(t)!;
  expect(edl).toContain("00:00:00:58 00:00:00:59");
  expect(edl).toContain("TITLE: my trip");
});

it("writes the markers as an EDL Resolve adds onto the FCPXML timeline, one per frame, with their colours", () => {
  const t = timelineFor(COMBINATIONS[0]!);
  const edl = toMarkersEdl(t)!;
  const markers = t.pieces.flatMap((p) => p.markers.map((mk) => ({ ...mk, at: p.offset + mk.at })));
  const lines = edl.split("\n").filter((l) => l.includes(" |C:"));
  expect(edl.startsWith("TITLE: 法会 & tests\nFCM: NON-DROP FRAME\n")).toBe(true);
  expect(lines).toHaveLength(markers.length);
  // As Resolve exports it: the note (into Notes), then colour, name and length.
  expect(lines.every((l) => /^[^|\n]* \|C:ResolveColor(Red|Yellow|Green|Cyan|Blue|Purple|Pink) \|M:[^|\n]+ \|D:1$/.test(l))).toBe(true);
  const withNote = markers.find((mk) => mk.note)!;
  expect(lines).toContain(`${withNote.note.replace(/[|\r\n]+/g, " ").trim()} |C:${lines.find((l) => l.includes(`|M:${withNote.title} |`))!.split("|C:")[1]}`);
  const record = edl.split("\n").filter((l) => /^\d{3,}  /.test(l)).map((l) => l.trim().split(/\s+/)[6]!);
  expect(new Set(record).size).toBe(record.length);
  const first = markers.reduce((x, y) => (y.at < x.at ? y : x));
  expect(record[0]).toBe(formatTimecode(first.at, t.fps, false));
  expect(lines.some((l) => l.includes("|C:ResolveColorRed |M:REVIEW"))).toBe(true);
  expect(toMarkersEdl({ ...t, pieces: t.pieces.map((p) => ({ ...p, markers: [] })) })).toBeNull();
});

describe("golden files: montage-29.97-9x16", () => {
  const t = MONTAGE();
  it("has what a montage needs", () => {
    expect(t.pieces.filter((p) => p.dissolveIn > 0n)).toHaveLength(2);
    expect(t.pieces.flatMap((p) => p.markers.filter((m) => m.title.startsWith("Chapter")))).toHaveLength(2);
  });
  it("turns every shot's own sound down: Final Cut Pro plays it whatever srcEnable says", () => {
    const shots = toFcpxml(t).split("<asset-clip ").slice(1).filter((c) => !c.includes('audioRole="music"') || c.includes("srcEnable"));
    expect(shots).toHaveLength(t.pieces.length);
    for (const c of shots) expect(c).toMatch(/srcEnable="video"[\s\S]*<adjust-volume amount="-96dB"\/>/);
  });
  it("FCPXML", () => expect(toFcpxml(t)).toMatchFileSnapshot(join(GOLDEN, "montage-29.97-9x16.fcpxml")));
  it("OTIO", () => expect(toOtio(t)).toMatchFileSnapshot(join(GOLDEN, "montage-29.97-9x16.otio")));
  it("Premiere XML", () => expect(toXmeml(t)).toMatchFileSnapshot(join(GOLDEN, "montage-29.97-9x16.xml")));
});

describe.each(COMBINATIONS)("golden files: $name", (c) => {
  const t = timelineFor(c);
  it("FCPXML", () => expect(toFcpxml(t)).toMatchFileSnapshot(join(GOLDEN, `${c.name}.fcpxml`)));
  it("OTIO", () => expect(toOtio(t)).toMatchFileSnapshot(join(GOLDEN, `${c.name}.otio`)));
  it("Premiere XML", () => expect(toXmeml(t)).toMatchFileSnapshot(join(GOLDEN, `${c.name}.xml`)));
});

describe("names in subtitles", () => {
  it("are kept whole when the film says them often enough to know them", () => {
    const said = ["马来西亚我认为最美的海岛浪中岛", "浪中岛怎么去", "我们在浪中岛住了四天", "热浪岛的人很多"];
    expect(subtitleLines(said[0]! + "最夯最全的旅游攻略它来了")[0]).toMatch(/海岛浪$/); // the dictionary does not know it
    const names = splitNames(said);
    expect([...names]).toEqual(["浪中岛"]);
    expect(subtitleLines(said[0]! + "最夯最全的旅游攻略它来了", names)).toEqual(["马来西亚我认为最美的海岛", "浪中岛最夯最全的旅游攻略它来了"]);
    expect(splitNames(said.slice(0, 2)).size).toBe(0); // twice may be chance
  });

  it("break after a colon, but not inside a time", () => {
    expect(subtitleLines("第一我们来聊一下出行篇:如何到达浪中岛")).toEqual(["第一我们来聊一下出行篇:", "如何到达浪中岛"]);
    expect(subtitleLines("我们的飞机是早上10:30从曼谷起飞去吉隆坡").join("|")).toContain("10:30");
  });
});

describe("subtitles follow the words", () => {
  it("does not end a line with a word that leans on the next one, where only the length says where to cut", () => {
    const text = "爬完这一整天的山路我的感想不是风景很漂亮是同伴跟我很合得来出发前总觉得没问题走了12公里没迷路问了3次路也没走错最后能准时下山靠的是两件事第一带路的人跟看地图的人分开";
    const lines = subtitleLines(text);
    expect(lines.join("")).toBe(text);
    for (const l of lines) {
      expect(l).not.toMatch(/(?:很|没|不|要|也|都|就|把|被|跟|在|第)$/);
      expect([...l].reduce((n, c) => n + (/[\x00-\x7f]/.test(c) ? 0.5 : 1), 0)).toBeLessThanOrEqual(16);
    }
    // Nothing better to cut at: by length, as before.
    expect(subtitleLines("甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥").length).toBe(2);
    // The speaker's pause still comes first.
    expect(subtitleLines("这里的风景真的很\u200b漂亮我们下次还要再来一趟")[0]).toBe("这里的风景真的很");
  });

  const words = [
    { text: "我们终于到了浪中岛", start: 2, end: 3.5 },
    { text: "这个岛真的非常非常安静", start: 5, end: 6.5 },
    { text: "太舒服了", start: 7.2, end: 8 },
  ];
  const transcripts = new Map([["ndf", { words, sentences: [{ id: "s1", text: words.map((w) => w.text).join(""), start: 1.8, end: 8.2, speechStart: 2, speechEnd: 8 }] } as unknown as Transcript]]);
  // The end of the line as an opening shot, another clip, then the whole line.
  const segments = [seg("ndf", 6.9, 8.2, { hook: true }), seg("film", 2, 4, { sentenceIds: [] }), seg("ndf", 1.8, 8.2)];
  const t = buildTimeline(planWith("16:9", segments), MEDIA, { name: "t", fps: parseFps("30") });
  const cues = (subtitles?: CutPlan["subtitles"]) => subtitleCues({ segments, subtitles }, transcripts, t).map((c) => [+c.start.toFixed(2), +c.end.toFixed(2), c.text]);

  it("shows each line while it is said, breaks at the speaker's phrases, and subtitles a line again when it is told again", () => {
    expect(cues()).toEqual([
      // The opening plays only the second half: the first line is not shown there.
      [0, 1.1, "这个岛真的非常非常安静太舒服了"],
      // Spread by length, the first line would have stayed through the pause until 5.75.
      [3.5, 5, "我们终于到了浪中岛"],
      [6.5, 9.5, "这个岛真的非常非常安静太舒服了"],
    ]);
  });

  it("keeps a corrected text with the speaker, whatever was taken out of it", () => {
    const fixed = cues([{ clipId: "ndf", sentenceId: "s1", text: "我们到了浪中岛 这个岛非常安静 太舒服了" }]).slice(1);
    // The last line begins with its own words (8.7), not where its share of the letters would put it (8.17).
    expect(fixed).toEqual([[3.5, 8.7, "我们到了浪中岛 这个岛非常安静"], [8.7, 9.5, "太舒服了"]]);
  });

  it("keeps the spaces between words written with them, also where two such phrases meet in a Chinese line", () => {
    const shown = (phrases: string[], text: string) => {
      const said = phrases.map((w, i) => ({ text: w, start: 2 + i * 0.4, end: 2.4 + i * 0.4 }));
      const line = new Map([["ndf", { words: said, sentences: [{ id: "s1", text, start: 1.8, end: 8.2, speechStart: 2, speechEnd: 8, pauses: [] }] } as unknown as Transcript]]);
      return subtitleCues({ segments: segments.slice(2) }, line, buildTimeline(planWith("16:9", segments.slice(2)), MEDIA, { name: "t", fps: parseFps("30") })).map((c) => c.text);
    };
    const english = "Hello, my name is Sam and this is a camera I bought";
    expect.soft(shown(english.split(" "), english)).toEqual(["Hello, my name is Sam and this is a camera", "I bought"]);
    // Two prices of a real travel clip: 89, then 59, not 8959.
    expect.soft(shown(["原价89", "59马币相当于"], "原价89 59马币相当于")).toEqual(["原价89 59马币相当于"]);
    expect.soft(shown(["有没有人接我们", "summer", "bay"], "有没有人接我们 summer bay")).toEqual(["有没有人接我们summer bay"]);
    // SC-14, on a transcript made before 0.1.10 (these words do not say whether a space was before them): as 0.1.9
    // wrote it. A phrase 16 wide and the space after it is one line, not two. A decimal or a time said in two phrases
    // stays whole. Thai and full-width punctuation are written without spaces (each of those two has its own line here).
    expect.soft(shown(["我们今天一共花掉的钱是人民币是89", "59马币相当于"], "我们今天一共花掉的钱是人民币是89 59马币相当于"), "f2").toEqual(["我们今天一共花掉的钱是人民币是89", "59马币相当于"]);
    expect.soft(shown(["这个西瓜3.", "5公斤"], "这个西瓜3.5公斤"), "g1").toEqual(["这个西瓜3.5公斤"]);
    expect.soft(shown(["我们10:", "30出发"], "我们10:30出发"), "g2").toEqual(["我们10:30出发"]);
    expect.soft(shown(["OK！", "let's go", "我们走"], "OK！let's go 我们走"), "p1").toEqual(["OK！let's go我们走"]);
    expect.soft(shown(["สวัสดี", "ครับ", "我们到了"], "สวัสดีครับ 我们到了"), "t1").toEqual(["สวัสดีครับ我们到了"]);
    expect.soft(shown(["一共1,", "000元"], "一共1, 000元"), "k1").toEqual(["一共1,000元"]);
    expect.soft(shown(["打开https://a.", "com看看"], "打开https://a. com看看"), "u1").toEqual(["打开https://a.com看看"]);
    expect.soft(shown(["打开www.", "example.", "com"], "打开www. example. com"), "u2").toEqual(["打开www.example.com"]);
    expect.soft(shown(["邮箱a@b.", "com"], "邮箱a@b. com"), "u3").toEqual(["邮箱a@b.com"]);
    expect.soft(shown(["用Node.", "js写"], "用Node. js写"), "u4").toEqual(["用Node.js写"]);
  });

  it("SC-33: writes a number, a time or an address that whisper timed in pieces as one, and keeps the space whisper wrote", () => {
    // From whisper's own JSON (in Chinese a segment is a phrase), through the product's parsing and sentences, to the
    // subtitles. `before` is a transcript made before 0.1.10: its words do not say whether a space was before them.
    const heard = (segments: string[], before = false) => {
      const words = parseWhisperWords({ transcription: segments.map((text, i) => ({ text, offsets: { from: 2000 + i * 900, to: 2900 + i * 900 } })) });
      const sentences = groupSentences(words).map((g, i) => ({ id: `s${i + 1}`, text: g.text, start: g.start, end: g.end, speechStart: g.start, speechEnd: g.end, pauses: [] }));
      const cut = [{ ...seg("ndf", 1.8, 8.2), sentenceIds: sentences.map((x) => x.id) }];
      const said = before ? words.map(({ text, start, end }) => ({ text, start, end })) : words;
      const cues = subtitleCues({ segments: cut }, new Map([["ndf", { words: said, sentences } as unknown as Transcript]]), buildTimeline(planWith("16:9", cut), MEDIA, { name: "t", fps: parseFps("30") })).map((c) => c.text);
      return { text: sentences.map((x) => x.text), cues };
    };
    for (const [segments, written] of [
      [["一共1,", "000元"], "一共1,000元"],
      [["打开https:", "//a.com看看"], "打开https://a.com看看"],
      [["我们10:", "30出发"], "我们10:30出发"],
      [["他说OK,", " let's go"], "他说OK, let's go"],
      [["一共1,", "234,", "567元"], "一共1,234,567元"],
      [["发到me@", "a.com吧"], "发到me@a.com吧"],
      // Two prices, said one after the other: no punctuation between them, so they are two.
      [["原价89", "59马币相当于"], "原价89 59马币相当于"],
      [[" Hello,", " my", " name", " is", " Sam"], "Hello, my name is Sam"],
    ] as const) {
      expect.soft(heard([...segments]), segments.join("|")).toEqual({ text: [written], cues: [written] });
    }
    // A transcript of before: the subtitles are what 0.1.9 wrote for it. (It had no space after punctuation in a
    // Chinese line: right for a number, wrong for "OK, let's go", and nothing in the transcript tells the two apart.)
    for (const [segments, was] of [
      [["一共1,", "000元"], "一共1,000元"],
      [["打开https:", "//a.com看看"], "打开https://a.com看看"],
      [["我们10:", "30出发"], "我们10:30出发"],
      [["他说OK,", " let's go"], "他说OK,let's go"],
      [["原价89", "59马币相当于"], "原价89 59马币相当于"],
      [["有没有人接我们", " summer", " bay"], "有没有人接我们summer bay"],
      [[" Hello,", " my", " name", " is", " Sam"], "Hello, my name is Sam"],
    ] as const) {
      expect.soft(heard([...segments], true).cues, `before 0.1.10: ${segments.join("|")}`).toEqual([was]);
    }
  });

  it("falls back to shares of the line when the words do not spell it", () => {
    const loose = new Map([["ndf", { words: [], sentences: transcripts.get("ndf")!.sentences } as unknown as Transcript]]);
    const lines = subtitleCues({ segments: segments.slice(2) }, loose, buildTimeline(planWith("16:9", segments.slice(2)), MEDIA, { name: "t", fps: parseFps("30") }));
    expect(lines.map((c) => [+c.start.toFixed(2), +c.end.toFixed(2)])).toEqual([[0.2, 3.2], [3.2, 6.2]]);
  });
});

describe("a lively cut: zooms, titles the editor draws, title sounds", () => {
  const zoom = (more: object) => ({ clipId: "hlg", start: 3, end: 8, scale: 1.3, in: 1, out: 1, reason: "The joke.", ...more });
  const build = (zooms: object[], segments = [seg("hlg", 2, 12), seg("hlg", 13, 15)]) =>
    buildTimeline({ ...planWith("16:9", segments), zooms } as CutPlan, MEDIA, { name: "t", fps: parseFps("25") });
  const keys = (t: Timeline, i = 0) => zoomKeys(t.pieces[i]!).map(([at, v]) => [Number(at), v]);

  it("pushes in, holds and moves back, in the piece's own frames", () => {
    expect(keys(build([zoom({})]))).toEqual([[25, 1], [50, 1.3], [125, 1.3], [150, 1]]);
    // A cut to the closer picture: one frame.
    expect(keys(build([zoom({ in: 0 })])).slice(0, 2)).toEqual([[25, 1], [26, 1.3]]);
    // From the piece's first frame, however its start in the file is rounded.
    for (const start of [2, 2.01, 2.02]) expect(keys(build([zoom({ start, end: start + 5 })], [seg("hlg", start, start + 10)]))[0]).toEqual([0, 1]);
    // Short: both moves share it.
    expect(keys(build([zoom({ end: 4 })]))).toEqual([[25, 1], [37, 1.3], [38, 1.3], [50, 1]]);
  });

  it("keeps to the piece: a zoom that runs past its end stays in, one from before it is there already", () => {
    expect(keys(build([zoom({ start: 2, end: 14, in: 10 })]))).toEqual([[0, 1], [250, 1.3]]);
    const t = build([zoom({ start: 11, end: 14.5 })]);
    expect(keys(t, 1)).toEqual([[0, 1.3], [12, 1.3], [37, 1]]);
    // The second piece of a jump cut is punched in, unless it has a zoom.
    expect(t.pieces[1]!.punchIn).toBeUndefined();
    expect(build([]).pieces[1]!.punchIn).toBe(true);
  });

  it("writes titles the editor draws, coloured words and sounds, as Apple's DTD has them", () => {
    const t = build([zoom({})]);
    t.captions = timelineCaptions(
      [
        { kind: "place", text: "Kuala Lumpur & 吉隆坡", file: "", start: 0.5, end: 4 },
        { kind: "reaction", text: "只要 59!", file: "", start: 3, end: 7, color: "pink" },
      ],
      [{ start: 10, end: 11.5, text: "馬來西亞的酒店更划算", highlight: ["馬來西亞"] }],
      { font: "Some Font", subtitles: true },
      t,
    );
    // One title at a time.
    expect(t.captions.map((c) => [c.kind, Number(c.at), Number(c.duration)])).toEqual([["title", 13, 62], ["title", 75, 100], ["subtitle", 250, 38]]);
    expect(t.captions[2]!.runs.map((r) => [r.text, r.scale])).toEqual([["馬來西亞", 1.3], ["的酒店更划算", 1]]);
    t.sounds = [{ at: 75n, duration: 4n, path: "/sounds/pop.wav", channels: 2, sampleRate: 48000, gainDb: -11 }];
    const xml = toFcpxml(t);
    expect(xml).toContain("Kuala Lumpur &amp; 吉隆坡</text-style>");
    expect(xml.match(/<title /g)).toHaveLength(3);
    expect(xml).toMatch(/lane="-2"[^>]*audioRole="effects"/);
    // The subtitle belongs to the second piece, in that piece's time (it starts at 13 s in the file).
    const [, host, offset] = /<asset-clip [^>]*start="(\S+)s" duration="2s"[\s\S]*<title [^>]*lane="3" offset="(\S+)s"/.exec(xml)!;
    expect(offset).toBe(host);
  });

  it("leaves subtitles off the timeline unless asked", () => {
    const t = build([]);
    expect(timelineCaptions([], [{ start: 1, end: 2, text: "hello" }], undefined, t)).toEqual([]);
  });
});

it("lowers a loud shot without speech and leaves a quiet one as recorded", async () => {
  const work = await mkdtemp(join(tmpdir(), "siftcut-loud-"));
  try {
    const clip = (name: string, volume: string) =>
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=25:d=4", "-f", "lavfi", "-i", `sine=f=300:d=4,volume=${volume}`, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", join(work, name)]);
    // ffmpeg's sine is at −18 dBFS: +17 dB is a boat engine at full scale.
    clip("boat.mp4", "17dB");
    clip("quiet.mp4", "-12dB");
    const { manifest, manifestPath } = await scanFolder(work, { workDir: join(work, "out") });
    const plan = {
      schema: "siftcut.cut_plan", version: 1, createdAt: "2026-12-17T00:00:00Z", briefPresetId: "vlog", targetDurationSec: null, totalDurationSec: 4,
      params: createEditBrief("explainer", { topic: "t", audience: "beginner", pacing: "standard" }, { createdAt: "2026-12-17T00:00:00Z" }).params,
      segments: manifest.clips.map((c) => ({ ...seg(c.id, 1, 3), sentenceIds: [] })), dropped: [], keepPauses: [], pauses: [],
    };
    await writeFile(join(work, "out", "cut_plan.json"), JSON.stringify(plan));
    const { timeline } = await exportCutPlan(manifestPath, { preview: false, formats: ["fcpxml"] });
    const gain = (id: string) => timeline.pieces.find((p) => p.media.clipId === id)!.media.gainDb;
    expect(gain("boat")).toBeLessThan(-3);
    expect(gain("quiet")).toBeUndefined();
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

it("has no golden files without a test", () => {
  expect(readdirSync(GOLDEN).sort()).toEqual([...COMBINATIONS, { name: "montage-29.97-9x16" }].flatMap((c) => [`${c.name}.fcpxml`, `${c.name}.otio`, `${c.name}.xml`]).sort());
});

// ---------------------------------------------------------------------------
// Golden files only show that nothing changed. These read the files back and check that they are right.
// ---------------------------------------------------------------------------

const time = (s: string): Rational => {
  expect(s).toMatch(/^\d+(\/\d+)?s$/);
  return parseRational(s.slice(0, -1))!;
};
const isWhole = (seconds: Rational, fps: Rational) => mul(seconds, fps).den === 1n;
const attributes = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));

describe.each(COMBINATIONS)("timeline is consistent: $name", (c) => {
  const t = timelineFor(c);
  const xml = toFcpxml(t);

  it("FCPXML: no gaps, whole frames, inside each file, same speed, markers inside their clip", () => {
    const formats = new Map([...xml.matchAll(/<format [^>]*>/g)].map((m) => attributes(m[0])).map((a) => [a.id!, div(rat(1), time(a.frameDuration!))]));
    const assets = new Map([...xml.matchAll(/<asset [^>]*>/g)].map((m) => attributes(m[0])).map((a) => [a.id!, a]));
    const clips = [...xml.matchAll(/<asset-clip [\s\S]*?(?:<\/asset-clip>|\/>(?=\s*<(?:asset-clip|\/spine)))/g)].map((m) => m[0]);
    expect(clips).toHaveLength(t.pieces.length);
    let next = rat(0);
    for (const body of clips) {
      const a = attributes(body.slice(0, body.indexOf(">")));
      const asset = assets.get(a.ref!)!;
      const [offset, start, duration] = [time(a.offset!), time(a.start!), time(a.duration!)];
      expect(cmp(offset, next)).toBe(0);
      expect(isWhole(offset, t.fps) && isWhole(duration, t.fps)).toBe(true);
      // On the file's frames; on the timeline's when something is connected to it: Final Cut Pro rounds the start there
      // but not what is connected, which then sat off the frames (a song 1/300 s late, the sequence as much too long).
      const connected = [...body.matchAll(/<asset-clip [^>]* lane="[^>]*>/g)].map((m) => attributes(m[0]));
      expect(isWhole(start, connected.length ? t.fps : formats.get(asset.format!)!)).toBe(true);
      for (const x of connected) expect(isWhole(time(x.offset!), t.fps)).toBe(true);
      const [assetStart, assetDuration] = [toNumber(time(asset.start!)), toNumber(time(asset.duration!))];
      expect(toNumber(start)).toBeGreaterThanOrEqual(assetStart);
      expect(toNumber(start) + toNumber(duration)).toBeLessThanOrEqual(assetStart + assetDuration + 1e-9);
      // A different frame rate must say that it is not a speed change.
      const own = body.indexOf("<asset-clip", 1) > 0 ? body.slice(0, body.indexOf("<asset-clip", 1)) : body;
      expect(own.includes('<conform-rate scaleEnabled="0"')).toBe(cmp(formats.get(asset.format!)!, t.fps) !== 0);
      for (const m of body.matchAll(/<marker [^>]*>/g)) {
        const at = toNumber(time(attributes(m[0]).start!)) - toNumber(start);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(at).toBeLessThan(toNumber(duration));
      }
      next = rat(offset.num * duration.den + duration.num * offset.den, offset.den * duration.den);
    }
    expect(cmp(next, time(attributes(/<sequence [^>]*>/.exec(xml)![0]).duration!))).toBe(0);
    expect(xml.match(/<marker /g)).toHaveLength(PROJECT().segments.length);
  });

  it("fades every end of every piece with sound, by 33–42 ms and at most half the piece", () => {
    for (const p of t.pieces) {
      const ms = toNumber(framesToSeconds(p.fade, t.fps)) * 1000;
      if (!p.media.audioChannels) expect(p.fade).toBe(0n);
      else if (p.duration >= 4n) expect(ms > 33 && ms < 42).toBe(true);
      expect(p.fade * 2n <= p.duration).toBe(true);
    }
    const withFade = t.pieces.filter((p) => p.fade > 0n).length;
    expect(xml.match(/<fadeIn /g)).toHaveLength(withFade);
    expect(xml.match(/<fadeOut /g)).toHaveLength(withFade);
  });

  it("OTIO: both tracks are as long as the timeline, and cross fades only use frames that exist", () => {
    type Item = { OTIO_SCHEMA: string; source_range: { start_time: { value: number; rate: number }; duration: { value: number; rate: number } }; in_offset: { value: number } };
    const otio = JSON.parse(toOtio(t)) as { tracks: { children: Array<{ name: string; kind: string; children: Item[] }> } };
    for (const track of otio.tracks.children.filter((x) => x.name === "V1" || x.name === "A1")) {
      const items = track.children.filter((x) => x.OTIO_SCHEMA !== "Transition.1");
      expect(items.map((x) => BigInt(x.source_range.duration.value))).toEqual(t.pieces.map((p) => p.duration));
      track.children.forEach((x, i) => {
        if (x.OTIO_SCHEMA !== "Transition.1") return;
        expect(track.kind).toBe("Audio");
        const piece = track.children.slice(0, i).filter((y) => y.OTIO_SCHEMA !== "Transition.1").length - 1;
        const [a, b] = [t.pieces[piece]!, t.pieces[piece + 1]!];
        const used = toNumber(framesToSeconds(a.sourceFrame, a.media.fps)) + toNumber(framesToSeconds(a.duration + b.fade, t.fps));
        expect(used).toBeLessThanOrEqual(toNumber(framesToSeconds(a.media.frames, a.media.fps)) + 1e-9);
        expect(toNumber(framesToSeconds(b.sourceFrame, b.media.fps))).toBeGreaterThanOrEqual(toNumber(framesToSeconds(a.fade, t.fps)) - 1e-9);
      });
    }
  });
});

describe.each(COMBINATIONS)("Premiere XML is consistent: $name", (c) => {
  const t = timelineFor(c);
  const xml = toXmeml(t);
  const value = (body: string, name: string) => Number(new RegExp(`<${name}>(-?\\d+)</${name}>`).exec(body)![1]);
  // Sequence > media > video|audio > track > clipitem, two spaces a level; <file> has <video> and <audio> too.
  const clipitems = (track: string) => [...track.matchAll(/^ {10}<clipitem id="([^"]+)">([\s\S]*?)^ {10}<\/clipitem>/gm)].map((m) => ({ id: m[1]!, body: m[2]! }));
  const tracks = (kind: string) => [...new RegExp(`^ {6}<${kind}>[\\s\\S]*?^ {6}</${kind}>`, "m").exec(xml)![0].matchAll(/^ {8}<track>[\s\S]*?^ {8}<\/track>/gm)].map((m) => m[0]);

  it("plays every piece in order, in sequence frames, inside its file, with the file's own rate only on <file>", () => {
    const [video] = tracks("video");
    const clips = clipitems(video!);
    expect(clips).toHaveLength(t.pieces.length);
    clips.forEach(({ body }, i) => {
      const p = t.pieces[i]!;
      const [start, end, sourceIn, out, length] = ["start", "end", "in", "out", "duration"].map((n) => value(body, n)) as [number, number, number, number, number];
      expect([start, end]).toEqual([Number(p.offset), Number(p.offset + p.duration)]);
      expect(out - sourceIn).toBe(end - start);
      expect(sourceIn).toBeGreaterThanOrEqual(0);
      expect(out).toBeLessThanOrEqual(length);
      // Where the piece starts in the file, to within a frame of the sequence.
      const seconds = toNumber(framesToSeconds(p.sourceFrame, p.media.fps));
      expect(Math.abs(sourceIn / toNumber(t.fps) - seconds)).toBeLessThanOrEqual(1 / toNumber(t.fps));
    });
    expect(value(xml, "duration")).toBe(Number(t.duration));
  });

  it("gives each channel (up to two) its own audio track, linked to the video", () => {
    const audio = tracks("audio");
    expect(audio).toHaveLength(2);
    const ids = new Set([...xml.matchAll(/<clipitem id="([^"]+)">/g)].map((m) => m[1]!));
    audio.forEach((track, k) => {
      const clips = clipitems(track);
      expect(clips).toHaveLength(t.pieces.filter((p) => p.media.audioChannels > k).length);
      for (const { body } of clips) expect(body).toMatch(new RegExp(`<sourcetrack>\\s*<mediatype>audio</mediatype>\\s*<trackindex>${k + 1}</trackindex>`));
    });
    for (const m of xml.matchAll(/<linkclipref>([^<]+)<\/linkclipref>/g)) expect(ids.has(m[1]!)).toBe(true);
  });

  it("writes each file once, then refers to it, and puts every marker on the sequence", () => {
    expect(xml.match(/<file id="[^"]+">/g)).toHaveLength(new Set([...t.pieces, ...(t.titles ?? [])].map((p) => p.media)).size);
    expect(xml.match(/<marker>/g)).toHaveLength(PROJECT().segments.length);
    expect(xml).toContain("<string>01:00:00;00</string>");
    expect(xml).toContain("file://localhost/footage/%E6%B3%95%E4%BC%9A%20&amp;%20%22day%201%22/clip%20%231%20100%25.mp4");
  });
});

// Final Cut Pro refuses files that break Apple's DTD. It is Apple's file, so it is not in the repo.
const DTD = process.env.SIFTCUT_FCPXML_DTD;
it.skipIf(!DTD)("golden FCPXML files match Apple's DTD (SIFTCUT_FCPXML_DTD)", () => {
  for (const c of [...COMBINATIONS, { name: "montage-29.97-9x16" }]) {
    const file = join(GOLDEN, `${c.name}.fcpxml`);
    const version = /<fcpxml version="1\.(\d+)"/.exec(readFileSync(file, "utf8"))![1];
    execFileSync("xmllint", ["--noout", "--nonet", "--dtdvalid", pathToFileURL(DTD!.replace(/v1_\d+/, `v1_${version}`)).href, file]);
  }
});

describe("timeline details", () => {
  const build = (segments: CutSegment[], fps?: string, aspect: CutPlan["params"]["aspect"] = "16:9") =>
    buildTimeline(planWith(aspect, segments), MEDIA, { name: "t", fps: fps ? parseFps(fps) : undefined });

  it("writes FCPXML 1.11 only with HDR clips: Final Cut converts their colour from that version on", () => {
    const version = (color: ExportMedia["color"]) => {
      const media = new Map([["phone", { ...MEDIA.get("phone")!, color }]]);
      return /<fcpxml version="([^"]+)"/.exec(toFcpxml(buildTimeline(planWith("16:9", [seg("phone", 1, 2)]), media, { name: "t" })))![1];
    };
    expect([version("rec709"), version("hlg"), version("pq")]).toEqual(["1.10", "1.11", "1.11"]);
  });

  it("joins touching segments into one piece, with each segment's marker where it starts", () => {
    const t = build([seg("phone", 1, 2), seg("phone", 2, 4), seg("phone", 5, 6), seg("phone", 3, 4)]);
    expect(t.pieces.map((p) => [p.sourceFrame, p.offset, p.duration, p.markers.map((m) => m.at)])).toEqual([
      [60n, 0n, 180n, [0n, 60n]],
      [300n, 180n, 60n, [0n]],
      [180n, 240n, 60n, [0n]],
    ]);
  });

  it("uses the frame rate of most of the cut unless told otherwise", () => {
    expect(toString(build([seg("phone", 0, 2), seg("film", 0, 5), seg("phone", 4, 6)]).fps)).toBe("24000/1001");
    expect(toString(build([seg("film", 0, 5)], "25").fps)).toBe("25");
  });

  it("takes the size from the footage as shown, and fills only landscape footage in vertical or square", () => {
    const size = (id: string, aspect: CutPlan["params"]["aspect"]) => ((t: Timeline) => [t.width, t.height, t.pieces[0]!.fill])(build([seg(id, 0, 1)], undefined, aspect));
    expect(size("phone", "16:9")).toEqual([1920, 1080, false]);
    expect(size("phone", "9:16")).toEqual([1080, 1920, true]);
    expect(size("phone", "1:1")).toEqual([1080, 1080, true]);
    expect(size("vertical", "16:9")).toEqual([1920, 1080, false]);
    expect(size("vertical", "9:16")).toEqual([1080, 1920, false]);
    expect(size("hlg", "16:9")).toEqual([3840, 2160, false]);
  });

  it("puts the reason, confidence, review state and other takes in the marker", () => {
    const m = build(PROJECT().segments).pieces[1]!.markers[1]!;
    expect(m.title).toMatch(/^REVIEW \(0\.40\): Best of 2/);
    expect(m.note).toBe("drop s2. Other takes: ndf s4 at 3.10–5.25s (score 0.87)");
    expect(build([seg("phone", 0, 1)]).pieces[0]!.markers[0]!.title).toBe("Keep (0.80): The only take of this line.");
  });

  it("never reaches past the end of the file, even for a sliver at its end", () => {
    for (const fps of ["23.976", "25", "29.97", "60"]) {
      const p = build([seg("phone", 19.99, 20)], fps).pieces[0]!;
      const end = toNumber(framesToSeconds(p.sourceFrame, p.media.fps)) + toNumber(framesToSeconds(p.duration, parseFps(fps)));
      expect(p.duration).toBe(1n);
      expect(end).toBeLessThanOrEqual(20 + 1e-9);
    }
  });

  it("pushes in every second piece of a run of jump cuts, except where B-roll covers the cut", () => {
    const run = [seg("phone", 1, 2), seg("phone", 3, 4), seg("phone", 5, 6), seg("phone", 7, 8), seg("film", 1, 2), seg("phone", 9, 10)];
    expect(build(run).pieces.map((p) => p.punchIn ?? false)).toEqual([false, true, false, true, false, false]);
    const covered = buildTimeline({ ...planWith("16:9", run), cutaways: [{ over: { clipId: "phone", sentenceId: "s1" }, clipId: "film", start: 0, end: 2.5, reason: "x" }] }, MEDIA, { name: "t" });
    expect(covered.pieces.map((p) => p.punchIn ?? false)).toEqual([false, false, false, true, false, false]); // 2.5 s of B-roll covers two cuts
    expect(toFcpxml(build(run))).toContain('<adjust-transform scale="1.12 1.12"/>');
    // A muted shot (picture only, even with words inside its range) is B-roll, not a jump cut.
    const quiet = [seg("phone", 1, 2), seg("phone", 3, 4, { muted: true }), seg("phone", 5, 6, { muted: true })];
    expect(build(quiet).pieces.map((p) => p.punchIn ?? false)).toEqual([false, false, false]);
  });

  it("lets no speaker flash up for a few frames beside B-roll", () => {
    const run = [seg("phone", 1, 5), seg("phone", 7, 11)];
    const lay = (shots: { lead: number; start: number; end: number; line?: number; clipId?: string }[]) => {
      const cutaways = shots.map((c) => ({ over: { clipId: "phone", sentenceId: "s1", at: run[c.line ?? 0]!.start + c.lead }, clipId: c.clipId ?? "film", start: c.start, end: c.end, reason: "x" }));
      const t = buildTimeline({ ...planWith("16:9", run), cutaways }, MEDIA, { name: "t", fps: parseFps("25"), cutawayLead: (c, line) => c.over.at! - line.start });
      return t.overlays!.map((v) => [v.offset, v.offset + v.duration].map((f) => toNumber(framesToSeconds(f, t.fps))));
    };
    // The breath before the first word, and the last frames before the next cut.
    expect(lay([{ lead: 0.12, start: 0, end: 2 }])).toEqual([[0, 2.12]]);
    expect(lay([{ lead: 0.12, start: 0, end: 3.6 }])).toEqual([[0, 4]]);
    // Between two shots of B-roll.
    expect(lay([{ lead: 0.6, start: 0, end: 1 }, { lead: 1.8, start: 4, end: 5 }])).toEqual([[0.6, 1.8], [1.8, 2.8]]);
    // Long enough to look at the speaker: as planned.
    expect(lay([{ lead: 0.6, start: 0, end: 2 }, { lead: 1, line: 1, start: 4, end: 6 }])).toEqual([[0.6, 2.6], [5, 7]]);
    // The file ends (10 s): it still begins on the cut.
    expect(lay([{ lead: 0.12, start: 8, end: 10, clipId: "pal" }])).toEqual([[0, 2]]);
  });

  it("explains an empty plan", () => expect(() => build([])).toThrow(/no segments/));

  it("turns subtitles into Traditional Chinese with Taiwan's words when asked", async () => {
    const tw = await taiwanese();
    expect(tw("这个视频的软件，坐出租车去大阪城，70元人民币")).toBe("這個影片的軟體，坐計程車去大阪城，70元人民幣");
    expect(tw("大家投的最多的还是它的性能，性能很强")).toBe("大家投的最多的還是它的性能，性能很強");
    expect(tw("这家是性价比最高的")).toBe("這家是性價比最高的");
    expect(subtitleLines(tw("我们在机场里party time一下再去买Lululemon"))).toEqual(["我們在機場裡party time", "一下再去買Lululemon"]);
  });

  it("breaks subtitles into short lines: at punctuation for Chinese, between words otherwise", () => {
    expect(subtitleLines("我们今天去大阪城，人特别多，然后吃了一家很好吃的寿司店。")).toEqual(["我们今天去大阪城，人特别多", "然后吃了一家很好吃的寿司店"]);
    expect(subtitleLines("这一家店真的是我这次来日本吃过的最好吃的一家")).toEqual(["这一家店真的是我这次来", "日本吃过的最好吃的一家"]);
    // Never inside a word, a name or a number (EP1 v3: "par / ty time", "Lululem / on", "70元人 / 民币").
    expect(subtitleLines("然后我们在机场里party time一下再去买Lululemon")).toEqual(["然后我们在机场里party", "time一下再去买Lululemon"]);
    // No line opens with a particle (EP2 had "看到|的", "全收集|嗎", "涼涼|啊").
    for (const line of ["这是我在展会上看到的最奇怪的一个镜头了", "你们觉得这些相机我是不是要全收集吗", "最近尼康在国内的情况有点凉凉啊大家说"])
      expect(subtitleLines(line).slice(1).every((l) => !/^[的吗啊]/.test(l))).toBe(true);
    const price = subtitleLines("这件外套打完折一共是七千日元差不多是370元人民币吧");
    expect(price.join("")).toBe("这件外套打完折一共是七千日元差不多是370元人民币吧");
    expect(price.some((l) => l.includes("370元人民币"))).toBe(true);
    expect(subtitleLines("First, mount the camera on the tripod and level it before you start recording.")).toEqual(["First, mount the camera on the tripod and", "level it before you start recording."]);
  });

  it("gives a cut in sound a longer fade, at most a quarter of its piece", () => {
    const t = build([seg("phone", 1, 2), seg("phone", 3, 3.2)]);
    const [a, b] = t.pieces;
    const at = (f: bigint) => toNumber(framesToSeconds(f, t.fps));
    const cuts: CutCheck[] = [
      { at: at(a!.offset + a!.duration), clipId: "phone", side: "out", marginSec: 0, fadeSec: 0, problem: "cuts_sound" },
      { at: at(b!.offset), clipId: "phone", side: "in", marginSec: 0, fadeSec: 0, problem: "cuts_sound" },
    ];
    const before = [a!.fade, b!.fade];
    softenCutsInSound(t, cuts);
    expect(at(a!.fade)).toBeCloseTo(SOFT_FADE_SEC, 1);
    expect(a!.fade).toBeGreaterThan(before[0]!);
    expect(b!.fade).toBe(b!.duration / 4n > before[1]! ? b!.duration / 4n : before[1]); // 0.2 s piece: a quarter
    expect(cuts[0]!.fadeSec).toBe(at(a!.fade));
  });
});

describe("frame rates, timecode and samples", () => {
  it("reads frame rates", () => {
    expect(["29.97", "23.976", "23.98", "59.94", "25", "30000/1001"].map((s) => toString(parseFps(s)))).toEqual(["30000/1001", "24000/1001", "24000/1001", "60000/1001", "25", "30000/1001"]);
    for (const bad of ["", "0", "-30", "27.5", "fast"]) expect(() => parseFps(bad), bad).toThrow(/frame rate/);
  });

  it("reads timecode, including drop-frame", () => {
    const [ntsc, ntsc60, p25] = [parseFps("29.97"), parseFps("59.94"), parseFps("25")];
    expect(parseTimecode("01:00:00;00", ntsc)).toEqual({ frame: 107892n, dropFrame: true });
    expect(parseTimecode("00:01:00;02", ntsc).frame).toBe(1800n); // numbers ;00 and ;01 are skipped
    expect(parseTimecode("00:10:00;00", ntsc).frame).toBe(17982n);
    expect(parseTimecode("01:00:00;00", ntsc60).frame).toBe(215784n);
    expect(parseTimecode("01:00:00:00", ntsc)).toEqual({ frame: 108000n, dropFrame: false });
    expect(parseTimecode("00:00:01:05", p25)).toEqual({ frame: 30n, dropFrame: false });
    expect(parseTimecode(null, p25)).toEqual({ frame: 0n, dropFrame: false });
  });

  it("writes timecode back, including drop-frame", () => {
    for (const [fps, tcs] of [
      ["29.97", ["00:00:00;00", "00:00:59;29", "00:01:00;02", "00:09:59;29", "00:10:00;00", "01:00:00;00", "23:59:59;29"]],
      ["59.94", ["00:01:00;04", "00:10:00;00", "10:00:00;00"]],
      ["25", ["00:00:01:05", "10:00:00:00"]],
      ["29.97", ["01:00:00:00"]],
    ] as const) {
      for (const tc of tcs) {
        const { frame, dropFrame } = parseTimecode(tc, parseFps(fps));
        expect(formatTimecode(frame, parseFps(fps), dropFrame), tc).toBe(tc);
      }
    }
  });

  it("does not drift between frames and audio samples", () => {
    const fps = parseFps("29.97");
    expect(samplesAt(30000n, fps, 48000)).toBe(48048000n);
    expect(samplesAt(1n, fps, 48000)).toBe(1602n);
  });
});

// ---------------------------------------------------------------------------
// The whole step, with ffmpeg, on generated footage.
// ---------------------------------------------------------------------------

describe("exportCutPlan on generated footage", () => {
  const voice = JSON.parse(readFileSync(join(VOICE_DIR, "talk_ng.json"), "utf8")) as VoiceScript;
  const expected = (JSON.parse(readFileSync(join(GENERATED_DIR, "expected.json"), "utf8")) as { clips: ExpectedClip[] }).clips;
  let workDir: string;
  let manifestPath: string;
  let manifest: Manifest;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "siftcut-export-"));
    ({ manifest, manifestPath } = await scanFolder(FOOTAGE_DIR, { workDir, fixVfr: true }));
    await mkdir(join(workDir, "transcripts"));
    const clip = manifest.clips.find((c) => c.relPath === "clip17_takes_best.mp4")!;
    const spoken = expected.find((e) => e.file === clip.relPath)!.lines!;
    const words = spoken.flatMap((l): Word[] => {
      const tokens = voice.lines.find((v) => v.id === l.id)!.text.split(" ");
      const step = (l.endSec - l.startSec) / tokens.length;
      return tokens.map((text, k) => ({ text, start: l.startSec + k * step, end: l.startSec + (k + 1) * step }));
    });
    clip.transcript = `transcripts/${clip.id}.json`;
    await writeFile(join(workDir, clip.transcript), JSON.stringify(buildTranscript(words, await readWavMono16(join(workDir, clip.audioWav!)), { clipId: clip.id, model: "truth", language: "en", sourceMtimeMs: clip.mtimeMs })));
    await writeFile(manifestPath, JSON.stringify(manifest));
    const brief = createEditBrief("selects", { purpose: "edit" });
    await writeEditBrief(manifestPath, { ...brief, params: { ...brief.params, pacing: "standard", ...PACING_TABLE.standard } });
    await createCutPlan(manifestPath);
  }, 120_000);
  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("checks missing and silent songs before writing a timeline", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const planPath = join(workDir, "offline.json");
    const file = join(workDir, "silent.mp4");
    await writeFile(planPath, JSON.stringify({ ...plan, music: [{ at: 0, file, durationSec: 1, start: 0, bpm: 120 }] }));
    const run = () => exportCutPlan(manifestPath, { planPath, preview: false });
    await expect.soft(run()).rejects.toThrow(/silent.mp4.*missing.*timeline.*restore/i);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=64x64:d=1", file]);
    await expect.soft(run()).rejects.toThrow(/silent.mp4.*audio track.*timeline.*choose/i);
    expect(existsSync(join(workDir, "export", "offline", "timeline.fcpxml"))).toBe(false);
  });

  it("refuses an empty music range instead of silently losing the song", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const file = join(workDir, "short.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", file]);
    const planPath = join(workDir, "bad-song.json");
    await writeFile(planPath, JSON.stringify({ ...plan, music: [{ at: 0, file, durationSec: 5, start: 2, bpm: 120 }] }));
    await expect(exportCutPlan(manifestPath, { planPath, preview: false })).rejects.toThrow(/short.wav.*start/i);
  });

  it("keeps adjacent music changes on one frame boundary in all timelines", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const file = join(workDir, "boundary.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=5", file]);
    const planPath = join(workDir, "boundary.json");
    const music = [0, 1.024, 2.048].map((at) => ({ at, file, durationSec: 5, start: 0, length: 1.024, bpm: 120 }));
    await writeFile(planPath, JSON.stringify({ ...plan, music }));
    const { timeline } = await exportCutPlan(manifestPath, { planPath, fps: "25", preview: false });
    const tracks = JSON.parse(toOtio(timeline)).tracks.children;
    const audio = tracks.find((t: { name: string }) => t.name === "A2");
    expect(audio.children.reduce((n: number, c: {source_range: {duration: { value: number }}}) => n + c.source_range.duration.value, 0)).toBe(Number(timeline.duration));
    expect(timeline.music![1]!.at + timeline.music![1]!.duration).toBe(timeline.music![2]!.at);
  });

  it("explains how to update a VFR cut after creating a proxy", async () => {
    const changed = structuredClone(manifest);
    changed.clips.find((c) => c.id === "clip4_vfr")!.proxy = null;
    await writeFile(manifestPath, JSON.stringify(changed));
    try {
      const { warnings } = await exportCutPlan(manifestPath, { preview: false });
      expect(warnings.find((w) => w.code === "vfr")?.message).toMatch(/transcribe.*plan/);
    } finally {
      await writeFile(manifestPath, JSON.stringify(manifest));
    }
  });

  /** "clipId sentenceId" of every take that lost, from takes.json. */
  const takeLosers = () => {
    const path = join(workDir, "takes.json");
    if (!existsSync(path)) return [];
    const t = JSON.parse(readFileSync(path, "utf8")) as { groups: Array<{ alternatives: Array<{ clipId: string; sentenceId: string }> }> };
    return t.groups.flatMap((g) => g.alternatives.map((a) => `${a.clipId} ${a.sentenceId}`));
  };
  const probe = (file: string, entries: string) => execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_entries", entries, "-of", "json", file]).toString();
  const sound = (file: string) => {
    const b = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 });
    return new Int16Array(b.buffer, b.byteOffset, b.length / 2);
  };

  it("lists tagged cutaways in decisions.md with their place in the cut", async () => {
    const clip = (await getClip(manifestPath, "clip15_scenes"));
    const shots = clip.scenes.map(({ scene }) => ({ scene, framing: scene ? ("close-up" as const) : ("long" as const), subject: `scene ${scene}`, action: "" }));
    expect((await saveClipSummary(manifestPath, { clipId: clip.id, summary: "Test patterns.", usable: [{ start: 0, end: clip.durationSec, score: 0.5, reason: "x" }], dropped: [], shots })).problems).toEqual([]);
    const { timeline } = await exportCutPlan(manifestPath, { formats: [], preview: false });
    const ledger = readFileSync(join(workDir, "export", "decisions.md"), "utf8");
    const piece = timeline.pieces.find((p) => p.media.clipId === "clip15_scenes")!;
    const at = toNumber(framesToSeconds(piece.offset, timeline.fps));
    const clock = `${Math.floor(at / 60)}:${(at % 60).toFixed(1).padStart(4, "0")}`;
    // The whole clip is in the cut: its first shot starts where the piece does. Wide shots come first.
    expect(ledger).toContain(`| long | clip15_scenes.mp4 | 0:00.0–`);
    expect(ledger).toMatch(new RegExp(`\\| long \\| clip15_scenes\\.mp4 \\| \\S+ \\| ${clock.replace(".", "\\.")} \\| scene 0 \\|`));
    expect(ledger.indexOf("| long |")).toBeLessThan(ledger.indexOf("| close-up |"));
  });

  it("organizes every clip into a Final Cut Pro event: keywords per scene, speech, ratings", async () => {
    const scenes = manifest.clips.find((c) => c.relPath === "clip15_scenes.mp4")!;
    const frame = (time: number, tag: string, framing: string, unusable = 0) => ({ time, file: "x.jpg", tags: [{ id: tag, score: 0.6 }], unusable, why: "blurry", framing: { id: framing, score: 0.8 }, embedding: "" });
    const frames = scenes.scenes.map((sc, i) => frame((sc.start + sc.end) / 2, i === 0 ? "food" : "street", "wide", i === 1 ? 0.7 : 0));
    // The last scene's two frames disagree on what it shows: no content keyword, only its shot size.
    const last = scenes.scenes.at(-1)!;
    frames.push(frame(last.start + 0.01, "dancing", "wide"));
    const unusable = [{ start: scenes.scenes[1]!.start, end: scenes.scenes[1]!.end, why: "blurry" }];
    await writeFile(join(workDir, "content.json"), JSON.stringify({ schema: "siftcut.content", version: 1, model: "stand-in", labels: [], clips: [{ clipId: scenes.id, frames, unusable }] }));
    const r = await organizeFootage(manifestPath, { lang: "zh" });
    await rm(join(workDir, "content.json"));
    const xml = readFileSync(r.file, "utf8");
    expect(r.clips + r.skipped.length).toBe(manifest.clips.length);
    expect(xml.match(/<asset-clip /g)).toHaveLength(r.clips);
    expect(xml).toContain(`<event name="${basename(manifest.footageDir)}">`);
    // What the scenes show and their shot size; the blurry scene is rejected, not tagged.
    expect(r.keywords["美食"]).toBeCloseTo(scenes.scenes[0]!.end - scenes.scenes[0]!.start, 1);
    expect(r.keywords["远景"]).toBeGreaterThan(0);
    expect(xml).toContain('value="reject" note="模糊失焦"');
    // Where someone speaks (the transcribed clip), and what the cut uses, as favourites.
    expect(r.keywords["对白"]).toBeGreaterThan(1);
    expect(r.favoriteSec).toBeGreaterThan(1);
    expect(xml).toContain('value="favorite" note="成片用到"');
    expect(r.keywords["跳舞"]).toBeUndefined();
    // Pieces of the cut that touch are one favourite range.
    const sec = (t: string) => (t.includes("/") ? Number(t.split("/")[0]) / Number(t.slice(0, -1).split("/")[1]) : Number(t.slice(0, -1)));
    for (const clipXml of xml.split("<asset-clip ").slice(1)) {
      const favs = [...clipXml.matchAll(/<rating start="([^"]+)" duration="([^"]+)" value="favorite"/g)].map((m) => [sec(m[1]!), sec(m[1]!) + sec(m[2]!)] as const);
      for (let i = 1; i < favs.length; i++) expect(favs[i]![0] - favs[i - 1]![1]).toBeGreaterThan(0.001);
    }
    // Clips scan rejected are kept, rejected whole.
    for (const c of manifest.clips.filter((c) => c.status === "rejected" && c.video)) expect(xml).toContain(`name="${basename(c.file, extname(c.file))}"`);
    expect(xml).not.toMatch(/扫描判为废片: [a-z]/);
  });

  it("dates a clip by its file name when it has one: creation_time is UTC", () => {
    const at = (value: string) => ({ value, valid: true, source: "creation_time" });
    expect(recordingDay({ file: "/x/DJI_20250228000102_0004_D.MP4", creationTime: at("2025-02-27T15:01:02.000Z") })).toBe("2025-02-28");
    expect(recordingDay({ file: "/x/PXL_20250301_120000.mp4", creationTime: at("2025-03-01T03:00:00.000Z") })).toBe("2025-03-01");
    expect(recordingDay({ file: "/x/clip1.mp4", creationTime: at("2025-03-01T23:00:00.000Z") })).toBe("2025-03-01");
    expect(recordingDay({ file: "/x/clip1.mp4", creationTime: { value: null, valid: false, source: null } })).toBeNull();
  });

  it("lays cutaways on a second video track, picture only, and plays a teaser's song under its muted shots", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const line = plan.segments.find((s) => s.sentenceIds.length)!;
    const broll = manifest.clips.find((c) => c.relPath === "clip15_scenes.mp4")!;
    const song = join(workDir, "teaser.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=0.5*sin(2*PI*440*t):s=48000:d=20", "-c:a", "aac", song]);
    // A teaser: one muted shot of the B-roll clip first, the song under it.
    const teaser: CutSegment = { clipId: broll.id, sentenceIds: [], start: 2, end: 4, reason: "Teaser.", confidence: 0.8, takeRank: null, alternatives: [], review: false, muted: true, motion: "in" };
    // A second one, pulling out, dissolving in.
    const teaser2: CutSegment = { ...teaser, start: 4.5, end: 5.8, motion: "out", transition: { type: "dissolve", sec: 0.4 } };
    const hand: CutPlan = {
      ...plan,
      segments: [teaser, teaser2, ...plan.segments],
      dropped: plan.dropped.filter((d) => d.clipId !== broll.id),
      music: [{ file: song, durationSec: 20, bpm: 120, start: 5, at: 0, length: 3.3 }],
      cutaways: [{ over: { clipId: line.clipId, sentenceId: line.sentenceIds[0]! }, clipId: broll.id, start: 0.5, end: 2, reason: "The product." }],
    };
    const planPath = join(workDir, "broll_plan.json");
    await writeFile(planPath, JSON.stringify(hand));
    const { timeline: t, files } = await exportCutPlan(manifestPath, { planPath });
    expect(t.pieces[0]!.media.audioChannels).toBe(0);
    expect(t.music).toHaveLength(1);
    // Mastered loud (about −9 LUFS): brought to MUSIC_LUFS (−17) under the teaser.
    expect(t.music![0]!.gainDb).toBeGreaterThan(-10);
    expect(t.music![0]!.gainDb).toBeLessThan(-6);
    const lineAt = t.pieces.find((p) => p.media.clipId === line.clipId)!.offset;
    expect(t.overlays).toHaveLength(1);
    expect(t.overlays![0]).toMatchObject({ media: { clipId: broll.id, audioChannels: 0 } });
    // From where the line itself begins: its segment starts the padding before it.
    const lead = toNumber(framesToSeconds(t.overlays![0]!.offset - lineAt, t.fps));
    expect(lead).toBeGreaterThanOrEqual(0);
    expect(lead).toBeLessThan(0.3);
    const read = (ext: string) => readFileSync(files.find((f) => f.endsWith(`timeline.${ext}`))!, "utf8");
    expect(read("fcpxml")).toMatch(/<asset-clip ref="r\d+" name="clip15_scenes" lane="1" offset="[^"]+"/);
    expect(t.pieces.slice(0, 2).map((p) => [p.motion, p.dissolveIn > 0n])).toEqual([["in", false], ["out", true]]);
    expect(read("fcpxml")).toMatch(/<adjust-transform scale="1.13 1.13">\s*<param name="scale" value="1.13 1.13">\s*<keyframeAnimation>/);
    expect(read("xml")).toContain('<clipitem id="clipitem-broll-1">');
    const otio = JSON.parse(read("otio")) as { tracks: { children: { name: string; kind: string }[] } };
    expect(otio.tracks.children.map((c) => c.name)).toEqual(["V1", "V2", "A1", "A2"]);
    // In the preview: the teaser plays the song (a 440 Hz tone, loud), the B-roll covers the line's picture.
    const preview = files.find((f) => f.endsWith("preview.mp4"))!;
    const fps = toNumber(t.fps);
    const vol = spawnSync("ffmpeg", ["-v", "info", "-ss", "0.3", "-t", "1.2", "-i", preview, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    expect(Number(/mean_volume: (-?[\d.]+) dB/.exec(vol)![1])).toBeGreaterThan(-30);
    const frame = (at: number) => execFileSync("ffmpeg", ["-v", "error", "-ss", at.toFixed(3), "-i", preview, "-frames:v", "1", "-vf", "scale=16:9,format=gray", "-f", "rawvideo", "-"]);
    const source = (file: string, at: number) => execFileSync("ffmpeg", ["-v", "error", "-ss", at.toFixed(3), "-i", file, "-frames:v", "1", "-vf", "scale=16:9,format=gray", "-f", "rawvideo", "-"]);
    const diff = (a: Buffer, b: Buffer) => a.reduce((s, x, i) => s + Math.abs(x - b[i]!), 0) / a.length;
    const mid = Number(lineAt) / fps + 0.6;
    const shown = frame(mid);
    expect(diff(shown, source(broll.file, 0.5 + 0.6))).toBeLessThan(diff(shown, source(manifest.clips.find((c) => c.id === line.clipId)!.file, line.start + 0.6)));
    // A dissolve with the clips' own sound: picture and sound still as long as the timeline.
    const length = (stream: string) => Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", stream, "-show_entries", "stream=duration", "-of", "csv=p=0", preview]).toString());
    expect(length("v:0")).toBeCloseTo(Number(t.duration) / fps, 1);
    expect(length("a:0")).toBeCloseTo(Number(t.duration) / fps, 1);
    // It ends on a fade to black.
    const last = frame(Number(t.duration) / fps - 0.05);
    expect(last.reduce((a, x) => a + x, 0) / last.length).toBeLessThan(30);
    // Every cut as rendered, one row each (get_seams); the two teaser shots of one clip are a jump cut.
    const seamDir = join(dirname(preview), SEAM_DIR);
    const seams = (await readSeams(seamDir))!;
    expect(seams.seams).toHaveLength(t.pieces.length - 1);
    // More than one select batch of frames (40), and every cut on a sheet.
    expect(seams.seams.length * 4).toBeGreaterThan(40);
    expect(seams.seams.every((x) => x.sheet)).toBe(true);
    expect(seams.seams[0]).toMatchObject({ n: 1, from: { clipId: broll.id }, to: { clipId: broll.id }, dissolve: true, flags: ["jump_cut"], sheet: "seams-1.jpg" });
    expect(seams.seams.slice(1).every((x) => !x.flags.includes("jump_cut") || x.from.clipId === x.to.clipId)).toBe(true);
    const sheet = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", join(seamDir, "seams-1.jpg")]).toString().trim().split(",").map(Number);
    const rows = Math.min(10, seams.seams.length);
    expect(sheet).toEqual([4 * 240 + 5 * 4, rows * 134 + (rows + 1) * 4]);
    const md = readFileSync(join(dirname(preview), "decisions.md"), "utf8");
    expect(md).toContain("## Seams");
    expect(md).toMatch(/\| 1 \| 0:0\d\.\d \| clip15_scenes\.mp4 → clip15_scenes\.mp4 0:04\.\d \| jump cut: the same clip on both sides \|/);
  }, 180_000);

  it("fades a talking cut's bed in and out at a change of song, even into a song from its top", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const song = join(workDir, "bed.m4a");
    const d = Math.ceil(plan.totalDurationSec) + 10;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=0.5*sin(2*PI*440*t):s=48000:d=${d}`, "-c:a", "aac", song]);
    const half = Math.round(plan.totalDurationSec / 2);
    const rest = plan.totalDurationSec - half;
    const bed = { durationSec: d, bpm: 120, gainDb: -15 };
    const hand: CutPlan = { ...plan, music: [{ ...bed, file: song, start: 0, at: 0, length: half }, { ...bed, file: song, start: 0, at: half, length: rest }] };
    const planPath = join(workDir, "bed_plan.json");
    await writeFile(planPath, JSON.stringify(hand));
    const { timeline: t, files } = await exportCutPlan(manifestPath, { planPath });
    const second = BigInt(Math.round(BED_FADE_SEC * toNumber(t.fps)));
    // The second one also fades with the cut's end, as the preview does.
    expect(t.music!.map((m) => [m.fadeIn ?? 0n, m.fadeOut ?? 0n])).toEqual([[0n, second], [second, second]]);
    const fcpxml = readFileSync(files.find((f) => f.endsWith(".fcpxml") && !f.includes("rejects"))!, "utf8");
    // Where the next piece carries on in the same song, the preview does not dip (EP2: 0.3 s down and up again).
    const on: CutPlan = { ...plan, music: [{ ...bed, gainDb: -3, file: song, start: 0, at: 0, length: half }, { ...bed, gainDb: -3, file: song, start: half, at: half, length: rest }] };
    await writeFile(planPath, JSON.stringify({ ...on, segments: on.segments.map((s) => ({ ...s, muted: true, start: s.start, end: s.end })) }));
    const carried = await exportCutPlan(manifestPath, { planPath });
    const level = (from: number) => Number(/mean_volume: (-?[\d.]+) dB/.exec(spawnSync("ffmpeg", ["-v", "info", "-ss", from.toFixed(3), "-t", "0.1", "-i", carried.files.find((f) => f.endsWith("preview.mp4"))!, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr)![1]);
    expect(Math.abs(level(half - 0.05) - level(half - 1))).toBeLessThan(2);
    // As volume keyframes in the songs' own time: up from silence at the second song's start, down at the first's end.
    expect(fcpxml.match(/<keyframe time="[^"]+" value="-96dB" curve="linear"\/>/g)).toHaveLength(3);
  }, 180_000);

  it("brings the bed up where nobody is heard for 20 s, and down again before the next line", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const song = join(workDir, "rise.m4a");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=0.5*sin(2*PI*440*t):s=48000:d=60", "-c:a", "aac", song]);
    const line = plan.segments.find((s) => s.sentenceIds.length)!;
    const shot = (relPath: string, end: number, more: Partial<CutSegment> = {}): CutSegment => ({ clipId: manifest.clips.find((c) => c.relPath === relPath)!.id, sentenceIds: [], start: 0, end, reason: "Shot.", confidence: 0.8, takeRank: null, alternatives: [], review: false, muted: true, ...more });
    const lineSec = line.end - line.start;
    // The second shot keeps its own sound, low under the music: that is not somebody to turn it down for.
    const segments = [line, shot("clip11_quiet_talk.mp4", 18), shot("clip20_restart.mp4", 10, { ambient: true }), line];
    const total = 2 * lineSec + 28;
    const bed = { file: song, durationSec: 60, bpm: 120, start: 0, at: 0, length: total, gainDb: -15 };
    const planPath = join(workDir, "rise_plan.json");
    const out = async (music: CutPlan["music"], preview = true) => {
      await writeFile(planPath, JSON.stringify({ ...plan, segments, dropped: [], totalDurationSec: total, music }));
      return exportCutPlan(manifestPath, { planPath, preview });
    };
    const { timeline: t, files } = await out([{ ...bed, rises: true }]);
    const m = t.music![0]!;
    const at = (sec: number) => Math.round(sec * toNumber(t.fps));
    const quiet = Number(t.pieces[1]!.offset);
    const back = Number(t.pieces[3]!.offset);
    const up = m.gainDb + 15;
    // The song starts and ends with the cut, low under both lines; 1.5 s up after the first, 1.5 s down before the second.
    expect(m.levels!.map((l) => [Number(l.at), l.db])).toEqual([[0, m.gainDb], [quiet, m.gainDb], [quiet + at(1.5), up], [back - at(1.5), up], [back, m.gainDb], [Number(m.duration), m.gainDb]]);
    const read = (end: string) => readFileSync(files.find((f) => f.endsWith(end) && !f.includes("rejects"))!, "utf8");
    const keys = [...read(".fcpxml").matchAll(/<keyframe time="[^"]+" value="(-?[\d.]+)dB" curve="linear"\/>/g)].map((k) => Number(k[1]));
    expect(keys.filter((v) => Math.abs(v - up) < 0.01)).toHaveLength(2);
    // Premiere's XML has no ramps here: one clip item per level (three, on each of the song's channels).
    const items = [...read(".xml").matchAll(/<clipitem id="clipitem-music-\d+-1">[\s\S]*?<start>(\d+)<\/start>\s*<end>(\d+)<\/end>/g)].map((k) => [Number(k[1]), Number(k[2])]);
    expect(items).toEqual([[0, quiet + Math.floor(at(1.5) / 2)], [quiet + Math.floor(at(1.5) / 2), back - at(1.5) + Math.floor(at(1.5) / 2)], [back - at(1.5) + Math.floor(at(1.5) / 2), Number(m.duration)]]);
    // That sound: 10 LU under the music, never raised; left out of OTIO, which has no volume.
    expect(t.pieces.map((p) => [p.media.audioChannels > 0, p.ambient ?? false])).toEqual([[true, false], [false, false], [true, true], [true, false]]);
    const recorded = await measureLoudness(t.pieces[2]!.media.path, resolveToolPaths(), 0, 10);
    expect(Math.abs(recorded.integrated + t.pieces[2]!.media.gainDb! - AMBIENT_LUFS)).toBeLessThanOrEqual(0.3);
    expect(read(".fcpxml")).toMatch(new RegExp(`audioRole="effects"[^>]*>\\s*<adjust-volume amount="${t.pieces[2]!.media.gainDb}dB"`));
    const tracks = (JSON.parse(read(".otio")) as { tracks: { children: { name: string; children: { OTIO_SCHEMA: string }[] }[] } }).tracks.children;
    expect(tracks.find((k) => k.name === "A1")!.children.filter((c) => c.OTIO_SCHEMA !== "Transition.1").map((c) => c.OTIO_SCHEMA)).toEqual(["Clip.2", "Gap.1", "Gap.1", "Clip.2"]);
    const preview = files.find((f) => f.endsWith("preview.mp4"))!;
    const level = (from: number) => Number(/mean_volume: (-?[\d.]+) dB/.exec(spawnSync("ffmpeg", ["-v", "info", "-ss", from.toFixed(3), "-t", "0.2", "-i", preview, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr)![1]);
    const start = quiet / toNumber(t.fps);
    expect(level(start + 10) - level(start + 0.05)).toBeGreaterThan(12);
    // The second shot's own sound under it hardly adds to the level.
    expect(Math.abs(level(back / toNumber(t.fps) - 3) - level(start + 10))).toBeLessThan(1);
    // A plan from before this stays on the low bed.
    expect((await out([bed], false)).timeline.music![0]!.levels).toBeUndefined();
  }, 180_000);

  it("writes subtitles and titles.json, and lays a rendered title on a third video track with its alpha", async () => {
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const [first, second] = plan.segments.filter((s) => s.sentenceIds.length && !s.muted);
    const sentenceOf = (s: CutSegment) => {
      const clip = manifest.clips.find((c) => c.id === s.clipId)!;
      return (JSON.parse(readFileSync(join(workDir, clip.transcript!), "utf8")) as Transcript).sentences.find((x) => x.id === s.sentenceIds[0])!;
    };
    const word = sentenceOf(second!).text.split(" ")[2]!;
    const hand: CutPlan = {
      ...plan,
      titles: [
        { kind: "place", text: "Osaka", over: { clipId: first!.clipId, sentenceId: first!.sentenceIds[0]! }, reason: "Arrival." },
        { kind: "emphasis", text: word, over: { clipId: second!.clipId, sentenceId: second!.sentenceIds[0]! }, reason: "The point." },
      ],
      subtitles: [{ clipId: first!.clipId, sentenceId: first!.sentenceIds[0]!, text: "Fixed subtitle text." }],
    };
    const sound = join(workDir, "caption.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=0.25", sound]);
    hand.titleSounds = { place: sound, gainDb: -14 };
    const planPath = join(workDir, "titles_plan.json");
    await writeFile(planPath, JSON.stringify(hand));
    // Only the place card is rendered: a red box in the middle of a transparent frame, ProRes 4444.
    await mkdir(join(workDir, "titles"), { recursive: true });
    const card = join(workDir, "titles", "place-Osaka.mov");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black@0:s=640x360:d=4:r=30,format=rgba,drawbox=x=240:y=135:w=160:h=90:color=red@1:t=fill:replace=1", "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", card]);
    const { timeline: t, files, warnings } = await exportCutPlan(manifestPath, { planPath });
    const out = (name: string) => readFileSync(files.find((f) => f.endsWith(name))!, "utf8");
    expect(t.sounds).toMatchObject([{ path: sound, gainDb: -14 }]);
    expect(out("timeline.fcpxml")).toMatch(/lane="-2"[^>]*audioRole="effects"/);
    const listed = JSON.parse(out("titles.json")) as { width: number; titles: { kind: string; text: string; file: string; start: number; durationSec: number }[] };
    expect(listed.width).toBe(t.width);
    expect(listed.titles.map((x) => [x.kind, x.file, x.durationSec])).toEqual([
      ["place", "titles/place-Osaka.mov", 3],
      ["emphasis", `titles/emphasis-${word}.mov`, 2],
    ]);
    expect(warnings.find((w) => w.code === "titles")?.message).toMatch(/^1 of 2 titles are in timeline.fcpxml as text your editor draws/);
    // The place card from where its line is heard; the word after the line begins.
    const firstAt = toNumber(framesToSeconds(t.pieces.find((p) => p.media.clipId === first!.clipId && p.speech)!.offset, t.fps));
    expect(listed.titles[0]!.start).toBeGreaterThanOrEqual(firstAt);
    const srt = out("subtitles.srt");
    expect(srt).toMatch(/^1\n\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}\nFixed subtitle text\.\n/);
    expect(srt).toContain(word);
    // The whole export, for English: every line whose text was not corrected reads, its subtitles put end to end,
    // as the transcript has it, spaces and all (SC-14).
    const shown = srt.trim().split(/\n\n+/).map((cue) => cue.split("\n").slice(2).join(" ")).join(" ").replace("Fixed subtitle text. ", "");
    const said = hand.segments.filter((x) => x.sentenceIds.length && !x.muted).flatMap((x) => x.sentenceIds.map((id) => ({ ...x, sentenceIds: [id] }))).filter((x) => x.sentenceIds[0] !== first!.sentenceIds[0] || x.clipId !== first!.clipId).map((x) => sentenceOf(x).text.trim());
    expect(shown).toBe(said.join(" "));
    expect(t.titles).toHaveLength(1);
    expect(t.titles![0]!.media).toMatchObject({ clipId: "titles/place-Osaka.mov", audioChannels: 0 });
    expect(out("timeline.fcpxml")).toMatch(/<asset-clip ref="r\d+" name="place-Osaka" lane="2" offset=/);
    expect(out("timeline.xml")).toContain('<clipitem id="clipitem-title-1">');
    const otio = JSON.parse(out("timeline.otio")) as { tracks: { children: { name: string }[] } };
    expect(otio.tracks.children.map((c) => c.name)).toEqual(["V1", "V3", "A1"]);
    // In the preview: red in the middle while the card is up, the footage around it.
    const preview = files.find((f) => f.endsWith("preview.mp4"))!;
    const at = toNumber(framesToSeconds(t.titles![0]!.offset, t.fps)) + 1;
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-ss", at.toFixed(3), "-i", preview, "-frames:v", "1", "-vf", "scale=16:9:flags=neighbor,format=rgb24", "-f", "rawvideo", "-"]);
    const px = (x: number, y: number) => [...rgb.subarray((y * 16 + x) * 3, (y * 16 + x) * 3 + 3)];
    const [r, g, b] = px(8, 4);
    expect(r).toBeGreaterThan(180);
    expect(Math.max(g!, b!)).toBeLessThan(80);
    expect(px(0, 0)).not.toEqual(px(8, 4));
  }, 180_000);

  it("writes both timelines and a preview with exactly the timeline's frames, sound in step", async () => {
    const { timeline: t, files, warnings } = await exportCutPlan(manifestPath);
    expect(files.map((f) => f.slice(workDir.length + 1))).toEqual([
      "export/preflight.json",
      "export/timeline.fcpxml",
      "export/timeline.otio",
      "export/timeline.xml",
      "export/timeline-markers.edl",
      "export/subtitles.srt",
      "export/rejects.fcpxml",
      "export/rejects.otio",
      "export/rejects.xml",
      "export/rejects-markers.edl",
      "export/decisions.md",
      "export/preview.mp4",
    ]);
    // One fixture is flat enough to look like log, and nothing says which. The preview's true peak depends on the
    // AAC encoder: ffmpeg 9.1 on a Mac put the test voice over -1 dBTP, 6.1 did not, so it is left out here.
    expect(warnings.map((w) => w.code).filter((c) => c !== "true_peak")).toEqual(["no_lut"]);
    expect(existsSync(join(workDir, "export", ".tmp"))).toBe(false);
    expect(files.slice(1, 3).map((f) => readFileSync(f, "utf8"))).toEqual([toFcpxml(t), toOtio(t)]);
    // The VFR clip is used through its constant-frame-rate proxy.
    expect(t.pieces.find((p) => p.media.clipId === "clip4_vfr")!.media.path).toBe(join(workDir, "proxies", "clip4_vfr_cfr.mp4"));

    const info = JSON.parse(probe(files.at(-1)!, "stream=codec_type,width,height,nb_read_frames,r_frame_rate:format=duration")) as {
      streams: Array<{ codec_type: string; width: number; height: number; nb_read_frames: string; r_frame_rate: string }>;
      format: { duration: string };
    };
    const video = info.streams.find((s) => s.codec_type === "video")!;
    expect(BigInt(video.nb_read_frames)).toBe(t.duration);
    expect(cmp(parseRational(video.r_frame_rate)!, t.fps)).toBe(0);
    expect(Math.max(video.width, video.height)).toBeLessThanOrEqual(1280);
    expect(Math.abs(Number(info.format.duration) - toNumber(framesToSeconds(t.duration, t.fps)))).toBeLessThan(0.05);
  }, 180_000);

  it("puts everything dropped on its own timeline, in shooting order, and nothing kept", async () => {
    const { rejects, timeline } = await exportCutPlan(manifestPath, { preview: false });
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    expect(rejects).not.toBeNull();
    const notes = rejects!.pieces.flatMap((p) => p.markers.map((m) => ({ clipId: p.media.clipId, title: m.title, note: m.note })));
    expect(notes.every((n) => /^DROP · (Retake|Filler|No speech|Bad footage|Editor's choice): /.test(n.title))).toBe(true);
    // Scan's misfire is bad footage; a take that lost is a retake.
    const colors = new Map(rejects!.pieces.flatMap((p) => p.markers.map((m) => [`${p.media.clipId} ${m.note}`, m.color])));
    expect([...colors.values()].every((c) => c !== undefined)).toBe(true);
    const misfire = manifest.clips.find((c) => c.flags.misfire && c.video);
    if (misfire) expect(rejects!.pieces.find((p) => p.media.clipId === misfire.id)!.markers[0]!.title).toMatch(/^DROP · Bad footage: /);
    const loser = takeLosers().find((id) => notes.some((n) => n.note === id));
    if (loser) expect(notes.find((n) => n.note === loser)!.title).toMatch(/^DROP · Retake: /);
    expect(readFileSync(join(workDir, "export", "rejects.otio"), "utf8")).toMatch(/"color": "(RED|PINK|YELLOW|PURPLE|BLUE)"/);
    const kept = new Set(plan.segments.flatMap((seg) => seg.sentenceIds.map((id) => `${seg.clipId} ${id}`)));
    const withVideo = new Set(manifest.clips.filter((c) => c.video).map((c) => c.id));
    for (const d of plan.dropped.filter((x) => withVideo.has(x.clipId))) {
      if (!d.sentenceIds.length) {
        if (!plan.segments.some((seg) => seg.clipId === d.clipId)) expect(notes.some((n) => n.clipId === d.clipId && n.note.endsWith("(whole clip)")), d.clipId).toBe(true);
        continue;
      }
      for (const id of d.sentenceIds) if (!kept.has(`${d.clipId} ${id}`)) expect(notes.some((n) => n.note === `${d.clipId} ${id}`), `${d.clipId} ${id}`).toBe(true);
    }
    for (const n of notes) expect(kept.has(n.note)).toBe(false);
    // Shooting order: manifest order of clips, then time.
    const order = manifest.clips.map((c) => c.id);
    const firstPieceOf = rejects!.pieces.map((p) => order.indexOf(p.media.clipId));
    expect([...firstPieceOf].sort((a, b) => a - b)).toEqual(firstPieceOf);
    expect(cmp(rejects!.fps, timeline.fps)).toBe(0);
    expect(readFileSync(join(workDir, "export", "rejects.fcpxml"), "utf8")).toContain('value="DROP · ');
  }, 180_000);

  it("writes decisions.md with every clip, every dropped reason and where kept lines land", async () => {
    const { timeline } = await exportCutPlan(manifestPath, { formats: [], preview: false });
    const plan = await readCutPlan(join(workDir, "cut_plan.json"));
    const md = readFileSync(join(workDir, "export", "decisions.md"), "utf8");
    expect(md).toContain(`# Decisions: ${timeline.name}`);
    // Without a timeline format there is no rejects file to point to, but the drops are still listed.
    expect(md).toContain("export a timeline format to also get it");
    for (const c of manifest.clips) expect(md).toContain(`## ${c.relPath}`);
    for (const d of plan.dropped) expect(md).toContain(d.reason.replace(/\s+/g, " ").slice(0, 40));
    const withSpeech = plan.segments.filter((seg) => seg.sentenceIds.length);
    expect(md.match(/\| (KEEP|REVIEW) \d\.\d\d \|/g)?.length ?? 0).toBeGreaterThanOrEqual(new Set(withSpeech.flatMap((seg) => seg.sentenceIds.map((id) => seg.clipId + id))).size);
    expect(md).not.toContain("| ? |");
    expect(md).toContain("## Dropped, by kind");
    // Every cut of the speech is measured against the audio.
    expect(md).toContain("## Cut check");
    expect(md).toMatch(/Every cut was measured against the clip's audio, after rounding to frames\. \d+ cuts; silence before speech: smallest \d+ ms, median \d+ ms\./);
    // Every drop is labelled with its kind, in a sentence row or on a whole clip.
    expect(md).toMatch(/(\| DROP · |Whole clip dropped \([^)]*\), )(Retake|Filler|No speech|Bad footage|Editor's choice)/);
    expect(md).not.toMatch(/\| DROP \|/);
    await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false });
    expect(readFileSync(join(workDir, "export", "decisions.md"), "utf8")).toContain("**Nothing was deleted.**");
  }, 180_000);

  it("does not judge cuts on clips whose background is too loud to tell speech from it, and says so", async () => {
    const speech = manifest.clips.find((c) => c.relPath === "clip17_takes_best.mp4")!;
    expect(speech.quality.audio).toBeGreaterThanOrEqual(NOISY_AUDIO_BELOW); // a clean recording is checked
    const noisy = { ...manifest, clips: manifest.clips.map((c) => (c === speech ? { ...c, quality: { ...c.quality, audio: 0.2 } } : c)) };
    try {
      await writeFile(manifestPath, JSON.stringify(noisy));
      const { timeline } = await exportCutPlan(manifestPath, { formats: [], preview: false });
      const cuts = await checkCuts(timeline, noisy, workDir);
      const own = cuts.filter((c) => c.clipId === speech.id);
      expect(own.length).toBeGreaterThan(0);
      expect(own.every((c) => c.unchecked && c.problem === null)).toBe(true);
      const md = readFileSync(join(workDir, "export", "decisions.md"), "utf8");
      expect(md).toContain(`${own.length} more cuts are not checked: the background in clip17_takes_best.mp4 (music, a crowd) is too loud to tell speech from it.`);
    } finally {
      await writeFile(manifestPath, JSON.stringify(manifest));
    }
  }, 180_000);

  it("fades the preview's sound at every cut, and plays each line where the timeline says", async () => {
    const { timeline: t, files } = await exportCutPlan(manifestPath, { formats: [] });
    const samples = sound(files.find((f) => f.endsWith("preview.mp4"))!);
    const loud = (from: number, to: number) => samples.slice(Math.max(0, Math.round(from)), Math.round(to)).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    for (const p of t.pieces) {
      const [start, end] = [Number(samplesAt(p.offset, t.fps, 48000)), Number(samplesAt(p.offset + p.duration, t.fps, 48000))];
      // AAC smears a little around the cut; a hard cut in these full-level tones would be near 2000.
      expect(loud(start, start + 24), `${p.media.clipId} starts at ${start}`).toBeLessThan(400);
      expect(loud(end - 24, end), `${p.media.clipId} ends at ${end}`).toBeLessThan(400);
    }
    const tone = t.pieces.find((p) => p.media.clipId === "clip1_2398")!;
    const middle = Number(samplesAt(tone.offset + tone.duration / 2n, t.fps, 48000));
    expect(loud(middle, middle + 480)).toBeGreaterThan(1500);

    // The first line of clip 17 starts 0.8 s into the clip: silence before it, speech after.
    const talk = t.pieces.find((p) => p.media.clipId === "clip17_takes_best")!;
    const at = Number(samplesAt(talk.offset, t.fps, 48000)) + (0.8 - toNumber(framesToSeconds(talk.sourceFrame, talk.media.fps))) * 48000;
    expect(loud(at - 0.06 * 48000, at - 0.03 * 48000)).toBeLessThan(150);
    expect(loud(at, at + 0.15 * 48000)).toBeGreaterThan(600);
  }, 180_000);

  it("converts HLG in the preview, and adds the look only when one is chosen", async () => {
    const hlg = expected.find((e) => e.hdr === "hlg")!;
    const { timeline: t, files } = await exportCutPlan(manifestPath, { formats: [] });
    const piece = t.pieces.find((p) => manifest.clips.find((c) => c.id === p.media.clipId)!.relPath === hlg.file)!;
    const middle = toNumber(framesToSeconds(piece.offset + piece.duration / 2n, t.fps));
    // Every export writes the same preview.mp4: measured before the next one.
    const measure = (fs: string[]) => {
      const file = fs.find((f) => f.endsWith("preview.mp4"))!;
      const log = execFileSync("sh", ["-c", 'ffmpeg -hide_banner -ss "$1" -i "$0" -frames:v 1 -vf signalstats,metadata=mode=print -f null - 2>&1', file, String(middle)]).toString();
      return { luma: Number(/YAVG=([\d.]+)/.exec(log)![1]), saturation: Number(/SATAVG=([\d.]+)/.exec(log)![1]) };
    };
    const plain = measure(files);
    expect(Math.abs(plain.luma - hlg.sdrLuma!)).toBeLessThan(6);
    const colorPath = join(workDir, "color.json");
    const color = readFileSync(colorPath, "utf8");
    await writeFile(colorPath, JSON.stringify({ ...JSON.parse(color), look: "bleach-bypass" }));
    try {
      // Bleach bypass takes colour out.
      expect(measure((await exportCutPlan(manifestPath, { formats: [] })).files).saturation).toBeLessThan(plain.saturation * 0.8);
    } finally {
      await writeFile(colorPath, color);
    }
  }, 180_000);

  it("writes DaVinci Resolve's LUTs and menu scripts only where told, and an unwritable folder does not cost the export", async () => {
    const dir = await mkdtemp(join(tmpdir(), "siftcut-resolve-"));
    const resolve = { scripts: join(dir, "Scripts"), luts: join(dir, "LUT") };
    await mkdir(resolve.scripts);
    const hlg = manifest.clips.find((c) => c.relPath === expected.find((e) => e.hdr === "hlg")!.file)!;
    const { files, resolveScripts, timeline: t } = await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false, resolve });
    const name = projectName(FOOTAGE_DIR);
    expect(resolveScripts).toMatchObject({ importMenu: `SiftCut import ${name}`, lutMenu: `SiftCut LUT ${name}`, lutClipIds: [hlg.id] });
    expect(files).toEqual(expect.arrayContaining(resolveScripts!.files));
    expect(readdirSync(resolve.scripts).sort()).toEqual([`SiftCut LUT ${name}.lua`, `SiftCut import ${name}.lua`]);
    expect(readdirSync(join(resolve.luts, "SiftCut", name))).toEqual(["hlg_legal.cube"]);
    const lua = readFileSync(join(resolve.scripts, `SiftCut import ${name}.lua`), "utf8");
    expect(lua).toContain(`local file = ${JSON.stringify(join(workDir, "export", "timeline.fcpxml"))}`);
    expect(lua.match(/^  \[.*$/gm)).toEqual([`  [${JSON.stringify(hlg.file)}] = "hlg_legal.cube",`, `  [${JSON.stringify(basename(hlg.file))}] = "hlg_legal.cube",`]);
    expect(lua.match(/^  \{ \d+, /gm)).toHaveLength(t.pieces.flatMap((p) => p.markers).length);
    const { warnings } = await exportCutPlan(manifestPath, { formats: [], preview: false, resolve: { ...resolve, scripts: join(dir, "gone") } });
    expect(warnings.map((w) => w.code)).toContain("resolve");
    // Nor does a clip the cut does not use whose file is gone, when the colours were never looked at.
    const saved = readFileSync(manifestPath, "utf8");
    const colorPath = join(workDir, "color.json");
    const color = existsSync(colorPath) ? readFileSync(colorPath, "utf8") : null;
    await rm(colorPath, { force: true });
    await writeFile(manifestPath, JSON.stringify({ ...manifest, clips: [...manifest.clips, { ...hlg, id: "moved_away", relPath: "gone.mp4", file: join(dir, "gone.mp4") }] }));
    try {
      const r = await exportCutPlan(manifestPath, { formats: ["fcpxml"], preview: false, resolve });
      expect(r.warnings.map((w) => w.code)).toContain("resolve");
    } finally {
      await writeFile(manifestPath, saved);
      if (color) await writeFile(colorPath, color);
    }
    await rm(dir, { recursive: true });
  });

  it("exports another plan to its own folder, after checking that plan", async () => {
    const main = readFileSync(join(workDir, "cut_plan.json"), "utf8");
    const plan = JSON.parse(main) as CutPlan;
    const [first, ...rest] = plan.segments;
    const planPath = join(workDir, "cut_plan.other.json");
    await writeFile(planPath, JSON.stringify({ ...plan, segments: rest, dropped: [...plan.dropped, { clipId: first!.clipId, sentenceIds: first!.sentenceIds, reason: "Not needed." }], totalDurationSec: plan.totalDurationSec - (first!.end - first!.start) }));
    expect((await checkCutPlan(manifestPath, planPath)).plan.segments).toHaveLength(rest.length);
    const { timeline: t, files } = await exportCutPlan(manifestPath, { planPath, preview: false });
    expect(files).toEqual(["preflight.json", "timeline.fcpxml", "timeline.otio", "timeline.xml", "timeline-markers.edl", "subtitles.srt", "rejects.fcpxml", "rejects.otio", "rejects.xml", "rejects-markers.edl", "decisions.md"].map((f) => join(workDir, "export", "cut_plan.other", f)));
    // The dropped first segment is on this plan's rejects timeline, with its reason.
    expect(readFileSync(join(workDir, "export", "cut_plan.other", "rejects.otio"), "utf8")).toMatch(/DROP · [^:]+: Not needed\./);
    expect(t.pieces.length).toBeLessThan((await exportCutPlan(manifestPath, { formats: [], preview: false })).timeline.pieces.length);
    await writeFile(planPath, JSON.stringify({ ...plan, segments: [{ ...first, clipId: "nope" }] }));
    await expect(exportCutPlan(manifestPath, { planPath, preview: false })).rejects.toThrow(/cut_plan\.other\.json cannot be exported/);
    expect(readFileSync(join(workDir, "cut_plan.json"), "utf8")).toBe(main);
  });

  it("takes a frame rate, one format and no preview", async () => {
    const r = await exportCutPlan(manifestPath, { fps: "25", formats: ["otio"], preview: false });
    expect(r.files.map((f) => f.slice(workDir.length + 1))).toEqual(["export/preflight.json", "export/timeline.otio", "export/subtitles.srt", "export/rejects.otio", "export/decisions.md"]);
    expect(toString(r.timeline.fps)).toBe("25");
    await expect(exportCutPlan(manifestPath, { fps: "27.5" })).rejects.toThrow(/frame rate/);
  });

  it("refuses plans that would cut wrong, but only warns about bookkeeping", async () => {
    const path = join(workDir, "cut_plan.json");
    const good = readFileSync(path, "utf8");
    const plan = await readCutPlan(path);
    plan.totalDurationSec += 1;
    await writeFile(path, JSON.stringify(plan));
    const draft = await exportCutPlan(manifestPath, { preview: false });
    expect(draft.warnings.map((w) => w.code)).toEqual(["wrong_total"]);
    // Bookkeeping left open: a draft (exit code 2), written all the same, with the gap in preflight.json and decisions.md.
    const report = () => JSON.parse(readFileSync(join(workDir, "export", "preflight.json"), "utf8")) as typeof draft.preflight;
    expect(draft.preflight).toMatchObject({ status: "draft", exitCode: 2, invalid: [], gaps: [{ code: "wrong_total", at: "totalDurationSec" }] });
    expect(report()).toEqual(draft.preflight);
    expect(readFileSync(join(workDir, "export", "decisions.md"), "utf8")).toContain("**Draft** (exit code 2): 1 gap is open.");
    const spoken = plan.segments.find((s) => s.sentenceIds.length)!;
    spoken.end -= 1;
    await writeFile(path, JSON.stringify(plan));
    await expect(exportCutPlan(manifestPath, { preview: false })).rejects.toThrow(/cuts into/);
    // Refused: the report says why, and is the only thing written.
    expect(report()).toMatchObject({ status: "invalid", exitCode: 1 });
    expect(report().invalid.map((p) => p.code)).toContain("cuts_sentence");
    await writeFile(path, "{ not a plan");
    await expect(exportCutPlan(manifestPath, { preview: false })).rejects.toThrow();
    expect(report()).toMatchObject({ status: "invalid", invalid: [{ code: "unreadable", at: "cut_plan.json" }] });
    await writeFile(path, good);
  });

  it("passes the preflight, and with verifyStills checks the preview and writes a sheet of its key frames", async () => {
    const scratch = [".tmp", ".verify"].map((name) => join(workDir, "export", name));
    for (const dir of scratch) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "notes"), "user notes");
    }
    const { timeline: t, files, preflight, verify, warnings } = await exportCutPlan(manifestPath, { formats: [], verifyStills: true });
    expect(preflight).toMatchObject({ status: "pass", exitCode: 0, gaps: [], checked: { segments: (await readCutPlan(join(workDir, "cut_plan.json"))).segments.length } });
    expect(files.at(-1)).toBe(join(workDir, "export", "verify-stills.jpg"));
    expect(verify).toMatchObject({ ok: true, file: files.at(-1), frames: Number(t.duration), expectedFrames: Number(t.duration), decodeErrors: [] });
    expect(warnings.map((w) => w.code)).not.toContain("verify");
    // First frame, both sides of up to four cuts, the longest piece, the end: one row of four tiles each.
    const cuts = Math.min(4, t.pieces.length - 1);
    expect(verify!.tiles).toHaveLength(3 + 2 * cuts);
    const sheet = JSON.parse(probe(verify!.file!, "stream=width,height")) as { streams: { width: number; height: number }[] };
    expect(sheet.streams[0]).toEqual({ width: 4 * 480 + 5 * 4, height: Math.ceil((3 + 2 * cuts) / 4) * (270 + 4) + 4 });
    for (const dir of scratch) expect(readFileSync(join(dir, "notes"), "utf8")).toBe("user notes");
    expect(readdirSync(join(workDir, "export")).filter((name) => /^\.(tmp|verify)-/.test(name))).toEqual([]);
    const ledger = readFileSync(join(workDir, "export", "decisions.md"), "utf8");
    for (const heading of ["## Delivery check", "## Self-check", "## Preflight", "## Verify stills"]) expect(ledger).toContain(heading);
    expect(ledger.indexOf("## Self-check")).toBeGreaterThan(ledger.indexOf("## Delivery check"));
    expect(ledger).toContain("**Pass** (exit code 0)");
    expect(ledger).toContain("Stills picked by a machine do not replace watching and listening to the whole cut.");
    expect(ledger).toMatch(/1\. 0:00\.0 — first frame/);
    // Without a preview there is nothing to look at: no sheet, and no claim of one.
    expect((await exportCutPlan(manifestPath, { formats: [], preview: false, verifyStills: true })).verify).toBeUndefined();
  }, 180_000);
});

describe("dropClassifier", () => {
  const clip = (over: Partial<Manifest["clips"][number]["flags"]> = {}, status: "candidate" | "rejected" = "candidate") =>
    ({
      id: "c",
      status,
      flags: { misfire: false, black: false, longSilence: false, mostlySilent: false, noAudio: false, vfr: false, blurry: false, overexposed: false, underexposed: false, ...over },
    }) as unknown as Manifest["clips"][number];
  const sentence = (id: string, text: string, ng = false) => ({ id, text, ng }) as unknown as Sentence;
  const ctx = (sentences: Sentence[], losers: string[] = []) => ({
    manifest: { clips: [] } as unknown as Manifest,
    transcripts: new Map([["c", { sentences } as unknown as Transcript]]),
    takes: losers.length ? [{ alternatives: losers.map((id) => ({ clipId: "c", sentenceId: id })) }] as unknown as TakeGroup[] : [],
  });

  it("calls lost takes, NG and restarts retakes, filler-only lines filler, the rest the editor's choice", () => {
    const ss = [sentence("s1", "Today I want to show you", false), sentence("s2", "Sorry, let me start again."), sentence("s3", "Um, uh."), sentence("s4", "This part is off topic."), sentence("s5", "A take that lost."), sentence("s6", "Flagged NG.", true)];
    const kind = dropClassifier(ctx(ss, ["s5"]));
    expect(ss.map((s) => kind(clip(), s))).toEqual(["retake", "retake", "filler", "editorial", "retake", "retake"]);
  });

  it("judges whole clips by scan's verdicts", () => {
    const kind = dropClassifier(ctx([sentence("s1", "Hello there.")]));
    expect(kind(clip({ misfire: true }, "rejected"), null)).toBe("bad_footage");
    expect(kind(clip({ blurry: true }), null)).toBe("bad_footage");
    expect(kind(clip({ mostlySilent: true }), null)).toBe("silent");
    expect(kind(clip(), null)).toBe("editorial");
    expect(dropClassifier(ctx([]))(clip(), null)).toBe("silent");
  });

  it("colours every kind with a colour OTIO and Resolve share", () => {
    expect(new Set(Object.values(DROP_KINDS).map((k) => k.color)).size).toBe(Object.keys(DROP_KINDS).length);
  });
});

describe("cutMargin", () => {
  // Speech from 0.50 s to 1.00 s (frames 50–99 of 10 ms).
  const voiced = new Uint8Array(200);
  voiced.fill(1, 50, 100);
  const env = { frameSec: 0.01, db: new Float32Array(200), voiced, thresholdDb: -40 };

  it("measures the silence on the kept side of a cut", () => {
    expect(cutMargin(env, 0.4, "in")).toBeCloseTo(0.1, 6);
    expect(cutMargin(env, 1.12, "out")).toBeCloseTo(0.12, 6);
  });
  it("is 0 when the cut is in speech", () => {
    expect(cutMargin(env, 0.55, "in")).toBe(0);
    expect(cutMargin(env, 0.995, "out")).toBe(0);
  });
  it("is unbounded when there is no speech on the kept side", () => {
    expect(cutMargin(env, 1.5, "in")).toBe(Infinity);
    expect(cutMargin({ ...env, voiced: new Uint8Array(0) }, 0.2, "out")).toBe(Infinity);
  });
});
