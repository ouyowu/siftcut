import { resolve } from "node:path";
import { color, manifestDir, type Lang, type ProgressEvent } from "@siftcut/core";

const parseLang = (v?: string): Lang => (v === "zh" ? "zh" : "en");
const collect = (v: string, acc: string[]) => [...acc, v];
export { collect };

function pairs(list: string[], what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of list) {
    const i = s.lastIndexOf("=");
    if (i < 1) throw new Error(`${what} expects name=value, got "${s}"`);
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}

const onProgress = (e: ProgressEvent) => {
  if (e.type === "progress") process.stderr.write(`\r  ${e.stage} ${e.done}/${e.total} ${e.item ?? ""}`.padEnd(70));
  if (e.type === "stage" && e.stage === "done") process.stderr.write("\n");
};

export function colorProfilesCommand(opts: { lang?: string }) {
  const lang = parseLang(opts.lang);
  const tag = { formula: lang === "zh" ? "公式" : "formula", "official-lut": lang === "zh" ? "需官方 LUT" : "needs official LUT", none: "" };
  for (const p of color.INPUT_PROFILES) console.log(`  ${p.id.padEnd(24)} ${p.name[lang]}${tag[p.support] ? `  [${tag[p.support]}]` : ""}`);
  console.log(
    lang === "zh"
      ? "\n[公式]：按厂商公开的公式换算。[需官方 LUT]：厂商没有公开公式，请下载官方 LUT，用 --official-lut 指定。"
      : "\n[formula]: converted from the manufacturer's published math. [needs official LUT]: no published formula; download the manufacturer's LUT and pass it with --official-lut.",
  );
}

export function colorLooksCommand(opts: { lang?: string }) {
  const lang = parseLang(opts.lang);
  for (const l of color.LOOKS) console.log(`  ${l.id.padEnd(15)} ${l.name[lang]}\n  ${"".padEnd(15)} ${l.summary[lang]}`);
}

export async function colorDetectCommand(manifest: string, opts: { look?: string; camera: string[]; clip: string[]; officialLut: string[]; lang?: string; next?: boolean }) {
  const lang = parseLang(opts.lang);
  const officialLuts = Object.fromEntries(Object.entries(pairs(opts.officialLut, "--official-lut")).map(([k, v]) => [k, resolve(v)]));
  const { plan, path } = await color.detectColor(manifest, { look: opts.look, cameraRules: pairs(opts.camera, "--camera"), clipRules: pairs(opts.clip, "--clip"), officialLuts, onProgress });
  const label: Record<string, string> =
    lang === "zh"
      ? { "clip-rule": "手动指定", metadata: "文件元数据", "camera-rule": "按机型规则", default: "按画面推断", unknown: "不确定" }
      : { "clip-rule": "your clip rule", metadata: "file metadata", "camera-rule": "camera rule", default: "looks standard", unknown: "unknown" };
  for (const c of plan.clips) {
    const name = c.profile ? color.getProfile(c.profile).name[lang] : lang === "zh" ? "？需要你指定" : "? needs your choice";
    console.log(lang === "zh" ? `  ${c.relPath.padEnd(28)} ${(c.camera ?? "-").padEnd(16)} ${name}（${label[c.source]}）` : `  ${c.relPath.padEnd(28)} ${(c.camera ?? "-").padEnd(16)} ${name}  (${label[c.source]})`);
  }
  const unknown = plan.clips.filter((c) => !c.profile);
  if (unknown.length) {
    const cams = [...new Set(unknown.map((c) => c.camera).filter(Boolean))];
    console.log(lang === "zh" ? `\n${unknown.length} 条素材的色彩配置不确定，不做转换。请先核对拍摄设置，再把示例中的 <profile> 替换成对应配置。` : `\n${unknown.length} clip(s) with unknown colour profile. No conversion applied. Check the recording settings before replacing <profile> below.`);
    if (cams.length) console.log(`  siftcut color detect ${JSON.stringify(manifest)} --camera "${cams[0]}=<profile>"`);
    console.log(`  siftcut color detect ${JSON.stringify(manifest)} --clip "${unknown[0]!.relPath}=<profile>"`);
    console.log(lang === "zh" ? "  所有可选值：siftcut color profiles --lang zh" : "  All profiles: siftcut color profiles");
  }
  const look = color.getLook(plan.look);
  const looks = color.LOOKS.map((l) => l.id).join(" | ");
  console.log(lang === "zh" ? `\n风格：${look.name.zh}（可用 --look ${looks} 更换）` : `\nLook: ${look.name.en}   (--look ${looks})`);
  console.log(lang === "zh" ? `已保存：${path}` : `Saved: ${path}`);
  if (opts.next !== false) console.log(lang === "zh" ? "下一步：siftcut color apply --lang zh（生成 LUT 和前后对比图）" : "Next: siftcut color apply (LUTs and before/after previews)");
}

