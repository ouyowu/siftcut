import type { DownloadEvent, ProgressEvent } from "@siftcut/core";

/** Where progress goes: stderr, or a stand-in in tests. */
export interface Out {
  isTTY?: boolean;
  write(s: string): unknown;
}
type Lang = "en" | "zh";

const WIDTH = 78;
const MODELS_ZH: Record<string, string> = { clip: "画面识别模型", upright: "画面方向模型", beat: "节拍模型", detector: "主体识别模型", voice: "人声检测模型" };
/** A model's name in Chinese; a speech model keeps its own name after it ("speech model base.en"). */
const nameZh = (e: DownloadEvent) => MODELS_ZH[e.id] ?? (e.id === "whisper" ? `语音转写模型 ${e.name.replace(/^speech model /, "")}` : e.name);
const mb = (bytes: number) => Math.round(bytes / 1e6);

/**
 * One wording for every model downloaded on first use. At the start: what, how big, that it happens once, and where.
 * While it runs: how far, on one line that is written over in a terminal, and as a line every ten seconds elsewhere
 * (a log file, an AI client). At the end: that it is there.
 */
export function downloadPrinter(lang: Lang, out: Out = process.stderr, now: () => number = Date.now): (e: DownloadEvent) => void {
  const zh = lang === "zh";
  let last = 0;
  return (e) => {
    const size = e.totalBytes ? `${mb(e.totalBytes)} MB` : "";
    if (e.state === "start") {
      last = now();
      out.write(zh ? `正在下载${nameZh(e)}（${size ? `${size}，` : ""}只下载这一次），保存到 ${e.dir}\n` : `Downloading the ${e.name} (${size ? `${size}, ` : ""}only this once) to ${e.dir}\n`);
    } else if (e.state === "progress") {
      if (mb(e.doneBytes) < 1 || (!out.isTTY && now() - last < 10_000)) return; // "0 of 10 MB" says nothing
      last = now();
      const pct = e.totalBytes ? Math.min(100, Math.round((e.doneBytes / e.totalBytes) * 100)) : null;
      const far = zh
        ? pct === null ? `已下载 ${mb(e.doneBytes)} MB` : `已下载 ${mb(e.doneBytes)} / ${mb(e.totalBytes!)} MB（${pct}%）`
        : pct === null ? `${mb(e.doneBytes)} MB so far` : `${mb(e.doneBytes)} of ${mb(e.totalBytes!)} MB (${pct}%)`;
      out.write(out.isTTY ? `\r  ${far}`.padEnd(WIDTH) : `  ${far}\n`);
    } else {
      const got = mb(e.totalBytes ?? e.doneBytes);
      out.write(`${out.isTTY ? `\r${" ".repeat(WIDTH)}\r` : ""}${zh ? `${nameZh(e)}已下载（${got} MB）。` : `Downloaded the ${e.name} (${got} MB).`}\n`);
    }
  };
}

/**
 * What a command writes while it works through its clips: a verb, how many of how many, and which one, so a line is
 * not a bare "3/50". In a terminal the line is written over; elsewhere every tenth and the last are written.
 * Downloads and the core's own lines go through it too, each on a line of its own.
 */
export function progressPrinter(what: { en: string; zh: string }, lang: Lang, out: Out = process.stderr): (e: ProgressEvent) => void {
  const zh = lang === "zh";
  const download = downloadPrinter(lang, out);
  let open = false; // a line written over is on the screen, not ended
  const end = () => {
    if (open) out.write("\n");
    open = false;
  };
  return (e) => {
    if (e.type === "progress") {
      const line = zh ? `  ${what.zh} ${e.done}/${e.total}${e.item ? `：${e.item}` : ""}` : `  ${what.en} ${e.done} of ${e.total}${e.item ? `: ${e.item}` : ""}`;
      if (out.isTTY) {
        out.write(`\r${line}`.slice(0, WIDTH + 1).padEnd(WIDTH + 1));
        open = true;
      } else if (e.done % 10 === 0 || e.done === e.total) out.write(`${line}\n`);
    } else if (e.type === "download") {
      if (e.state === "start") end();
      download(e);
    } else if (e.type === "log") {
      end();
      out.write(`  ${e.message}\n`);
    } else if (e.type === "stage" && e.stage === "done") end();
  };
}
