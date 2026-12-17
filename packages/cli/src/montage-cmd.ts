import { createMontage, type EditParams } from "@siftcut/core";

export async function montageCommand(manifest: string, opts: { length?: string; aspect?: string; force?: boolean; lang?: string; next?: boolean }) {
  const zh = opts.lang === "zh";
  const aspect = opts.aspect as EditParams["aspect"] | undefined;
  if (aspect && !["16:9", "9:16", "1:1"].includes(aspect)) throw new Error("--aspect must be 16:9, 9:16 or 1:1");
  const { plan, planPath, backupPath, warnings, shots } = await createMontage(manifest, { length: opts.length ? Number(opts.length) : undefined, aspect, force: opts.force, log: (s) => console.error(s) });
  for (const w of warnings) console.error(`! ${w}`);
  const clips = new Set(plan.segments.map((s) => s.clipId)).size;
  console.log(
    zh
      ? `${plan.segments.length} 个镜头，来自 ${clips} 个片段（可用镜头共 ${shots} 个），${plan.totalDurationSec.toFixed(1)} 秒，按 ${plan.music!.length} 首歌的拍子切（${plan.music!.map((m) => `${m.bpm} BPM`).join("、")}）。${plan.chapters ? `分 ${plan.chapters.length} 章。` : ""}`
      : `${plan.segments.length} shots from ${clips} clips (of ${shots} usable shots), ${plan.totalDurationSec.toFixed(1)} s, cut on the beats of ${plan.music!.length} song${plan.music!.length === 1 ? "" : "s"} (${plan.music!.map((m) => `${m.bpm} BPM`).join(", ")}).${plan.chapters ? ` ${plan.chapters.length} chapters.` : ""}`,
  );
  if (backupPath) console.log(zh ? `旧的剪辑表备份在 ${backupPath}` : `The previous plan is backed up as ${backupPath}`);
  if (opts.next === false) console.log(zh ? `已写入 ${planPath}` : `Written to ${planPath}`);
  else console.log(zh ? `已写入 ${planPath}。下一步：siftcut export` : `Written to ${planPath}. Next: siftcut export`);
}
