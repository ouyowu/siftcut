import { transcribeManifest, type ProgressEvent } from "@siftcut/core";
import { progressPrinter } from "./progress.ts";

const NG_ZH = { false_start: "没说完", repeated_line: "重复" };
/** Why a clip was not transcribed (core's shouldTranscribe). */
const SKIPPED_ZH: Record<string, string> = { rejected: "未入选", "no audio": "无音轨", "mostly silent (B-roll)": "大部分静音" };

export async function transcribeCommand(manifest: string, opts: { model?: string; language: string; threads?: string; modelsDir?: string; force?: boolean; vocab?: string; lang?: string }) {
  const zh = opts.lang === "zh";
  // --lang is the messages' language only: without -l zh, Mandarin would be transcribed as English.
  if (zh && opts.language === "en") console.log("按英语转写。素材里说的是中文时，请加上 -l zh（--lang zh 只改变提示的语言）。");
  const onProgress = progressPrinter({ en: "transcribing clip", zh: "转写素材" }, zh ? "zh" : "en");
  const r = await transcribeManifest(manifest, {
    model: opts.model,
    language: opts.language,
    threads: opts.threads ? Number(opts.threads) : undefined,
    modelsDir: opts.modelsDir,
    force: opts.force,
    vocabulary: opts.vocab,
    onProgress,
  });
  for (const clip of r.manifest.clips) {
    const t = r.transcripts.get(clip.id);
    if (!t) continue;
    if (t.discarded) {
      console.log(zh ? `\n${clip.relPath}  转写结果已弃用，按没有说话的素材处理：${t.discarded.reason}` : `\n${clip.relPath}  transcript discarded: ${t.discarded.reason}. Treated as footage without speech.`);
      continue;
    }
    const ng = t.sentences.filter((s) => s.ng).length;
    console.log(zh ? `\n${clip.relPath}  （${t.sentences.length} 句，其中 NG ${ng} 句）` : `\n${clip.relPath}  (${t.sentences.length} sentences, ${ng} NG)`);
    for (const s of t.sentences) {
      const mark = s.ng ? `✗ NG:${zh ? NG_ZH[s.ngReason!] : s.ngReason} → ${s.retakeOf}` : "✓";
      console.log(`  ${s.cutIn.toFixed(2).padStart(7)}–${s.cutOut.toFixed(2).padEnd(7)} ${mark.padEnd(28)} ${s.text}`);
    }
  }
  const unheard = [...r.transcripts.values()].flatMap((t) => t.unheard).length;
  if (unheard) console.log(zh ? `\n${unheard} 句未采用：whisper 写出了这些话，但那里听不到人声（列在每条素材转写文件的 "unheard" 里）。` : `\n${unheard} lines left out: whisper wrote them where nobody's voice is heard (each clip's transcript lists them under "unheard").`);
  for (const s of r.skipped) console.log(zh ? `跳过 ${s.clip}：${SKIPPED_ZH[s.reason] ?? s.reason}` : `skipped ${s.clip}: ${s.reason}`);
  console.log(zh ? `\n新转写 ${r.transcribed} 条素材，复用 ${r.reused} 条。清单：${manifest}` : `\n${r.transcribed} transcribed, ${r.reused} reused. manifest: ${manifest}`);
  if (r.vocabulary) console.log(zh ? `词表：${r.vocabulary}` : `vocabulary: ${r.vocabulary}`);
}
