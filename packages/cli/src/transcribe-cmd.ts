import { transcribeManifest, type ProgressEvent } from "@siftcut/core";

export async function transcribeCommand(manifest: string, opts: { model?: string; language: string; threads?: string; modelsDir?: string; force?: boolean; vocab?: string }) {
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  transcribing ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
    if (e.type === "log") process.stderr.write(`${e.message}\n`);
    if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
  };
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
      console.log(`\n${clip.relPath}  transcript discarded: ${t.discarded.reason}. Treated as footage without speech.`);
      continue;
    }
    const ng = t.sentences.filter((s) => s.ng).length;
    console.log(`\n${clip.relPath}  (${t.sentences.length} sentences, ${ng} NG)`);
    for (const s of t.sentences) {
      const mark = s.ng ? `✗ NG:${s.ngReason} → ${s.retakeOf}` : "✓";
      console.log(`  ${s.cutIn.toFixed(2).padStart(7)}–${s.cutOut.toFixed(2).padEnd(7)} ${mark.padEnd(28)} ${s.text}`);
    }
  }
  const unheard = [...r.transcripts.values()].flatMap((t) => t.unheard).length;
  if (unheard) console.log(`\n${unheard} lines left out: whisper wrote them where nobody's voice is heard (each clip's transcript lists them under "unheard").`);
  for (const s of r.skipped) console.log(`skipped ${s.clip}: ${s.reason}`);
  console.log(`\n${r.transcribed} transcribed, ${r.reused} reused. manifest: ${manifest}`);
  if (r.vocabulary) console.log(`vocabulary: ${r.vocabulary}`);
}
