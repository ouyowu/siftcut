import { basename, resolve } from "node:path";
import { downloadPrinter } from "./progress.ts";
import { createMontage, manifestDir, measureFilmPacing, preflightCutPlan, type EditParams } from "@siftcut/core";
import { rhythmLine } from "./presets-cmd.ts";

/** Returns the preflight's exit code for the plan it wrote: 0 bound, 2 a draft (for example cut shorter than asked). */
export async function montageCommand(manifest: string, opts: { length?: string; aspect?: string; like?: string; pace?: string; force?: boolean; lang?: string; next?: boolean }): Promise<number> {
  const zh = opts.lang === "zh";
  const aspect = opts.aspect as EditParams["aspect"] | undefined;
  if (aspect && !["16:9", "9:16", "1:1"].includes(aspect)) throw new Error(zh ? "--aspect 只能是 16:9、9:16 或 1:1" : "--aspect must be 16:9, 9:16 or 1:1");
  if (opts.pace && !["relaxed", "standard", "tight"].includes(opts.pace)) throw new Error(zh ? "--pace 只能是 relaxed、standard 或 tight" : "--pace must be relaxed, standard or tight");
  if (opts.like && opts.pace) throw new Error(zh ? "--like 和 --pace 只能选一个" : "--like and --pace cannot be used together");
  const log = (s: string) => console.error(s);
  const like = opts.like ? await measureFilmPacing(resolve(opts.like), { tmpDir: manifestDir(manifest), log }) : undefined;
  if (like?.rhythm) console.log(`${basename(like.file)}${zh ? "：" : ": "}${rhythmLine(like.rhythm, zh)}`);
  const { plan, planPath, backupPath, warnings, shots, rhythm } = await createMontage(manifest, { length: opts.length ? Number(opts.length) : undefined, aspect, like, pace: opts.pace as "relaxed" | "standard" | "tight" | undefined, force: opts.force, lang: opts.lang, log, onDownload: downloadPrinter(zh ? "zh" : "en") });
  for (const w of warnings) console.error(`! ${w}`);
  const clips = new Set(plan.segments.map((s) => s.clipId)).size;
  console.log(
    zh
      ? `${plan.segments.length} 个镜头，来自 ${clips} 条素材（可用镜头共 ${shots} 个），总长 ${plan.totalDurationSec.toFixed(1)} 秒，按 ${plan.music!.length} 首歌的节拍卡点（${plan.music!.map((m) => `${m.bpm} BPM`).join("、")}）。${plan.chapters ? `分 ${plan.chapters.length} 章。` : ""}`
      : `${plan.segments.length} shots from ${clips} clips (of ${shots} usable shots), ${plan.totalDurationSec.toFixed(1)} s, cut on the beats of ${plan.music!.length} song${plan.music!.length === 1 ? "" : "s"} (${plan.music!.map((m) => `${m.bpm} BPM`).join(", ")}).${plan.chapters ? ` ${plan.chapters.length} chapters.` : ""}`,
  );
  if (rhythm) {
    const three = (r: { p25: number; median: number; p75: number }) => `${r.p25.toFixed(1)} / ${r.median.toFixed(1)} / ${r.p75.toFixed(1)}`;
    console.log(zh ? `镜头时长参考 ${basename(rhythm.film)}：短 / 中 / 长目标为 ${three(rhythm.wanted)} 秒，本次粗剪为 ${three(rhythm.got)} 秒。` : `Shot lengths after ${basename(rhythm.film)}: short / middle / long ${three(rhythm.wanted)} s; this cut: ${three(rhythm.got)} s.`);
  }
  if (backupPath) console.log(zh ? `原剪辑表已备份到 ${backupPath}` : `The previous plan is backed up as ${backupPath}`);
  if (opts.next === false) console.log(zh ? `已写入 ${planPath}` : `Written to ${planPath}`);
  else console.log(zh ? `已写入 ${planPath}。下一步：siftcut export --lang zh` : `Written to ${planPath}. Next: siftcut export`);
  const { report } = await preflightCutPlan(manifest);
  for (const g of [...report.invalid, ...report.gaps]) if (opts.next !== false || g.code !== "short_of_target") console.error(`! ${g.at}: ${g.message}  [${g.code}]`);
  // With next: false a cut that is only shorter than asked lists nothing above: do not point at "the issues above".
  const listed = [...report.invalid, ...report.gaps].some((g) => g.code !== "short_of_target");
  if (report.status === "draft" && opts.next === false)
    console.error(zh
      ? `这是草稿，仍会继续导出。${listed ? "请在预览中核对以上问题。" : "这次粗剪没有达到目标时长，导出结束时会写明差多少。"}`
      : `This is a draft. Export will continue. ${listed ? "Check the issues above in the preview." : "The cut is shorter than asked; the export says by how much when it ends."}`);
  else if (report.status !== "pass") console.error(zh ? `预检：${report.status === "draft" ? "草稿" : "无效"}（退出码 ${report.exitCode}）` : `preflight: ${report.status} (exit code ${report.exitCode})`);
  return report.exitCode;
}
