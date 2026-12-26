import { scanFolder, time, type ProgressEvent } from "@siftcut/core";

export async function scanCommand(dir: string, opts: { lang?: string; fixVfr?: boolean; recursive?: boolean; workDir?: string; cache?: boolean; concurrency?: string }) {
  const zh = opts.lang === "zh";
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  ${zh ? "扫描" : "analyzing"} ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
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
      c.flags.vfr ? (c.proxy ? (zh ? "已生成固定帧率副本" : "fixed-rate copy made") : (zh ? "可变帧率" : "variable frame rate")) : "",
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
  console.log(zh
    ? `\n${kept}/${manifest.clips.length} 条候选，复用缓存 ${reused} 条。✗ 表示未入选，原片未改动。`
    : `\n${kept}/${manifest.clips.length} clips are candidates (${reused} reused from cache). ✗ means excluded. Originals unchanged.`);
  for (const w of manifest.warnings) {
    if (w.code !== "vfr") console.log(`warning [${w.code}] ${w.clip ? `${w.clip}: ` : ""}${w.message}`);
    else {
      const cmd = `siftcut scan ${JSON.stringify(dir)}${opts.recursive ? " --recursive" : ""}${opts.workDir ? " --work-dir " + JSON.stringify(opts.workDir) : ""} --fix-vfr`;
      console.log(zh ? `${w.clip} 帧率可变，切点可能不准。可生成固定帧率副本，原片不变。\n  ${cmd}`
        : `${w.clip} has a variable frame rate. Cuts may drift. Make a fixed-rate copy before editing.\n  ${cmd}`);
    }
  }
  console.log(`${zh ? "素材清单" : "manifest"}: ${manifestPath}`);
}
