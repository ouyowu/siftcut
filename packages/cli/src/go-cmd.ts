import { existsSync } from "node:fs";
import { progressPrinter } from "./progress.ts";
import { join, resolve } from "node:path";
import { CUT_PLAN_FILE, EDIT_BRIEF_FILE, color, createCutPlan, manifestDir, readCutPlan, resolveManifestPath, transcribeManifest, type ProgressEvent } from "@siftcut/core";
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
export async function goCommand(dir: string, opts: { port: string; open: boolean; model?: string; language?: string; music?: string[]; length?: string; aspect?: string; like?: string; pace?: string; look?: string; lang?: string; preset?: string }): Promise<number | void> {
  if (opts.pace && !["relaxed", "standard", "tight"].includes(opts.pace)) throw new Error(opts.lang === "zh" ? "--pace 只能是 relaxed、standard 或 tight" : "--pace must be relaxed, standard or tight");
  if (opts.pace && !opts.music?.length) throw new Error(opts.lang === "zh" ? "--pace 要和 --music 一起用" : "--pace needs --music");
  if (opts.like && opts.pace) throw new Error(opts.lang === "zh" ? "--like 和 --pace 只能选一个" : "--like and --pace cannot be used together");
  if (opts.look && !color.LOOKS.some((x) => x.id === opts.look)) {
    const ids = color.LOOKS.map((x) => x.id).join(", ");
    throw new Error(opts.lang === "zh" ? `无效的风格“${opts.look}”。可用风格：${ids}` : `Unknown look "${opts.look}". Available looks: ${ids}`);
  }
  if (opts.music?.length) return goMontage(dir, { ...opts, music: opts.music });
  const zh = opts.lang === "zh";
  const step = (n: number, en: string, cn: string) => console.log(`\n[${n}/5] ${zh ? cn : en}`);
  // Downloads (the speech model, 148 or 574 MB the first time) and the core's own lines are said, not swallowed.
  const progress = (what: { en: string; zh: string }) => progressPrinter(what, zh ? "zh" : "en");

  step(1, "Scanning the footage and making fixed-rate copies where needed", "扫描素材，必要时生成固定帧率副本");
  await scanCommand(dir, { fixVfr: true, lang: opts.lang });
  const manifest = resolveManifestPath(dir);
  const workDir = manifestDir(manifest);
  if (opts.look) await colorDetectCommand(manifest, { look: opts.look, camera: [], clip: [], officialLut: [], lang: opts.lang, next: false });

  step(2, "Edit brief", "剪辑简报");
  if (existsSync(join(workDir, EDIT_BRIEF_FILE))) {
    console.log(zh ? `  沿用已有简报。如需修改，请运行 siftcut brief ${JSON.stringify(dir)} --lang zh，已有剪辑表会保留。`
      : `  Using the brief you filled in before. To change it, run siftcut brief ${JSON.stringify(dir)}. Existing cuts are kept.`);
  } else {
    await briefCommand(manifest, { set: [], lang: opts.lang === "zh" ? "zh" : "en", next: false, preset: opts.preset });
    if (process.exitCode) {
      // Not in a terminal, nobody answers the questions: the brief can be filled in on its own first.
      if (!process.stdin.isTTY) console.error(opts.lang === "zh"
        ? `\n扫描结果已保存，没有新建或改动剪辑表。请先填写简报：siftcut brief ${JSON.stringify(dir)} --preset <id> --set <field>=<value> --yes --lang zh，再重新运行 siftcut go。`
        : `\nScan saved. No cut created or changed. Fill in the brief first: siftcut brief ${JSON.stringify(dir)} --preset <id> --set <field>=<value> --yes, then run go again.`);
      return;
    }
  }

  const language = opts.language ?? "en";
  step(3, `Transcribing (spoken language ${language}, change with --language)`, `转写台词（台词语言 ${language}，可用 --language 更改）`);
  const t = await transcribeManifest(manifest, { model: opts.model, language: opts.language, onProgress: progress({ en: "transcribing clip", zh: "转写素材" }) });
  console.log(zh ? `  新转写 ${t.transcribed} 条素材，复用 ${t.reused} 条，跳过 ${t.skipped.length} 条（未入选、无音轨或大部分静音）。`
    : `  ${t.transcribed} transcribed, ${t.reused} reused, ${t.skipped.length} skipped (excluded, no audio or mostly silent).`);

  step(4, "Rough cut", "生成粗剪");
  if (existsSync(join(workDir, CUT_PLAN_FILE))) {
    console.log(zh ? `  保留已有剪辑表。要备份并重剪，请运行 siftcut plan ${JSON.stringify(dir)} --force --lang zh。`
      : `  Keeping your cut_plan.json. To back it up and start over, run siftcut plan ${JSON.stringify(dir)} --force.`);
  } else {
    const { plan, warnings } = await createCutPlan(manifest);
    for (const w of warnings) console.log(zh && w.code === "story_order" ? "  简报由导演决定顺序，本次规则粗剪按拍摄顺序排列。" : `  ${zh ? "警告：" : "warning: "}${w.message}`);
    console.log(zh ? `  已按规则剪出 ${plan.segments.length} 段，约 ${Math.round(plan.totalDurationSec)} 秒，其中 ${plan.segments.filter((s) => s.review).length} 段待核对。要让 AI 导演来剪，见 docs/zh/mcp.md。` : `  ${plan.segments.length} pieces, ${Math.round(plan.totalDurationSec)} s, ${plan.segments.filter((s) => s.review).length} to check. Made by rules; to let your AI client direct instead, see docs/mcp.md.`);
  }

  console.log(join(workDir, CUT_PLAN_FILE));
  step(5, "Review page: go through the cut, then click Export timelines", "审片页：逐句核对粗剪，然后点击页面上的“Export timelines”导出时间线（审片页目前是英文）");
  await reviewCommand(manifest, { port: opts.port, open: opts.open, lang: opts.lang });
}

