import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compareWithFinished, exportCutPlan, organizeFootage, resolveManifestPath, retentionLines, time, type ExportFormat, type ProgressEvent } from "@siftcut/core";

/** `--plan <file>`: as given, else in the work folder (where cut_plan.json is), so a plan's bare name works anywhere. */
export const planFile = (manifest: string, plan: string) => (existsSync(resolve(plan)) ? resolve(plan) : join(dirname(resolveManifestPath(manifest)), plan));

export async function exportCommand(manifest: string, opts: { plan?: string; fps?: string; format: string; preview: boolean; taiwan?: boolean }) {
  if (!["all", "fcpxml", "otio", "xml"].includes(opts.format)) throw new Error(`--format must be fcpxml, otio, xml or all, not "${opts.format}"`);
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress" && e.stage === "preview") process.stderr.write(`\r  preview ${e.done}/${e.total}`.padEnd(30));
    if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
  };
  const { timeline: t, files, warnings } = await exportCutPlan(manifest, {
    planPath: opts.plan && planFile(manifest, opts.plan),
    fps: opts.fps,
    formats: opts.format === "all" ? undefined : [opts.format as ExportFormat],
    preview: opts.preview,
    taiwan: opts.taiwan,
    onProgress,
  });
  const review = t.pieces.flatMap((p) => p.markers).filter((m) => m.review).length;
  console.log(`${t.width}x${t.height}, ${time.toNumber(t.fps).toFixed(3)} fps, ${time.toNumber(time.framesToSeconds(t.duration, t.fps)).toFixed(1)}s, ${t.pieces.length} pieces, ${review} to review`);
  for (const w of warnings) console.log(`warning [${w.code}] ${w.message}`);
  for (const f of files) console.log(f);
  const wrote = (name: string) => files.some((f) => f.endsWith(name));
  console.log("\nNext:");
  if (wrote("preview.mp4")) console.log("  Watch preview.mp4; decisions.md says why each piece is there and what to check.");
  if (wrote("timeline.fcpxml")) {
    console.log(`  DaVinci Resolve: new project at ${time.toNumber(t.fps).toFixed(3)} fps, File > Import > Timeline > timeline.fcpxml.${wrote("timeline-markers.edl") ? " For the markers, right-click the timeline in the Media Pool: Timelines > Import > Timeline Markers from EDL > timeline-markers.edl." : ""}`);
    console.log("  Final Cut Pro: File > Import > XML > timeline.fcpxml.");
  }
  if (wrote("timeline.xml")) console.log('  Premiere Pro: File > Import > timeline.xml. Not tried yet: please say how it went (https://github.com/ouyowu/siftcut/issues, "Editor import report").');
  console.log("  Once the film is finished, `siftcut compare` shows how much of this cut you kept.");
}

export async function organizeCommand(manifest: string, opts: { lang?: string }) {
  const zh = opts.lang === "zh";
  const r = await organizeFootage(manifest, { lang: zh ? "zh" : "en" });
  const min = (s: number) => `${(s / 60).toFixed(1)} min`;
  for (const [k, s] of Object.entries(r.keywords).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(20)} ${min(s)}`);
  for (const s of r.skipped) console.log(zh ? `  跳过（没有画面或文件不在）：${s}` : `  skipped (no picture, or the file is missing): ${s}`);
  console.log(
    zh
      ? `${r.clips} 个片段；拒绝 ${min(r.rejectedSec)}，个人收藏 ${min(r.favoriteSec)}（成片用到的部分）。在 Final Cut Pro 里：文件 → 导入 → XML…\n${r.file}`
      : `${r.clips} clips; rejected ${min(r.rejectedSec)}, favourite ${min(r.favoriteSec)} (what the cut uses). In Final Cut Pro: File → Import → XML…\n${r.file}`,
  );
}

export async function compareCommand(manifest: string, finished: string, opts: { plan?: string }) {
  const { comparison: c, files } = await compareWithFinished(manifest, resolve(finished), { planPath: opts.plan && planFile(manifest, opts.plan) });
  for (const l of retentionLines(c)) console.log(l);
  console.log(`${c.added.length} added, ${c.moved} moved`);
  if (c.unread.length) console.log(`warning ${c.unread.length} compound, multicam or synced clips were not read; what is inside them counts as gone`);
  for (const f of files) console.log(f);
}
