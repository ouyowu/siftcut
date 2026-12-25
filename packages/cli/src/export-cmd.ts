import { existsSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CUT_PLAN_FILE, SEAM_DIR, VERIFY_FILE, VERIFY_NOTE, compareWithFinished, exportCutPlan, exportDir, manifestDir, organizeFootage, preflightCutPlan, readSeams, resolveFolders, resolveManifestPath, resolveToolPaths, retentionLines, recordLessons, time, verifyLines, verifyPreview, writePreflight, type ExportFormat, type PreflightReport, type ProgressEvent, type VerifyResult } from "@siftcut/core";

/** `--plan <file>`: as given, else in the work folder (where cut_plan.json is), so a plan's bare name works anywhere. */
export const planFile = (manifest: string, plan: string) => (existsSync(resolve(plan)) ? resolve(plan) : join(dirname(resolveManifestPath(manifest)), plan));

/** The preflight's answer as the commands print it; its gaps (or what makes the plan invalid) one a line. */
export function printPreflight(r: PreflightReport, listed = true) {
  if (listed) for (const p of [...r.invalid, ...r.gaps]) console.log(`${p.at}: ${p.message}  [${p.code}]`);
  const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
  console.log(
    r.status === "pass"
      ? `preflight: pass (exit code 0): ${n(r.checked.segments, "segment")} from ${n(r.checked.clips, "file")}, every one bound.`
      : r.status === "draft"
        ? `preflight: draft (exit code 2): ${n(r.gaps.length, "gap")} open in ${r.plan}; nothing was made up to close them.`
        : `preflight: invalid (exit code 1): ${n(r.invalid.length, "problem")} in ${r.plan}.`,
  );
}

function printVerify(v: VerifyResult) {
  console.log(v.file ? `verify stills: ${v.file}` : "verify stills: the frames could not be read from preview.mp4");
  for (const l of verifyLines(v)) console.log(`  ${l}`);
  console.log(`  ${VERIFY_NOTE}`);
}

/** Returns the exit code: 0 when the preflight passed, 2 for a draft (the timelines are still written). */
export async function exportCommand(manifest: string, opts: { plan?: string; fps?: string; format: string; preview: boolean; taiwan?: boolean; verifyStills?: boolean }): Promise<number> {
  if (!["all", "fcpxml", "otio", "xml"].includes(opts.format)) throw new Error(`--format must be fcpxml, otio, xml or all, not "${opts.format}"`);
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress" && e.stage === "preview") process.stderr.write(`\r  preview ${e.done}/${e.total}`.padEnd(30));
    if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
  };
  const { timeline: t, files, warnings, preflight, verify, resolveScripts } = await exportCutPlan(manifest, {
    planPath: opts.plan && planFile(manifest, opts.plan),
    fps: opts.fps,
    formats: opts.format === "all" ? undefined : [opts.format as ExportFormat],
    preview: opts.preview,
    taiwan: opts.taiwan,
    verifyStills: opts.verifyStills,
    resolve: resolveFolders(),
    onProgress,
  });
  const review = t.pieces.flatMap((p) => p.markers).filter((m) => m.review).length;
  console.log(`${t.width}x${t.height}, ${time.toNumber(t.fps).toFixed(3)} fps, ${time.toNumber(time.framesToSeconds(t.duration, t.fps)).toFixed(1)}s, ${t.pieces.length} pieces, ${review} to review`);
  for (const w of warnings) console.log(`warning [${w.code}] ${w.message}`);
  for (const f of files) console.log(f);
  if (opts.verifyStills && !verify) console.log("verify stills: skipped, there is no preview (--no-preview)");
  if (verify) printVerify(verify);
  // The gaps the warnings above have not already said.
  const said = new Set(warnings.map((w) => w.message));
  for (const g of preflight.gaps) if (!said.has(`${g.at}: ${g.message}`)) console.log(`gap [${g.code}] ${g.at}: ${g.message}`);
  printPreflight(preflight, false);
  if (preflight.status === "draft") console.log(`  The gaps are listed in ${join(dirname(files[0]!), "preflight.json")} and under "Preflight" in decisions.md.`);
  const wrote = (name: string) => files.some((f) => f.endsWith(name));
  console.log("\nNext:");
  if (wrote("preview.mp4")) console.log("  Watch preview.mp4; decisions.md says why each piece is there and what to check.");
  if (wrote("timeline.fcpxml")) {
    const inCut = new Set([...t.pieces, ...(t.overlays ?? [])].map((p) => p.media.clipId));
    const luts = resolveScripts?.lutMenu && resolveScripts.lutClipIds.some((id) => inCut.has(id)) ? resolveScripts.lutMenu : null;
    if (resolveScripts?.importMenu) {
      console.log(`  DaVinci Resolve: Workspace > Scripts > "${resolveScripts.importMenu}" makes a new project of this cut, with its markers${luts ? " and the LUTs its log and HDR clips need" : ""}.`);
      if (luts) console.log(`    Imported by hand (File > Import > Timeline) instead: open the timeline, then Workspace > Scripts > "${luts}".`);
    } else
      console.log(`  DaVinci Resolve: new project at ${time.toNumber(t.fps).toFixed(3)} fps, File > Import > Timeline > timeline.fcpxml.${wrote("timeline-markers.edl") ? " For the markers, right-click the timeline in the Media Pool: Timelines > Import > Timeline Markers from EDL > timeline-markers.edl." : ""}`);
    console.log("  Final Cut Pro: File > Import > XML > timeline.fcpxml.");
  }
  if (wrote("timeline.xml")) console.log('  Premiere Pro: File > Import > timeline.xml. Not tried yet: please say how it went (https://github.com/ouyowu/siftcut/issues, "Editor import report").');
  console.log("  Once the film is finished, `siftcut compare` shows how much of this cut you kept.");
  return preflight.exitCode;
}

