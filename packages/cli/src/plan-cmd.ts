import { planFile, printPreflight } from "./export-cmd.ts";
import { createCutPlan, preflightCutPlan, type CutPlan, type KeepPause, type SortMode } from "@siftcut/core";

function parsePause(arg: string, zh: boolean): KeepPause {
  const m = /^(.+)@(\d+(?:\.\d+)?)(?:=(\d+(?:\.\d+)?))?$/.exec(arg);
  if (!m) throw new Error(zh ? `--keep-pause 的写法是 <素材>@<秒>[=<保留几秒>]，例如 IMG_1403@6.5 或 IMG_1403@6.5=1.2；收到的是 "${arg}"` : `--keep-pause expects <clip>@<seconds>[=<seconds to keep>], for example IMG_1403@6.5 or IMG_1403@6.5=1.2; got "${arg}"`);
  return { clipId: m[1]!, time: Number(m[2]), ...(m[3] && { keepSec: Number(m[3]) }) };
}

function printPlan(plan: CutPlan, zh: boolean) {
  const whole = zh ? "整条素材" : "whole clip";
  plan.segments.forEach((s, i) => {
    const what = s.sentenceIds.join(",") || whole;
    const takes = s.alternatives.length ? zh ? `  （另有 ${s.alternatives.length} 遍可选）` : `  (+${s.alternatives.length} other take${s.alternatives.length > 1 ? "s" : ""})` : "";
    console.log(`${String(i + 1).padStart(4)} ${s.review ? "?" : " "} ${s.start.toFixed(2).padStart(7)}–${s.end.toFixed(2).padEnd(7)} ${s.clipId} ${what}${takes}\n         ${s.confidence.toFixed(2)}  ${s.reason}`);
  });
  if (plan.dropped.length) console.log(zh ? "\n未采用：" : "\nDropped:");
  for (const d of plan.dropped) console.log(`  ${d.clipId} ${d.sentenceIds.join(",") || whole}${zh ? "：" : ": "}${d.reason}`);
  if (plan.pauses.length) console.log(zh ? `\n超过 ${plan.params.maxPauseSec} 秒的停顿：` : `\nPauses longer than ${plan.params.maxPauseSec}s:`);
  for (const p of plan.pauses) {
    const length = p.end - p.start;
    const marked = plan.keepPauses.some((k) => k.clipId === p.clipId && k.time >= p.start && k.time <= p.end);
    const mid = ((p.start + p.end) / 2).toFixed(1);
    const note = zh
      ? p.keptSec >= length - 0.002 ? "保留" : `缩短到 ${p.keptSec} 秒${marked ? "，按你的标记" : `（要保留：--force --keep-pause ${p.clipId}@${mid}）`}`
      : p.keptSec >= length - 0.002 ? "kept" : marked ? `shortened to ${p.keptSec}s, as marked` : `shortened to ${p.keptSec}s (to keep it: --force --keep-pause ${p.clipId}@${mid})`;
    console.log(zh ? `  ${p.clipId} ${p.start.toFixed(2)}–${p.end.toFixed(2)}（${length.toFixed(2)} 秒）：${note}` : `  ${p.clipId} ${p.start.toFixed(2)}–${p.end.toFixed(2)} (${length.toFixed(2)}s): ${note}`);
  }
}

export async function planCommand(manifest: string, opts: { sort?: string; keepPause: string[]; force?: boolean; check?: boolean; plan?: string; lang?: string }): Promise<number | void> {
  const zh = opts.lang === "zh";
  if (opts.check) {
    // The same three answers as export gives: 0 bound, 2 a draft with open gaps, 1 cannot be exported.
    const { report, checked } = await preflightCutPlan(manifest, opts.plan ? planFile(manifest, opts.plan) : undefined);
    printPreflight(report, true, zh);
    if (checked && report.status !== "invalid") console.log(zh ? `${report.plan}：${checked.plan.segments.length} 段，${checked.plan.totalDurationSec.toFixed(1)} 秒。` : `${report.plan}: ${checked.plan.segments.length} segments, ${checked.plan.totalDurationSec.toFixed(1)}s.`);
    return report.exitCode;
  }
  if (opts.plan) throw new Error(zh ? "--plan 只能和 --check 一起用" : "--plan only works with --check");
  if (opts.sort && opts.sort !== "time" && opts.sort !== "filename") throw new Error(zh ? `--sort 只能是 time 或 filename，不能是 "${opts.sort}"` : `--sort must be time or filename, not "${opts.sort}"`);
  const { plan, planPath, backupPath, warnings } = await createCutPlan(manifest, {
    sort: opts.sort as SortMode | undefined,
    keepPauses: opts.keepPause.map((p) => parsePause(p, zh)),
    force: opts.force,
  });
  printPlan(plan, zh);
  console.log();
  for (const w of warnings) console.log(`${zh ? "警告" : "warning"} [${w.code}] ${w.message}`);
  const review = plan.segments.filter((s) => s.review).length;
  console.log(zh ? `${plan.segments.length} 段，${plan.totalDurationSec.toFixed(1)} 秒，${review} 段待核对（标 ? 的）。${planPath}` : `${plan.segments.length} segments, ${plan.totalDurationSec.toFixed(1)}s, ${review} to review (?). ${planPath}`);
  if (backupPath) console.log(zh ? `之前的剪辑表备份在 ${backupPath}` : `The previous plan is in ${backupPath}`);
}
