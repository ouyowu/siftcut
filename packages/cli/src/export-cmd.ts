import { existsSync, statSync } from "node:fs";
import { progressPrinter } from "./progress.ts";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { CUT_PLAN_FILE, SEAM_DIR, VERIFY_FILE, VERIFY_NOTE, VERIFY_NOTE_ZH, compareWithFinished, exportCutPlan, exportDir, manifestDir, organizeFootage, preflightCutPlan, readSeams, resolveFolders, resolveManifestPath, resolveToolPaths, retentionLines, recordLessons, time, verifyLines, verifyPreview, writePreflight, type ExportFormat, type PreflightReport, type ProgressEvent, type VerifyResult } from "@siftcut/core";

/** `--plan <file>`: as given, else in the work folder (where cut_plan.json is), so a plan's bare name works anywhere. */
export const planFile = (manifest: string, plan: string) => (existsSync(resolve(plan)) ? resolve(plan) : join(dirname(resolveManifestPath(manifest)), plan));

/** The preflight's answer as the commands print it; its gaps (or what makes the plan invalid) one a line. */
export function printPreflight(r: PreflightReport, listed = true, zh = false) {
  if (listed) for (const p of [...r.invalid, ...r.gaps]) console.log(`${p.at}: ${p.message}  [${p.code}]`);
  if (zh) return console.log(r.status === "draft"
    ? `预检：草稿（退出码 2），${r.plan} 里有 ${r.gaps.length} 个缺口，没有编内容去补。`
    : r.status === "pass"
      ? `预检通过（退出码 0）：${r.checked.segments} 段，来自 ${r.checked.clips} 条素材，每段都对得上素材文件。`
      : `预检：无效（退出码 1），${r.plan} 里有 ${r.invalid.length} 个问题。`);
  const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
  console.log(
    r.status === "pass"
      ? `preflight: pass (exit code 0): ${n(r.checked.segments, "piece")} from ${n(r.checked.clips, "clip")}, each one found in its clip.`
      : r.status === "draft"
        ? `preflight: draft (exit code 2): ${n(r.gaps.length, "gap")} open in ${r.plan}; nothing was made up to close them.`
        : `preflight: invalid (exit code 1): ${n(r.invalid.length, "problem")} in ${r.plan}.`,
  );
}

/**
 * What was written: first the one folder it is all in, then the files by name (thirteen whole paths in a row hid the
 * folder, and the names "Next" speaks of were hard to find among them). A file somewhere else is given whole.
 */
export function writtenLines(files: string[], zh: boolean): string[] {
  if (!files.length) return [];
  const dir = dirname(files[0]!);
  const here = files.filter((f) => dirname(f) === dir).map((f) => basename(f));
  return [zh ? `所有文件都在 ${dir}` : `Everything is in ${dir}`, `  ${here.join(zh ? "、" : ", ")}`, ...files.filter((f) => dirname(f) !== dir).map((f) => `  ${f}`)];
}

function printVerify(v: VerifyResult, zh = false) {
  if (zh) console.log(v.file ? `静帧校验：${v.file}` : "静帧校验：读不出 preview.mp4 的画面");
  else console.log(v.file ? `verify stills: ${v.file}` : "verify stills: the frames could not be read from preview.mp4");
  for (const l of verifyLines(v, zh ? "zh" : "en")) console.log(`  ${l}`);
  console.log(`  ${zh ? VERIFY_NOTE_ZH : VERIFY_NOTE}`);
}

/**
 * Returns the exit code: 0 when the preflight passed, 2 for a draft (the timelines are still written). `finalNote` is
 * printed last. `oldTarget`: the cut was kept although another length was asked for, so its own target is not named.
 */
