import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SeriesInputSchema, makeCatalog, saveSeries, seriesDir, type ProgressEvent } from "@siftcut/core";

export async function catalogCommand(dir: string, opts: { language?: string }) {
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  ${e.stage} ${e.done}/${e.total} ${e.item ?? ""}`.slice(0, 78).padEnd(78));
    if (e.type === "log") console.error(e.message);
  };
  const { catalog, path } = await makeCatalog(dir, { language: opts.language, onProgress });
  process.stderr.write("\n");
  for (const c of catalog.clips) console.log(`${c.recordedAt ?? "no time         "}  ${`${c.sheet}/${c.tile}`.padStart(5)}  ${`${Math.round(c.durationSec)}s`.padStart(5)}  ${c.id}${c.copyOf ? `  (copy of ${c.copyOf})` : ""}${c.opening ? `  “${c.opening.slice(0, 60)}”` : ""}`);
  const minutes = catalog.clips.reduce((s, c) => s + c.durationSec, 0) / 60;
  console.log(`\n${catalog.clips.length} clips, ${minutes.toFixed(0)} minutes, ${catalog.sheets.length} contact sheets in ${join(seriesDir(dir), "sheets")}. ${path}`);
  console.log("Next: ask your AI client to sort this footage into episodes (docs/series.md).");
}

export async function seriesCommand(dir: string, file: string, opts: { check?: boolean }) {
  const parsed = SeriesInputSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`${file} is not a series plan:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  const r = await saveSeries(dir, parsed.data, { checkOnly: opts.check });
  for (const p of r.problems) console.log(`${p.at}: ${p.message}`);
  for (const w of r.warnings) console.log(`warning ${w}`);
  if (r.problems.length) {
    process.exitCode = 1;
    return console.log(`\n${r.problems.length} problems; nothing was written.`);
  }
  for (const e of r.episodes) console.log(`${e.id}  ${e.clips} clips, ${e.minutes} min  ${e.title}\n  ${e.folder}`);
  console.log(opts.check ? "The series plan is valid." : `Read and correct it: ${join(seriesDir(dir), "series.md")}. Then cut each folder like any footage: scan, transcribe, and let the director follow its outline.`);
}
