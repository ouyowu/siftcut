import { existsSync } from "node:fs";
import { join } from "node:path";
import { CLIP_MODEL, UPRIGHT_MODEL, clock, defaultModelsDir, findShots, labelName, tagContent, type ProgressEvent } from "@siftcut/core";

export async function tagCommand(manifest: string, opts: { lang?: string }) {
  const lang = opts.lang === "zh" ? "zh" : "en";
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress") process.stderr.write(`\r  ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
  };
  const first = !existsSync(join(defaultModelsDir(), "transformers", CLIP_MODEL)) || !existsSync(join(defaultModelsDir(), UPRIGHT_MODEL.file));
  process.stderr.write(lang === "zh" ? `本地识别画面内容${first ? "（先下载模型，最多约 230 MB，只下载一次，没有进度条）" : ""}…\n` : `Tagging what each shot shows, on this computer${first ? " (first downloading models, up to ~230 MB, once; no progress is shown)" : ""}…\n`);
  const { content, path } = await tagContent(manifest, { onProgress });
  process.stderr.write("\n");
  let stretches = 0;
  for (const c of content.clips) {
    const tags = new Map<string, number>();
    for (const f of c.frames) for (const t of f.tags.slice(0, 1)) tags.set(t.id, (tags.get(t.id) ?? 0) + 1);
    const sizes = new Map<string, number>();
    for (const f of c.frames) sizes.set(f.framing.id, (sizes.get(f.framing.id) ?? 0) + 1);
    const main = [...tags, ...sizes].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id]) => labelName(id, lang)).join(", ");
    const turned = (c.turned ?? []).map((t) => `${clock(t.start)}–${clock(t.end)} ${lang === "zh" ? `画面没正过来（要顺时针转 ${t.turn}°）` : `not upright (turn ${t.turn}° clockwise)`}`);
    const bad = [...c.unusable.map((u) => `${clock(u.start)}–${clock(u.end)} ${labelName(u.why, lang)}`), ...turned].join("; ");
    stretches += c.unusable.length + turned.length;
    console.log(`${c.clipId.padEnd(34)} ${main}${bad ? `   ⚠ ${bad}` : ""}`);
  }
  console.log(
    lang === "zh"
      ? `\n${content.clips.length} 个片段，${stretches} 段可能不能用（误拍、失焦、太暗、横躺或倒着……）只做了标记，没有删除。${path}`
      : `\n${content.clips.length} clips; ${stretches} stretches look unusable (misfire, out of focus, too dark, not upright…): marked only, nothing removed. ${path}`,
  );
}

export async function findCommand(manifest: string, query: string, opts: { limit?: string }) {
  const found = await findShots(manifest, query, { limit: Number(opts.limit ?? 10) });
  for (const f of found) console.log(`${f.score.toFixed(3)}  ${f.clipId.padEnd(34)} ${clock(f.time)}`);
}
