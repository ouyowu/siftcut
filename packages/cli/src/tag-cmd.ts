import { existsSync } from "node:fs";
import { progressPrinter } from "./progress.ts";
import { join } from "node:path";
import { CLIP_MODEL, UPRIGHT_MODEL, clock, defaultModelsDir, findShots, labelName, readManifest, tagContent, type ProgressEvent } from "@siftcut/core";

export async function tagCommand(manifest: string, opts: { lang?: string }) {
  const lang = opts.lang === "zh" ? "zh" : "en";
  const onProgress = progressPrinter({ en: "tagging clip", zh: "识别素材" }, lang);
  console.log(lang === "zh" ? "画面标签为 Beta，质量标记为 Experimental。丢弃镜头前请先核对画面；标记不会删除原片。"
    : "Shot tags are Beta. Quality flags are Experimental. Check the picture before discarding a shot.");
  // Each model that is not there yet says so itself when it is downloaded, with its size and how far it is.
  process.stderr.write(lang === "zh" ? "在这台电脑上识别每个镜头的画面内容…\n" : "Tagging what each shot shows, on this computer…\n");
  const { content, path } = await tagContent(manifest, { onProgress });
  onProgress({ type: "stage", stage: "done" });
  let stretches = 0;
  // By file name, as scan and color show the same clips.
  const names = new Map((await readManifest(manifest)).clips.map((c) => [c.id, c.relPath]));
  for (const c of content.clips) {
    const tags = new Map<string, number>();
    for (const f of c.frames) for (const t of f.tags.slice(0, 1)) tags.set(t.id, (tags.get(t.id) ?? 0) + 1);
    const sizes = new Map<string, number>();
    for (const f of c.frames) sizes.set(f.framing.id, (sizes.get(f.framing.id) ?? 0) + 1);
    const main = [...tags, ...sizes].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id]) => labelName(id, lang)).join(lang === "zh" ? "、" : ", ");
    const turned = (c.turned ?? []).map((t) => `${clock(t.start)}–${clock(t.end)} ${lang === "zh" ? `画面没有摆正（需顺时针旋转 ${t.turn}°）` : `not upright (turn ${t.turn}° clockwise)`}`);
    const bad = [...c.unusable.map((u) => `${clock(u.start)}–${clock(u.end)} ${labelName(u.why, lang)}`), ...turned].join(lang === "zh" ? "；" : "; ");
    stretches += c.unusable.length + turned.length;
    console.log(`${(names.get(c.clipId) ?? c.clipId).padEnd(34)} ${main}${bad ? `   ⚠ ${bad}` : ""}`);
  }
  console.log(
    lang === "zh"
      ? `\n${content.clips.length} 条素材，标出 ${stretches} 段可能不能用的画面（误触、失焦、过暗、画面没有摆正等），只做了标记，没有删除原片。\n${path}`
      : `\n${content.clips.length} clips; ${stretches} stretches look unusable (misfire, out of focus, too dark, not upright…): marked only, nothing removed. ${path}`,
  );
}

export async function findCommand(manifest: string, query: string, opts: { limit?: string; lang?: string }) {
  const found = await findShots(manifest, query, { limit: Number(opts.limit ?? 10) });
  console.log(opts.lang === "zh"
    ? "相似度（越高越接近，非概率）  片段编号  片内时间（分:秒）"
    : "Similarity (higher is closer, not a probability)  Clip ID  Time in clip (min:sec)");
  for (const f of found) console.log(`${f.score.toFixed(3)}  ${f.clipId.padEnd(34)} ${clock(f.time)}`);
}
