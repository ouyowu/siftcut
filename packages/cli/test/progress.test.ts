import { expect, it } from "vitest";
import type { DownloadEvent } from "@siftcut/core";
import { downloadPrinter, progressPrinter } from "../src/progress.ts";

const MB = 1_000_000;
const stream = (isTTY: boolean) => {
  const written: string[] = [];
  return { isTTY, written, write: (s: string) => void written.push(s) };
};
const event = (state: DownloadEvent["state"], doneBytes: number, totalBytes: number | null = 156 * MB): DownloadEvent => ({ id: "clip", name: "image model", state, doneBytes, totalBytes, dir: "/models" });

it("says what is downloaded, how big, that it is once, and where; then how far; then that it is there", () => {
  const out = stream(true);
  const print = downloadPrinter("en", out);
  print(event("start", 0));
  print(event("progress", 47 * MB));
  print(event("progress", 120 * MB));
  print(event("done", 156 * MB));
  expect(out.written[0]).toBe("Downloading the image model (156 MB, only this once) to /models\n");
  // In a terminal the same line is written over.
  expect(out.written[1]).toMatch(/^\r  47 of 156 MB \(30%\) *$/);
  expect(out.written[2]).toMatch(/^\r  120 of 156 MB \(77%\) *$/);
  expect(out.written.at(-1)).toMatch(/^\r *\rDownloaded the image model \(156 MB\)\.\n$/);
});

it("writes a line now and then where the output is not a terminal, not one for every step", () => {
  const out = stream(false);
  let now = 0;
  const print = downloadPrinter("en", out, () => now);
  print(event("start", 0));
  for (let mb = 1; mb <= 156; mb++) {
    now += 500; // 78 seconds in all
    print(event("progress", mb * MB));
  }
  print(event("done", 156 * MB));
  const lines = out.written.join("").split("\n").filter(Boolean);
  expect(lines[0]).toBe("Downloading the image model (156 MB, only this once) to /models");
  expect(lines.at(-1)).toBe("Downloaded the image model (156 MB).");
  const between = lines.slice(1, -1);
  expect(between.length).toBeGreaterThanOrEqual(4);
  expect(between.length).toBeLessThanOrEqual(10);
  expect(between.every((l) => /^  \d+ of 156 MB \(\d+%\)$/.test(l))).toBe(true);
  expect(out.written.join("")).not.toContain("\r");
});

it("says it in Chinese, every model by its Chinese name", () => {
  const names: Record<string, string> = { clip: "画面识别模型", upright: "画面方向模型", beat: "节拍模型", detector: "主体识别模型", voice: "人声检测模型" };
  for (const [id, name] of Object.entries(names)) {
    const out = stream(false);
    const print = downloadPrinter("zh", out, () => 0);
    print({ ...event("start", 0), id });
    print({ ...event("done", 156 * MB), id });
    expect(out.written.join("")).toBe(`正在下载${name}（156 MB，只下载这一次），保存到 /models\n${name}已下载（156 MB）。\n`);
  }
  const out = stream(true);
  const print = downloadPrinter("zh", out);
  print({ ...event("start", 0, 574 * MB), id: "whisper", name: "speech model large-v3-turbo-q5_0" });
  print({ ...event("progress", 287 * MB, 574 * MB), id: "whisper", name: "speech model large-v3-turbo-q5_0" });
  expect(out.written[0]).toBe("正在下载语音转写模型 large-v3-turbo-q5_0（574 MB，只下载这一次），保存到 /models\n");
  expect(out.written[1]).toMatch(/^\r  已下载 287 \/ 574 MB（50%） *$/);
});

it("does not say 0 of 10 MB: nothing is written before the first megabyte is there", () => {
  const out = stream(true);
  const print = downloadPrinter("en", out);
  print(event("start", 0, 10 * MB));
  print(event("progress", 16_384, 10 * MB));
  expect(out.written).toHaveLength(1);
  print(event("progress", 4 * MB, 10 * MB));
  expect(out.written[1]).toMatch(/^\r  4 of 10 MB \(40%\) *$/);
});

it("says how much so far when the size is not known", () => {
  const out = stream(true);
  const print = downloadPrinter("en", out);
  print(event("start", 0, null));
  print(event("progress", 12 * MB, null));
  expect(out.written[0]).toBe("Downloading the image model (only this once) to /models\n");
  expect(out.written[1]).toMatch(/^\r  12 MB so far *$/);
});

it("writes a progress line with a verb and what is counted, not a bare 1/N", () => {
  const out = stream(true);
  const print = progressPrinter({ en: "tagging clip", zh: "识别素材" }, "en", out);
  print({ type: "progress", stage: "tag", done: 3, total: 50, item: "DJI_0003.MP4" });
  expect(out.written[0]).toMatch(/^\r  tagging clip 3 of 50: DJI_0003\.MP4 *$/);
  const zh = stream(true);
  progressPrinter({ en: "tagging clip", zh: "识别素材" }, "zh", zh)({ type: "progress", stage: "tag", done: 3, total: 50, item: "DJI_0003.MP4" });
  expect(zh.written[0]).toMatch(/^\r  识别素材 3\/50：DJI_0003\.MP4 *$/);
  // A download in the middle is said by the same printer; the progress line it interrupts is ended first.
  print({ type: "download", ...event("start", 0) });
  expect(out.written.slice(1).join("")).toBe("\nDownloading the image model (156 MB, only this once) to /models\n");
  // Not a terminal: one line per item would flood a log file; every tenth and the last are written.
  const log = stream(false);
  const quiet = progressPrinter({ en: "tagging clip", zh: "识别素材" }, "en", log);
  for (let n = 1; n <= 50; n++) quiet({ type: "progress", stage: "tag", done: n, total: 50, item: `c${n}` });
  expect(log.written.join("").split("\n").filter(Boolean)).toEqual(["  tagging clip 10 of 50: c10", "  tagging clip 20 of 50: c20", "  tagging clip 30 of 50: c30", "  tagging clip 40 of 50: c40", "  tagging clip 50 of 50: c50"]);
});
