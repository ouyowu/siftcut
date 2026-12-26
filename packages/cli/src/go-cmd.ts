import { existsSync } from "node:fs";
import { join } from "node:path";
import { CUT_PLAN_FILE, EDIT_BRIEF_FILE, color, createCutPlan, manifestDir, resolveManifestPath, transcribeManifest, type ProgressEvent } from "@siftcut/core";
import { colorBalanceCommand, colorDetectCommand } from "./color-cmd.ts";
import { exportCommand } from "./export-cmd.ts";
import { montageCommand } from "./montage-cmd.ts";
import { musicCommand } from "./music-cmd.ts";
import { briefCommand } from "./presets-cmd.ts";
import { reviewCommand } from "./review-cmd.ts";
import { scanCommand } from "./scan-cmd.ts";
import { tagCommand } from "./tag-cmd.ts";

/**
 * `siftcut go <footage folder>`: the whole first pass in one command, for people who would rather not learn the steps.
 * Runs the same steps as the separate commands, reuses what is already done, asks only for the brief (once), never
 * replaces an existing cut_plan.json (it may hold the user's or the AI director's edits), and ends on the review page.
 */
export async function goCommand(dir: string, opts: { port: string; open: boolean; model?: string; language?: string; music?: string[]; length?: string; aspect?: string; like?: string; lang?: string; preset?: string }): Promise<number | void> {
  if (opts.music?.length) return goMontage(dir, { ...opts, music: opts.music });
  const step = (n: number, what: string) => console.log(`\n[${n}/5] ${what}`);
  const progress = (label: string) => (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  ${label} ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
    if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
  };

  step(1, "Scanning the footage (unchanged clips are reused; phone clips with a variable frame rate get a fixed copy)");
  await scanCommand(dir, { fixVfr: true });
  const manifest = resolveManifestPath(dir);
  const workDir = manifestDir(manifest);

  step(2, "Edit brief");
  if (existsSync(join(workDir, EDIT_BRIEF_FILE))) {
    console.log("  Using the brief you filled in before. To change it: siftcut brief <footage folder>, then run go again.");
  } else {
    await briefCommand(manifest, { set: [], lang: opts.lang === "zh" ? "zh" : "en", next: false, preset: opts.preset });
    if (process.exitCode) {
      // Not in a terminal, nobody answers the questions: the brief can be filled in on its own first.
      if (!process.stdin.isTTY) console.error(`\nFill in the brief first: siftcut brief ${JSON.stringify(dir)} --preset <id> --set <field>=<value> ..., then run go again.`);
      return;
    }
  }

  step(3, "Transcribing (clips already transcribed are reused)");
  const t = await transcribeManifest(manifest, { model: opts.model, language: opts.language, onProgress: progress("transcribing") });
  console.log(`  ${t.transcribed} transcribed, ${t.reused} reused, ${t.skipped.length} without speech to transcribe.`);

  step(4, "Rough cut");
  if (existsSync(join(workDir, CUT_PLAN_FILE))) {
    console.log("  Keeping your cut_plan.json: it may hold your edits or the AI director's cut. To start over: siftcut plan <folder> --force (it backs up first).");
  } else {
    const { plan, warnings } = await createCutPlan(manifest);
    for (const w of warnings) console.log(`  warning: ${w.message}`);
    console.log(`  ${plan.segments.length} pieces, ${Math.round(plan.totalDurationSec)} s, ${plan.segments.filter((s) => s.review).length} to check. Made by rules; to let your AI client direct instead, see docs/mcp.md.`);
  }

  step(5, "Review page: go through the cut, then click Export timelines");
  await reviewCommand(manifest, { port: opts.port, open: opts.open });
}

/**
 * `siftcut go <footage folder> --music <songs...>`: a montage instead of a cut of what is said. Scan, tag the shots,
 * read the songs' beats, cut the best shots to them (an existing cut_plan.json is kept), even out exposure and colour,
 * and write the timelines and the preview. No brief, no transcription and no review page: the page goes line by line.
 */
async function goMontage(dir: string, opts: { music: string[]; length?: string; aspect?: string; like?: string; lang?: string }) {
  const zh = opts.lang === "zh";
  const step = (n: number, en: string, cn: string) => console.log(`\n[${n}/6] ${zh ? cn : en}`);

  step(1, "Scanning the footage (unchanged clips are reused)", "扫描素材（没变的片段直接复用）");
  await scanCommand(dir, { fixVfr: true });
  const manifest = resolveManifestPath(dir);
  const workDir = manifestDir(manifest);

  step(2, "What each shot shows (local AI; tagged clips are reused)", "识别画面内容（本地模型；识别过的片段复用）");
  await tagCommand(manifest, { lang: opts.lang });

  step(3, "The songs' beats", "分析歌曲节拍");
  await musicCommand(manifest, opts.music, { lang: opts.lang });

  step(4, "Montage", "混剪");
  if (existsSync(join(workDir, CUT_PLAN_FILE))) {
    console.log(
      zh
        ? "  保留现有的 cut_plan.json（里面可能有你或 AI 导演的修改）。要重新剪：siftcut montage <素材文件夹> --force（会先备份）。"
        : "  Keeping your cut_plan.json: it may hold your edits or the AI director's cut. To cut again: siftcut montage <footage folder> --force (it backs up first).",
    );
  } else {
    await montageCommand(manifest, { length: opts.length, aspect: opts.aspect, like: opts.like, lang: opts.lang, next: false });
  }

  step(5, "Colour: each clip's camera profile, then exposure and colour evened out", "调色：识别每条素材的色彩配置，再统一曝光和颜色");
  if (existsSync(join(workDir, color.COLOR_PLAN_FILE))) console.log(zh ? "  使用之前的 color.json。" : "  Using the color.json from before.");
  else await colorDetectCommand(manifest, { camera: [], clip: [], officialLut: [], lang: opts.lang, next: false });
  await colorBalanceCommand(manifest, { lang: opts.lang });

  step(6, "Timelines for Resolve / Premiere / Final Cut, and a preview", "导出达芬奇 / Premiere / Final Cut 时间线和预览");
  return exportCommand(manifest, { format: "all", preview: true });
}