export async function colorApplyCommand(manifest: string, opts: { preview: boolean; size?: string; lang?: string }) {
  const lang = parseLang(opts.lang);
  const r = await color.applyColor(manifest, { preview: opts.preview, size: opts.size ? Number(opts.size) : undefined, onProgress });
  const dir = manifestDir(manifest);
  for (const g of r.groups) {
    console.log(`\n${resolve(dir, g.lut)}`);
    for (const c of g.clips) console.log(`  ${c}`);
  }
  for (const s of r.skipped) {
    if (lang !== "zh") console.log(`skipped ${s.clip}: ${s.reason}`);
    else if (s.code === "unknown-profile") console.log(`跳过 ${s.clip}：不知道是哪种色彩配置，请用 siftcut color detect --camera 或 --clip 指定`);
    else {
      const p = color.getProfile(s.profile!);
      console.log(`跳过 ${s.clip}：${p.name.zh} 没有公开公式，需要厂商的官方 LUT（${p.officialLutHint?.zh ?? ""}），下载后在 siftcut color detect 里用 --official-lut "${p.id}=文件路径" 指定`);
    }
  }
  if (r.previews) console.log(`\n${lang === "zh" ? "前后对比图（左原片，右调色后）" : "Before | after previews"}: ${resolve(dir, "color", "preview")}`);
  console.log(
    lang === "zh"
      ? "\n在达芬奇里：把上面每个 LUT 拷进 LUT 文件夹（Project Settings（项目设置）→ Color Management（色彩管理）→ Open LUT Folder（打开 LUT 文件夹），然后点 Update Lists（更新列表）），\n在调色页选中列在它下面的素材，右键 → LUT → 选它。原片不会被改动。"
      : "\nIn DaVinci Resolve: copy each LUT above into the LUT folder (Project Settings → Color Management → Open LUT Folder, then Update Lists),\nselect the clips listed under it on the Color page, right-click → LUT → pick it. Your original files are never changed.",
  );
}

export async function colorLutCommand(opts: { profile: string; look: string; range: string; size: string; out: string; officialLut?: string }) {
  const lut = color.buildLut({
    profileId: opts.profile,
    lookId: opts.look,
    range: opts.range === "full" ? "full" : "legal",
    size: Number(opts.size),
    officialLut: opts.officialLut ? await color.readCube(opts.officialLut) : undefined,
  });
  await color.writeCube(opts.out, lut);
  console.log(`${lut.title} → ${resolve(opts.out)}`);
}

export async function colorCompareCommand(a: string, b: string) {
  const d = color.compareLuts(await color.readCube(a), await color.readCube(b));
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  console.log(`mean difference ${pct(d.mean)}, near-neutral ${pct(d.neutralMean)}, max ${pct(d.max)} (of full scale)`);
  console.log("Under ~1% mean is hard to see; above ~3% compare the previews by eye.");
}

/** What was done to a shot and why (balance.ts writes it in English, parts joined by ", "), in Chinese. */
export function whyZh(why: string): string {
  const said: Record<string, string> = {
    "night: not brightened": "夜景：没有提亮",
    "sunset: colour kept": "日落：颜色保持原样",
    warmer: "调暖",
    cooler: "调冷",
    "colour not judged: too little near grey": "没有判断颜色：画面里接近灰色的部分太少",
    "already close": "已经接近，没有调整",
  };
  return why.split(", ").map((part) => said[part] ?? part.replace(/^([+-]?\d+(?:\.\d+)?) stop$/, "曝光 $1 档")).join("，");
}

export async function colorBalanceCommand(manifest: string, opts: { lang?: string }) {
  const zh = parseLang(opts.lang) === "zh";
  const { balance, path, luts } = await color.balanceColor(manifest, { onProgress });
  process.stderr.write("\n");
  const t = balance.target;
  console.log(zh ? `全片中位数：亮度 ${t.luminance}，红/绿 ${t.red}，蓝/绿 ${t.blue}。每条素材向这组数值靠近一部分：` : `Film medians: luminance ${t.luminance}, red/green ${t.red}, blue/green ${t.blue}. Each shot moves part of the way there:`);
  for (const c of balance.clips) console.log(`  ${c.clipId.padEnd(34)} R ${c.gains[0].toFixed(2)} G ${c.gains[1].toFixed(2)} B ${c.gains[2].toFixed(2)}  ${zh ? whyZh(c.why) : c.why}`);
  console.log(
    zh
      ? `\n${path}\n预览和审片页会自动用上。给剪辑软件（如达芬奇）用的每条素材的 LUT（转换 + 平衡 + 风格）在：${luts[0] ? resolve(luts[0], "..") : "—"}`
      : `\n${path}\nThe preview and review page use it. One LUT per shot for your editor (conversion + balance + look) in ${luts[0] ? resolve(luts[0], "..") : "—"}`,
  );
}