export async function exportCommand(manifest: string, opts: { plan?: string; fps?: string; format: string; preview: boolean; lang?: string; taiwan?: boolean; verifyStills?: boolean; finalNote?: string; oldTarget?: boolean }): Promise<number> {
  const zh = opts.lang === "zh";
  if (!["all", "fcpxml", "otio", "xml"].includes(opts.format)) throw new Error(zh
    ? `未知的时间线格式 "${opts.format}"，没有写出任何文件。全部格式用 --format all，或选 fcpxml、otio、xml。默认导出还会写出 preview.mp4。`
    : `Unknown timeline format "${opts.format}". Nothing was written. Use --format all for all timelines, or choose fcpxml, otio or xml. The default export also writes preview.mp4.`);
  const preview = progressPrinter({ en: "rendering the preview, piece", zh: "渲染预览，第" }, zh ? "zh" : "en");
  const onProgress = (e: ProgressEvent) => {
    if (e.type !== "progress" || e.stage === "preview") preview(e);
  };
  const { timeline: t, targetDurationSec, files, warnings, preflight, verify, resolveScripts } = await exportCutPlan(manifest, {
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
  const [fpsShown, secShown] = [time.toNumber(t.fps).toFixed(3), time.toNumber(time.framesToSeconds(t.duration, t.fps)).toFixed(1)];
  console.log(zh ? `${t.width}×${t.height}，${fpsShown} fps，${secShown} 秒，${t.pieces.length} 段，${review} 处待核对` : `${t.width}x${t.height}, ${fpsShown} fps, ${secShown}s, ${t.pieces.length} pieces, ${review} to review`);
  // The messages themselves come from the core, in English; the label at least says what the line is.
  for (const w of warnings) console.log(`${zh ? "警告" : "warning"} [${w.code}] ${w.message}`);
  for (const l of writtenLines(files, zh)) console.log(l);
  // OTIO has no field for a clip's volume, so it carries these shots without their sound (otio.ts).
  const ambient = t.pieces.filter((p) => p.ambient).length;
  if (ambient && files.some((f) => f.endsWith("timeline.otio"))) console.log(zh
    ? `说明：timeline.otio 里有 ${ambient} 个镜头没带上现场声（OTIO 没有音量字段，带上就会和配乐一样响）。timeline.fcpxml 里有，压在配乐下面。`
    : `note: in timeline.otio ${ambient} shot${ambient === 1 ? " is" : "s are"} without the place's own sound (OTIO has no volume, so it would play as loud as the music). timeline.fcpxml has it, low under the music.`);
  if (opts.verifyStills && !verify) console.log(zh ? "静帧校验：已跳过（指定了 --no-preview，没有生成预览）" : "verify stills: skipped, there is no preview (--no-preview)");
  if (verify) printVerify(verify, zh);
  // The gaps the warnings above have not already said.
  const said = new Set(warnings.map((w) => w.message));
  for (const g of preflight.gaps) if (g.code !== "short_of_target" && !said.has(`${g.at}: ${g.message}`)) console.log(`${zh ? "缺口" : "gap"} [${g.code}] ${g.at}: ${g.message}`);
  printPreflight(preflight, false, zh);
  if (preflight.status === "draft") console.log(zh
    ? `  详见 ${join(dirname(files[0]!), "preflight.json")} 和 decisions.md 的 Preflight 一节。`
    : `  Check ${join(dirname(files[0]!), "preflight.json")} and the Preflight section in decisions.md.`);
  const wrote = (name: string) => files.some((f) => f.endsWith(name));
  console.log(zh ? "\n下一步：" : "\nNext:");
  if (wrote("preview.mp4")) console.log(zh ? "  先看预览 preview.mp4，选片理由和待核对项见 decisions.md。" : "  Watch preview.mp4. See decisions.md for the choices and what to check.");
  if (wrote("timeline.fcpxml")) {
    const inCut = new Set([...t.pieces, ...(t.overlays ?? [])].map((p) => p.media.clipId));
    const luts = resolveScripts?.lutMenu && resolveScripts.lutClipIds.some((id) => inCut.has(id)) ? resolveScripts.lutMenu : null;
    if (resolveScripts?.importMenu) {
      console.log(zh
        ? `  达芬奇（DaVinci Resolve）：Workspace（工作区）→ Scripts（脚本）→ "${resolveScripts.importMenu}"，自动新建项目并导入这条时间线和标记${luts ? "，同时套上 Log 和 HDR 素材需要的 LUT" : ""}。`
        : `  DaVinci Resolve: Workspace > Scripts > "${resolveScripts.importMenu}" makes a new project of this cut, with its markers${luts ? " and the LUTs its log and HDR clips need" : ""}.`);
      if (luts) console.log(zh
        ? `    如果是手动导入的（File（文件）→ Import（导入）→ Timeline（时间线））：打开时间线，再点 Workspace（工作区）→ Scripts（脚本）→ "${luts}"。`
        : `    Imported by hand (File > Import > Timeline) instead: open the timeline, then Workspace > Scripts > "${luts}".`);
    } else
      console.log(zh ? `  达芬奇（DaVinci Resolve）：新建 ${time.toNumber(t.fps).toFixed(3)} fps 项目，File（文件）→ Import（导入）→ Timeline（时间线），选 timeline.fcpxml。${wrote("timeline-markers.edl") ? "标记请在媒体池右键时间线，Timelines → Import → Timeline Markers from EDL，选 timeline-markers.edl。" : ""}` : `  DaVinci Resolve: new project at ${time.toNumber(t.fps).toFixed(3)} fps, File > Import > Timeline > timeline.fcpxml.${wrote("timeline-markers.edl") ? " For the markers, right-click the timeline in the Media Pool: Timelines > Import > Timeline Markers from EDL > timeline-markers.edl." : ""}`);
    console.log(zh ? "  Final Cut Pro：File（文件）→ Import（导入）→ XML，选 timeline.fcpxml。" : "  Final Cut Pro: File > Import > XML > timeline.fcpxml.");
  }
  if (wrote("timeline.xml")) console.log(zh ? "  Premiere Pro：File（文件）→ Import（导入），选 timeline.xml。尚未实测，欢迎在 https://github.com/ouyowu/siftcut/issues 告诉我们导入结果（标题写“Editor import report”）。" : '  Premiere Pro: File > Import > timeline.xml. Not tried yet: please say how it went (https://github.com/ouyowu/siftcut/issues, "Editor import report").');
  console.log(zh ? `  成片剪完后，可用 siftcut compare ${JSON.stringify(manifestDir(manifest))} <成片导出的 .fcpxml> --lang zh 对比粗剪和成片，看粗剪里留下了多少。` : `  Once the film is finished, \`siftcut compare ${JSON.stringify(manifestDir(manifest))} <the finished timeline as .fcpxml>\` shows how much of this cut you kept.`);
  if (preflight.gaps.some((g) => g.code === "short_of_target")) {
    const seconds = time.toNumber(time.framesToSeconds(t.duration, t.fps)).toFixed(1);
    const path = files.find((f) => f.endsWith("preview.mp4")) ?? dirname(files[0]!);
    if (opts.oldTarget) console.log(zh
      ? `旧的剪辑表短于它自己的目标时长：预检草稿，退出码 2 [short_of_target]`
      : `The kept cut is shorter than the length it was made for: preflight draft, exit code 2 [short_of_target]`);
    else console.log(zh
      ? `粗剪已做好：${seconds} 秒（你要 ${targetDurationSec} 秒；素材不够长，不重复镜头就无法补足）。先看 ${path}。\n预检：草稿，退出码 2 [short_of_target]`
      : `Your cut is ready: ${seconds} s (you asked for ${targetDurationSec} s; the footage is too short to fill it without repeating a shot). Watch ${path}.\npreflight: draft, exit code 2 [short_of_target]`);
  }
  if (opts.finalNote) console.log(opts.finalNote);
  return preflight.exitCode;
}

/**
 * `siftcut check`: the preflight of a plan without exporting it (preflight.json goes where its export does), and, when
 * that folder has a preview.mp4, the check of it and the sheet of stills. Returns the preflight's exit code.
 */
export async function checkCommand(manifest: string, opts: { plan?: string; lang?: string }): Promise<number> {
  const zh = opts.lang === "zh";
  const planPath = opts.plan ? planFile(manifest, opts.plan) : undefined;
  const { report, writable } = await preflightCutPlan(manifest, planPath);
  // No manifest or no plan there: say so, and leave the folder as it is.
  if (!writable) {
    printPreflight(report, true, zh);
    return report.exitCode;
  }
  const outDir = exportDir(manifest, planPath);
  await mkdir(outDir, { recursive: true });
  const file = await writePreflight(outDir, report);
  printPreflight(report, true, zh);
  console.log(file);
  const preview = join(outDir, "preview.mp4");
  if (!existsSync(preview)) {
    console.log(zh ? "静帧校验：那里还没有 preview.mp4；运行 siftcut export --verify-stills 会生成并检查。" : "verify stills: no preview.mp4 there yet; `siftcut export --verify-stills` makes it and checks it.");
    return report.exitCode;
  }
  const plan = planPath ?? join(manifestDir(manifest), CUT_PLAN_FILE);
  if (existsSync(plan) && statSync(plan).mtimeMs > statSync(preview).mtimeMs) console.log(zh ? "警告：preview.mp4 比剪辑表旧；请重新导出，再检查现在这一版。" : "warning: preview.mp4 is older than the plan; export again to check the cut as it is now.");
  const seams = await readSeams(join(outDir, SEAM_DIR));
  printVerify(await verifyPreview(preview, { cutsAt: seams?.seams.map((s) => s.at) ?? [] }, join(outDir, VERIFY_FILE), resolveToolPaths()), zh);
  return report.exitCode;
}

export async function organizeCommand(manifest: string, opts: { lang?: string }) {
  const zh = opts.lang === "zh";
  const r = await organizeFootage(manifest, { lang: zh ? "zh" : "en" });
  const duration = (s: number) => s < 60 ? `${s.toFixed(1)} ${zh ? "秒" : "s"}` : `${(s / 60).toFixed(1)} ${zh ? "分钟" : "min"}`;
  for (const [k, s] of Object.entries(r.keywords).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(20)} ${duration(s)}`);
  for (const s of r.skipped) console.log(zh ? `  跳过（没有画面或文件缺失）：${s}` : `  skipped (no picture, or the file is missing): ${s}`);
  console.log(
    zh
      ? `${r.clips} 条素材，原片未改动。XML 中标为“拒绝”（Rejected）${duration(r.rejectedSec)}。${r.hasPlan ? `标为“个人收藏”（Favorites）${duration(r.favoriteSec)}（剪辑表选用且未标为拒绝）。` : "还没有剪辑表，未标个人收藏。"}\nFinal Cut Pro：File（文件）→ Import（导入）→ XML…\n${r.file}`
      : `${r.clips} clips. Originals unchanged. Marked rejected in XML: ${duration(r.rejectedSec)}. ${r.hasPlan ? `Favourites: ${duration(r.favoriteSec)} (used in the cut and not rejected).` : "No cut plan yet, so no favourites marked."}\nFinal Cut Pro → File → Import → XML…\n${r.file}`,
  );
}

export async function compareCommand(manifest: string, finished: string, opts: { plan?: string; lang?: string }) {
  const zh = opts.lang === "zh";
  const { comparison: c, files } = await compareWithFinished(manifest, resolve(finished), { planPath: opts.plan && planFile(manifest, opts.plan) });
  await recordLessons(c);
  for (const l of retentionLines(c, zh ? "zh" : "en")) console.log(l);
  for (const l of c.lessons ?? []) console.log(zh ? `规则 ${l.id}：按它选的镜头留下 ${l.chosen.kept} / ${l.chosen.planned} 个；其他镜头 ${l.others.kept} / ${l.others.planned} 个` : `lesson ${l.id}: ${l.chosen.kept} of ${l.chosen.planned} shots stayed; other shots: ${l.others.kept} of ${l.others.planned}`);
  console.log(zh ? `新增 ${c.added.length} 段，换了位置 ${c.moved} 段` : `${c.added.length} added, ${c.moved} moved`);
  if (c.unread.length) console.log(zh ? `警告：${c.unread.length} 个复合、多机位或同步片段没有读取，里面的内容按已删掉算` : `warning ${c.unread.length} compound, multicam or synced clips were not read; what is inside them counts as gone`);
  for (const f of files) console.log(f);
}
