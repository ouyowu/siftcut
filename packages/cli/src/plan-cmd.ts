import { planFile } from "./export-cmd.ts";
import { basename } from "node:path";
import { CUT_PLAN_FILE, checkCutPlan, createCutPlan, type CutPlan, type KeepPause, type SortMode } from "@siftcut/core";

function parsePause(arg: string): KeepPause {
  const m = /^(.+)@(\d+(?:\.\d+)?)(?:=(\d+(?:\.\d+)?))?$/.exec(arg);
  if (!m) throw new Error(`--keep-pause expects <clip>@<seconds>[=<seconds to keep>], for example IMG_1403@6.5 or IMG_1403@6.5=1.2; got "${arg}"`);
  return { clipId: m[1]!, time: Number(m[2]), ...(m[3] && { keepSec: Number(m[3]) }) };
}

function printPlan(plan: CutPlan) {
  plan.segments.forEach((s, i) => {
    const what = s.sentenceIds.join(",") || "whole clip";
    const takes = s.alternatives.length ? `  (+${s.alternatives.length} other take${s.alternatives.length > 1 ? "s" : ""})` : "";
    console.log(`${String(i + 1).padStart(4)} ${s.review ? "?" : " "} ${s.start.toFixed(2).padStart(7)}–${s.end.toFixed(2).padEnd(7)} ${s.clipId} ${what}${takes}\n         ${s.confidence.toFixed(2)}  ${s.reason}`);
  });
  if (plan.dropped.length) console.log("\nDropped:");
  for (const d of plan.dropped) console.log(`  ${d.clipId} ${d.sentenceIds.join(",") || "whole clip"}: ${d.reason}`);
  if (plan.pauses.length) console.log(`\nPauses longer than ${plan.params.maxPauseSec}s:`);
  for (const p of plan.pauses) {
    const length = p.end - p.start;
    const marked = plan.keepPauses.some((k) => k.clipId === p.clipId && k.time >= p.start && k.time <= p.end);
    const note = p.keptSec >= length - 0.002 ? "kept" : marked ? `shortened to ${p.keptSec}s, as marked` : `shortened to ${p.keptSec}s (to keep it: --force --keep-pause ${p.clipId}@${((p.start + p.end) / 2).toFixed(1)})`;
    console.log(`  ${p.clipId} ${p.start.toFixed(2)}–${p.end.toFixed(2)} (${length.toFixed(2)}s): ${note}`);
  }
}

export async function planCommand(manifest: string, opts: { sort?: string; keepPause: string[]; force?: boolean; check?: boolean; plan?: string }) {
  if (opts.check) {
    const { plan, problems } = await checkCutPlan(manifest, opts.plan && planFile(manifest, opts.plan));
    const name = basename(opts.plan ?? CUT_PLAN_FILE);
    for (const p of problems) console.log(`${p.at}: ${p.message}  [${p.code}]`);
    console.log(problems.length ? `\n${problems.length} problem${problems.length > 1 ? "s" : ""} in ${name}.` : `${name} is valid (${plan.segments.length} segments, ${plan.totalDurationSec.toFixed(1)}s).`);
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (opts.plan) throw new Error("--plan only works with --check");
  if (opts.sort && opts.sort !== "time" && opts.sort !== "filename") throw new Error(`--sort must be time or filename, not "${opts.sort}"`);
  const { plan, planPath, backupPath, warnings } = await createCutPlan(manifest, {
    sort: opts.sort as SortMode | undefined,
    keepPauses: opts.keepPause.map(parsePause),
    force: opts.force,
  });
  printPlan(plan);
  console.log();
  for (const w of warnings) console.log(`warning [${w.code}] ${w.message}`);
  console.log(`${plan.segments.length} segments, ${plan.totalDurationSec.toFixed(1)}s, ${plan.segments.filter((s) => s.review).length} to review (?). ${planPath}`);
  if (backupPath) console.log(`The previous plan is in ${backupPath}`);
}
