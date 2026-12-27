import { expect, it } from "vitest";
import { balanceLines, detectLines } from "../src/color-cmd.ts";
import { writtenLines } from "../src/export-cmd.ts";

const clip = (relPath: string, profile: string | null, source: string, camera: string | null = "DJI OsmoPocket3") => ({ relPath, profile, source, camera });

it("says once what fifty clips have in common, and names the ones that differ", () => {
  const clips = [...Array.from({ length: 50 }, (_, i) => clip(`DJI_${i}.MP4`, "rec709", "default")), clip("phone.mov", "hlg", "metadata", null), clip("odd.mp4", null, "unknown", null)];
  const en = detectLines(clips, "en");
  expect(en).toHaveLength(3);
  expect(en[0]).toMatch(/^  50 clips +DJI OsmoPocket3 +Standard \(Rec\.709, not log\) +\(looks standard\): DJI_0\.MP4, DJI_1\.MP4, DJI_2\.MP4 and 47 more$/);
  expect(en[1]).toMatch(/^  phone\.mov +- +HLG.*\(file metadata\)$/);
  expect(en[2]).toMatch(/^  odd\.mp4 +- +\? needs your choice +\(unknown\)$/);
  const zh = detectLines(clips, "zh");
  expect(zh[0]).toMatch(/^  50 条素材 +DJI OsmoPocket3 +普通画面（Rec\.709，非 Log）（按画面推断）：DJI_0\.MP4、DJI_1\.MP4、DJI_2\.MP4 等 50 条$/);
  // Two or three alike are still named one by one: there is nothing to fold.
  expect(detectLines([clip("a.mp4", "rec709", "default"), clip("b.mp4", "rec709", "default")], "en")).toHaveLength(2);
});

const balance = (clips: { clipId: string; gains: [number, number, number]; why: string }[]) => ({ target: { luminance: 0.209, red: 2.036, blue: 1.956 }, clips });
const names = new Map([["a", "a.mp4"], ["b", "b.mp4"], ["c", "c.mp4"], ["d", "d.mp4"]]);

it("says what the balance did in words: how many shots, which way, and what the numbers are", () => {
  const b = balance([
    { clipId: "a", gains: [1.27, 0.97, 1.27], why: "cooler" },
    { clipId: "b", gains: [0.85, 0.85, 0.85], why: "-0.23 stop" },
    { clipId: "c", gains: [1, 1, 1], why: "already close" },
    { clipId: "d", gains: [1, 1, 1], why: "colour not judged: too little near grey" },
  ]);
  const en = balanceLines(b, names, "en");
  expect(en[0]).toBe("Exposure and colour evened out: 2 of 4 shots adjusted, 2 left as they are (1 already close, 1 with too little grey to judge its colour).");
  // The shots that changed, by the name of their file, with what was done; the gains are named as what they are.
  expect(en[1]).toMatch(/^  a\.mp4 +cooler +\(red ×1\.27, green ×0\.97, blue ×1\.27\)$/);
  expect(en[2]).toMatch(/^  b\.mp4 +-0\.23 stop +\(red ×0\.85, green ×0\.85, blue ×0\.85\)$/);
  expect(en).toHaveLength(3);
  expect(en.join("\n")).not.toMatch(/luminance 0\.209|red\/green/);
  const zh = balanceLines(b, names, "zh");
  expect(zh[0]).toBe("统一曝光和颜色：4 个镜头里调整了 2 个，2 个保持原样（1 个已经接近，1 个画面里灰色太少、没有判断颜色）。");
  expect(zh[1]).toMatch(/^  a\.mp4 +调冷（红 ×1\.27，绿 ×0\.97，蓝 ×1\.27）$/);
  // Nothing to adjust: one line.
  expect(balanceLines(balance([{ clipId: "c", gains: [1, 1, 1], why: "already close" }]), names, "en")).toEqual(["Exposure and colour evened out: 0 of 1 shot adjusted, 1 left as it is (1 already close)."]);
});

it("says first which folder everything is in, then the files by name", () => {
  const files = ["preflight.json", "timeline.fcpxml", "timeline.otio", "decisions.md", "preview.mp4"].map((f) => `/w/export/${f}`);
  expect(writtenLines(files, false)).toEqual(["Everything is in /w/export", "  preflight.json, timeline.fcpxml, timeline.otio, decisions.md, preview.mp4"]);
  expect(writtenLines(files, true)).toEqual(["所有文件都在 /w/export", "  preflight.json、timeline.fcpxml、timeline.otio、decisions.md、preview.mp4"]);
  // A file somewhere else (a LUT folder) is given whole.
  expect(writtenLines([...files, "/w/color/luts/a.cube"], false).at(-1)).toBe("  /w/color/luts/a.cube");
});
