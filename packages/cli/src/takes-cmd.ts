import { findTakes, type Take } from "@siftcut/core";
import { progressPrinter } from "./progress.ts";

const score = (x: number | null) => (x === null ? "  – " : x.toFixed(2));

export async function takesCommand(manifest: string, opts: { lang?: string } = {}) {
  const zh = opts.lang === "zh";
  const onProgress = progressPrinter({ en: "reading the audio of clip", zh: "读取声音" }, zh ? "zh" : "en");
  const { takes, takesPath, sentences } = await findTakes(manifest, { onProgress });
  if (!sentences) {
    console.log(zh ? "还没有转写结果，请先运行 siftcut transcribe（中文素材加 -l zh）。" : "No transcripts yet: run `siftcut transcribe` first.");
    return;
  }
  const row = (t: Take) => {
    const s = t.scores;
    const where = `${t.clipId} ${t.sentenceId} ${t.start.toFixed(2)}–${t.end.toFixed(2)}`;
    return `  ${t.rank === 1 ? "★" : " "} ${t.total.toFixed(2)}  ${zh ? "完整" : "complete"} ${score(s.completeness)}  ${zh ? "流畅" : "fluent"} ${score(s.fluency)}  ${zh ? "声音" : "audio"} ${score(s.audio)}  ${zh ? "画面" : "picture"} ${score(s.picture)}  ${where}\n        ${t.reason}`;
  };
  for (const g of takes.groups) {
    const note = g.reviewReason === "close" ? (zh ? "  [待核对：分数太接近]" : "  [check: too close to call]") : g.reviewReason === "no_complete_take" ? (zh ? "  [待核对：没有一遍是完整的]" : "  [check: no complete take]") : "";
    console.log(`\n${g.id}  "${g.line}"${note}`);
    for (const t of [g.best, ...g.alternatives]) console.log(row(t));
  }
  const check = takes.groups.filter((g) => g.review).length;
  console.log(zh ? `\n${sentences} 句里有 ${takes.groups.length} 句说了不止一遍，${check} 句待核对。${takesPath}` : `\n${takes.groups.length} repeated lines in ${sentences} sentences, ${check} to check. ${takesPath}`);
}