/**
 * `siftcut check`: the preflight of a plan without exporting it (preflight.json goes where its export does), and, when
 * that folder has a preview.mp4, the check of it and the sheet of stills. Returns the preflight's exit code.
 */
export async function checkCommand(manifest: string, opts: { plan?: string }): Promise<number> {
  const planPath = opts.plan ? planFile(manifest, opts.plan) : undefined;
  const { report } = await preflightCutPlan(manifest, planPath);
  const outDir = exportDir(manifest, planPath);
  await mkdir(outDir, { recursive: true });
  const file = await writePreflight(outDir, report);
  printPreflight(report);
  console.log(file);
  const preview = join(outDir, "preview.mp4");
  if (!existsSync(preview)) {
    console.log("verify stills: no preview.mp4 there yet; `siftcut export --verify-stills` makes it and checks it.");
    return report.exitCode;
  }
  const plan = planPath ?? join(manifestDir(manifest), CUT_PLAN_FILE);
  if (existsSync(plan) && statSync(plan).mtimeMs > statSync(preview).mtimeMs) console.log("warning: preview.mp4 is older than the plan; export again to check the cut as it is now.");
  const seams = await readSeams(join(outDir, SEAM_DIR));
  printVerify(await verifyPreview(preview, { cutsAt: seams?.seams.map((s) => s.at) ?? [] }, join(outDir, VERIFY_FILE), resolveToolPaths()));
  return report.exitCode;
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
  await recordLessons(c);
  for (const l of retentionLines(c)) console.log(l);
  for (const l of c.lessons ?? []) console.log(`lesson ${l.id}: ${l.chosen.kept} of ${l.chosen.planned} shots stayed; other shots: ${l.others.kept} of ${l.others.planned}`);
  console.log(`${c.added.length} added, ${c.moved} moved`);
  if (c.unread.length) console.log(`warning ${c.unread.length} compound, multicam or synced clips were not read; what is inside them counts as gone`);
  for (const f of files) console.log(f);
}
