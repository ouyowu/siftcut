import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SeriesInputSchema, makeCatalog, saveSeries, seriesDir, type ProgressEvent } from "@siftcut/core";

const STAGES_ZH: Record<string, string> = { pictures: "读取画面", listening: "听开头的话" };

export async function catalogCommand(dir: string, opts: { language?: string; lang?: string }) {
  const zh = opts.lang === "zh";
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  ${zh ? STAGES_ZH[e.stage] ?? e.stage : e.stage} ${e.done}/${e.total} ${e.item ?? ""}`.slice(0, 78).padEnd(78));
    if (e.type === "log") console.error(e.message);
  };
  const { catalog, path } = await makeCatalog(dir, { language: opts.language, onProgress });
  process.stderr.write("\n");
  for (const c of catalog.clips) console.log(`${c.recordedAt ?? (zh ? "无拍摄时间      " : "no time         ")}  ${`${c.sheet}/${c.tile}`.padStart(5)}  ${`${Math.round(c.durationSec)}s`.padStart(5)}  ${c.id}${c.copyOf ? zh ? `  （${c.copyOf} 的副本）` : `  (copy of ${c.copyOf})` : ""}${c.opening ? `  “${c.opening.slice(0, 60)}”` : ""}`);
  const minutes = catalog.clips.reduce((s, c) => s + c.durationSec, 0) / 60;
  const sheets = join(seriesDir(dir), "sheets");
  console.log(zh ? `\n${catalog.clips.length} 条素材，共 ${minutes.toFixed(0)} 分钟，${catalog.sheets.length} 张缩略图总览在 ${sheets}。${path}` : `\n${catalog.clips.length} clips, ${minutes.toFixed(0)} minutes, ${catalog.sheets.length} contact sheets in ${sheets}. ${path}`);
  console.log(zh ? "下一步：让你的 AI 客户端把这些素材分成几集（见 docs/zh/series.md）。" : "Next: ask your AI client to sort this footage into episodes (docs/series.md).");
}

export async function seriesCommand(dir: string, file: string, opts: { check?: boolean; lang?: string }) {
  const zh = opts.lang === "zh";
  const parsed = SeriesInputSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`${zh ? `${file} 不是有效的分集方案：` : `${file} is not a series plan:`}\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  const r = await saveSeries(dir, parsed.data, { checkOnly: opts.check });
  for (const p of r.problems) console.log(`${p.at}: ${p.message}`);
  for (const w of r.warnings) console.log(`${zh ? "警告" : "warning"} ${w}`);
  if (r.problems.length) {
    process.exitCode = 1;
    return console.log(zh ? `\n${r.problems.length} 个问题，没有写入任何文件。` : `\n${r.problems.length} problems; nothing was written.`);
  }
  for (const e of r.episodes) console.log(zh ? `${e.id}  ${e.clips} 条素材，${e.minutes} 分钟  ${e.title}\n  ${e.folder}` : `${e.id}  ${e.clips} clips, ${e.minutes} min  ${e.title}\n  ${e.folder}`);
  if (zh) return console.log(opts.check ? "分集方案有效。" : `请看一遍并修改：${join(seriesDir(dir), "series.md")}。然后每个文件夹照普通素材来剪：先扫描，再转写，让导演按提纲剪。`);
  console.log(opts.check ? "The series plan is valid." : `Read and correct it: ${join(seriesDir(dir), "series.md")}. Then cut each folder like any footage: scan, transcribe, and let the director follow its outline.`);
}
