import { scanFolder, time, type ProgressEvent } from "@siftcut/core";

export async function scanCommand(dir: string, opts: { fixVfr?: boolean; recursive?: boolean; workDir?: string; cache?: boolean; concurrency?: string }) {
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  analyzing ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
    if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
  };
  const { manifest, manifestPath, reused } = await scanFolder(dir, {
    fixVfr: opts.fixVfr,
    recursive: opts.recursive,
    workDir: opts.workDir,
    useCache: opts.cache,
    concurrency: opts.concurrency ? Number(opts.concurrency) : undefined,
    onProgress,
  });

  const rows = manifest.clips.map((c) => {
    const notes = [
      ...c.rejectReasons.map((r) => `REJECT:${r}`),
      c.flags.vfr ? (c.proxy ? "vfr→proxy" : "VFR!") : "",
      c.flags.longSilence ? "long-silence" : "",
      c.flags.noAudio ? "no-audio" : "",
      c.flags.blurry ? "blurry" : "",
      c.flags.overexposed ? "overexposed" : "",
      c.flags.underexposed ? "underexposed" : "",
      c.scenes.length > 1 ? `${c.scenes.length}-scenes` : "",
      c.creationTime.valid ? "" : `time:${c.creationTime.issue}`,
    ].filter(Boolean);
    const r = c.video && time.parseRational(c.video.nominalFps);
    const fps = r ? `${time.toNumber(r).toFixed(3)}fps` : "-";
    return `  ${c.status === "candidate" ? "✓" : "✗"} ${c.relPath.padEnd(28)} ${c.durationSec.toFixed(2).padStart(7)}s ${fps.padStart(11)}  ${notes.join(" ")}`;
  });
  console.log(rows.join("\n"));
  const kept = manifest.clips.filter((c) => c.status === "candidate").length;
  console.log(`\n${kept}/${manifest.clips.length} clips are candidates${reused ? ` (${reused} reused from cache)` : ""}.`);
  for (const w of manifest.warnings) console.log(`warning [${w.code}] ${w.clip ? `${w.clip}: ` : ""}${w.message}`);
  console.log(`manifest: ${manifestPath}`);
}