/**
 * `siftcut go <footage folder> --music <songs...>`: a montage instead of a cut of what is said. Scan, tag the shots,
 * read the songs' beats, cut the best shots to them (an existing cut_plan.json is kept), even out exposure and colour,
 * and write the timelines and the preview. No brief, no transcription and no review page: the page goes line by line.
 */
async function goMontage(dir: string, opts: { music: string[]; length?: string; aspect?: string; like?: string; pace?: string; look?: string; lang?: string }) {
  const zh = opts.lang === "zh";
  const step = (n: number, en: string, cn: string) => console.log(`\n[${n}/6] ${zh ? cn : en}`);

  step(1, "Scanning the footage (unchanged clips are reused)", "扫描素材（没有变动的素材直接复用）");
  await scanCommand(dir, { fixVfr: true, lang: opts.lang });
  const manifest = resolveManifestPath(dir);
  const workDir = manifestDir(manifest);

  step(2, "What each shot shows (local AI; tagged clips are reused)", "识别画面内容（本地模型；已识别的素材直接复用）");
  await tagCommand(manifest, { lang: opts.lang });

  step(3, "The songs' beats", "分析歌曲节拍");
  await musicCommand(manifest, opts.music, { lang: opts.lang });

  step(4, "Montage", "混剪");
  const existingPlan = existsSync(join(workDir, CUT_PLAN_FILE)) ? await readCutPlan(join(workDir, CUT_PLAN_FILE)) : null;
  let finalNote: string | undefined;
  let lengthChanged = false;
  if (existingPlan) {
    lengthChanged = opts.length !== undefined && Number(opts.length) !== existingPlan.targetDurationSec;
    const aspectChanged = opts.aspect !== undefined && opts.aspect !== existingPlan.params.aspect;
    const musicFiles = existingPlan.music?.map((m) => resolve(m.file)) ?? [];
    const musicChanged = opts.music.length > 0 && (opts.music.length !== musicFiles.length || opts.music.some((p, i) => resolve(p) !== musicFiles[i]));
    const likeChanged = opts.like !== undefined;
    const ignored = [lengthChanged && `--length ${opts.length}`, aspectChanged && `--aspect ${opts.aspect}`, musicChanged && `--music ${opts.music.map((p) => JSON.stringify(p)).join(" ")}`, likeChanged && `--like ${JSON.stringify(opts.like)}`, opts.pace && `--pace ${opts.pace}`].filter(Boolean).join(" ");
    const recut = `siftcut montage ${JSON.stringify(dir)} --force${opts.length ? ` --length ${opts.length}` : ""}${opts.aspect ? ` --aspect ${opts.aspect}` : ""}${likeChanged ? ` --like ${JSON.stringify(opts.like)}` : ""}${opts.pace ? ` --pace ${opts.pace}` : ""}${opts.lang === "zh" ? " --lang zh" : ""}`;
    finalNote = zh
      ? `沿用上次的剪辑${ignored ? `；这次写的 ${ignored} 没用上` : ""}。要备份并重剪，运行：\n  ${recut}\n  siftcut export ${JSON.stringify(dir)} --lang zh`
      : `Keeping the previous cut${ignored ? `; not used this time: ${ignored}` : ""}. To back it up and recut, run:\n  ${recut}\n  siftcut export ${JSON.stringify(dir)}`;
  } else {
    await montageCommand(manifest, { length: opts.length, aspect: opts.aspect, like: opts.like, pace: opts.pace, lang: opts.lang, next: false });
  }

  step(5, "Colour: each clip's camera profile, then exposure and colour evened out", "调色：识别每条素材的色彩配置，再统一曝光和颜色");
  const colorFile = join(workDir, color.COLOR_PLAN_FILE);
  const savedColor = existsSync(colorFile) ? await color.readColorPlan(colorFile) : null;
  if (savedColor && !color.isBeforeDjiMeta(savedColor) && (!opts.look || opts.look === savedColor.look)) console.log(zh ? "  沿用已有 color.json。" : "  Using the color.json from before.");
  else await colorDetectCommand(manifest, { look: opts.look, camera: [], clip: [], officialLut: [], lang: opts.lang, next: false });
  await colorBalanceCommand(manifest, { lang: opts.lang });

  step(6, "Timelines for Resolve / Premiere / Final Cut, and a preview", "导出达芬奇 / Premiere / Final Cut 时间线和预览");
  return exportCommand(manifest, { format: "all", preview: true, lang: opts.lang, finalNote, oldTarget: lengthChanged });
}
