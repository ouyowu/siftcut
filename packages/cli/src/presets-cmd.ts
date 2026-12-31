import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  briefVocabulary,
  BUILTIN_PRESETS,
  IncompleteBriefError,
  createEditBrief,
  footageSignals,
  getPreset,
  manifestDir,
  measureFilmPacing,
  pacingFromFilm,
  PACING_TABLE,
  readManifest,
  readTranscript,
  suggestPresets,
  writeEditBrief,
  type Answers,
  type FilmPacing,
  type FilmRhythm,
  type Lang,
  type Localized,
  type Preset,
  type PresetField,
  type Transcript,
} from "@siftcut/core";

/** What `--like` measured of a film's cutting, in one line. */
export function rhythmLine(r: FilmRhythm, zh: boolean): string {
  const { p25, median, p75 } = r.shotSec;
  const beats = r.beats;
  const pct = (x: number) => `${Math.round(100 * x)}%`;
  return zh
    ? `${r.shots} 个镜头，一半镜头的时长在 ${p25}–${p75} 秒之间，中位数 ${median} 秒；叠化至少 ${r.dissolves} 处${beats ? `；${pct(beats.onBeat)} 的切点踩在拍点上（随机也会有 ${pct(beats.chance)}）${beats.cutToMusic ? `，是卡拍剪的，每个镜头约 ${beats.perShot} 拍` : "，看不出是卡拍剪的"}` : ""}`
    : `${r.shots} shots, half of them ${p25}–${p75} s, median ${median} s; at least ${r.dissolves} dissolves${beats ? `; ${pct(beats.onBeat)} of the cuts on a beat (chance: ${pct(beats.chance)})${beats.cutToMusic ? `, so it is cut to its music, about ${beats.perShot} beats a shot` : ", so not clearly cut to its music"}` : ""}`;
}

const CATEGORY: Record<Preset["category"], Localized> = {
  "talking-head": { en: "Talking head", zh: "口播类" },
  "short-form": { en: "Short form", zh: "短视频" },
  vlog: { en: "Vlog & events", zh: "Vlog 与活动记录" },
  prep: { en: "Prep", zh: "素材整理" },
};

const T = {
  required: { en: "required", zh: "必填" },
  optional: { en: "optional", zh: "选填" },
  partial: { en: "partly automatic", zh: "部分自动" },
  fields: { en: "What you fill in", zh: "需要填写" },
  prompt: { en: "Director prompt template", zh: "给 AI 的剪辑指令模板" },
  footage: { en: "Your footage", zh: "你的素材" },
  suggested: { en: "Suggested types (best match first)", zh: "推荐的类型（最匹配的在前）" },
  pick: { en: "Pick a type", zh: "选择类型" },
  saved: { en: "Saved", zh: "已保存" },
  vocabulary: {
    en: "If whisper gets these names wrong, transcribe with",
    zh: "如果转写把这些名字写错了，可以带上词表重新转写",
  },
  multiline: { en: "one per line, empty line to finish", zh: "一行一条，空行结束" },
  defaultIs: { en: "default", zh: "默认" },
};

/** Pad to a terminal width where CJK characters take two columns. */
const padWide = (s: string, width: number) => s + " ".repeat(Math.max(1, width - [...s].reduce((w, ch) => w + (/[\u1100-\uffff]/.test(ch) ? 2 : 1), 0)));

const parseLang = (v?: string): Lang => (v === "zh" ? "zh" : "en");

export function presetsCommand(id: string | undefined, opts: { lang?: string }) {
  const lang = parseLang(opts.lang);
  if (!id) {
    for (const cat of Object.keys(CATEGORY) as Preset["category"][]) {
      console.log(`\n${CATEGORY[cat][lang]}`);
      for (const p of BUILTIN_PRESETS.filter((x) => x.category === cat)) {
        const tag = p.availability === "partial" ? `  [${T.partial[lang]}]` : "";
        console.log(`  ${p.id.padEnd(14)} ${p.name[lang]}${tag}`);
        console.log(`  ${"".padEnd(14)} ${p.summary[lang]}`);
      }
    }
    console.log(lang === "zh" ? "\n查看详情：siftcut presets <id> --lang zh" : "\nDetails: siftcut presets <id>");
    return;
  }
  const p = getPreset(id);
  console.log(`${p.name[lang]}  (${p.id})\n${p.summary[lang]}\n`);
  console.log(`${p.goodFor[lang]}`);
  if (p.availabilityNote) console.log(`\n[${T.partial[lang]}] ${p.availabilityNote[lang]}`);
  console.log(`\n${T.fields[lang]}${lang === "zh" ? "：" : ":"}`);
  for (const f of p.fields) {
    const req = f.required ? T.required[lang] : T.optional[lang];
    const opts = f.options ? `: ${f.options.map((o) => (o.value === f.default ? `${o.value}*` : o.value)).join(" | ")}` : "";
    console.log(`  ${f.key.padEnd(13)} ${f.label[lang]} (${req})${opts}`);
  }
  console.log(`\n${T.prompt[lang]}:\n\n${p.prompt}`);
}

async function loadTranscripts(manifestPath: string, clips: { id: string; transcript: string | null }[]) {
  const out = new Map<string, Transcript>();
  for (const c of clips) {
    if (!c.transcript) continue;
    try {
      out.set(c.id, await readTranscript(join(manifestDir(manifestPath), c.transcript)));
    } catch {
      // A missing or stale transcript only makes the suggestion less precise.
    }
  }
  return out;
}

/**
 * Line-based prompter. readline's question() drops lines that arrive before it is called (pasted
 * multi-line answers, piped input), so every line is queued and handed out in order.
 */
class Prompter {
  private lines: string[] = [];
  private waiting: ((l: string | null) => void) | null = null;
  private closed = false;
  private rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });

  constructor() {
    this.rl.on("line", (l) => (this.waiting ? this.take(l) : this.lines.push(l)));
    this.rl.on("close", () => {
      this.closed = true;
      this.take(null);
    });
  }

  private take(l: string | null) {
    const w = this.waiting;
    this.waiting = null;
    w?.(l);
  }

  /** Resolves with the next line, or throws when input ends before an answer. */
  async question(prompt: string): Promise<string> {
    process.stdout.write(prompt);
    const queued = this.lines.shift();
    const line = queued !== undefined ? queued : this.closed ? null : await new Promise<string | null>((r) => (this.waiting = r));
    if (line === null) throw new InputEnded();
    if (!process.stdin.isTTY) process.stdout.write(`${line}\n`);
    return line;
  }

  close() {
    this.rl.close();
  }
}

class InputEnded extends Error {
  constructor() {
    super("input ended before all questions were answered");
  }
}

async function askField(rl: Prompter, f: PresetField, lang: Lang): Promise<string> {
  const req = f.required ? T.required[lang] : T.optional[lang];
  console.log(`\n${f.label[lang]} (${req})`);
  if (f.help) console.log(`  ${f.help[lang]}`);
  if (f.placeholder) console.log(`  ${f.placeholder[lang]}`);
  for (;;) {
    let v: string;
    if (f.options) {
      f.options.forEach((o, i) => console.log(`  ${i + 1}. ${o.label[lang]}${o.value === f.default ? `  (${T.defaultIs[lang]})` : ""}`));
      const a = (await rl.question("> ")).trim();
      const n = Number(a);
      v = Number.isInteger(n) && n >= 1 && n <= f.options.length ? f.options[n - 1]!.value : a;
      if (v && !f.options.some((o) => o.value === v)) {
        console.log(lang === "zh" ? "  请输入列表里的编号。" : "  Enter one of the numbers above.");
        continue;
      }
    } else if (f.type === "longtext") {
      console.log(`  (${T.multiline[lang]})`);
      const lines: string[] = [];
      for (;;) {
        const l = (await rl.question("> ")).trim();
        if (!l) break;
        lines.push(l);
      }
      v = lines.join("\n");
    } else {
      v = (await rl.question("> ")).trim();
    }
    if (v || !f.required) return v;
    console.log(lang === "zh" ? "  这一项必填。按 Ctrl+C 退出。" : "  This one is required. Press Ctrl+C to quit.");
  }
}

function parseSets(sets: string[]): Answers {
  const out: Answers = {};
  for (const s of sets) {
    const i = s.indexOf("=");
    if (i < 1) throw new Error(`--set expects key=value, got "${s}"`);
    out[s.slice(0, i)] = s.slice(i + 1).replace(/\\n/g, "\n");
  }
  return out;
}

export async function briefCommand(manifestPath: string, opts: { preset?: string; set: string[]; lang?: string; print?: boolean; yes?: boolean; next?: boolean; like?: string }) {
  const lang = parseLang(opts.lang);
  const manifest = await readManifest(manifestPath);
  const answers = parseSets(opts.set);
  let like: FilmPacing | undefined;
  if (opts.like) {
    console.log(lang === "zh" ? `正在测量参考成片的节奏：${opts.like}` : `Measuring the pacing of ${opts.like}`);
    like = await measureFilmPacing(resolve(opts.like), { tmpDir: manifestDir(manifestPath), log: (l) => console.error(l) });
    const zh = lang === "zh";
    const pause = like.pauses
      ? zh ? `停顿一般 ${like.pauses.medianSec} 秒，最长约 ${like.pauses.p90Sec} 秒（量了 ${like.pauses.count} 处）` : `pauses ${like.pauses.medianSec}s typical, up to ${like.pauses.p90Sec}s (${like.pauses.count} measured)`
      : zh ? "停顿：量不出" : "pauses: not measurable";
    const shot = like.shots ? (zh ? `画面每 ${like.shots.medianSec} 秒换一次` : `picture changes every ${like.shots.medianSec}s`) : zh ? "镜头：量不出" : "shots: not measurable";
    console.log(`  ${pause} · ${shot}`);
    if (like.rhythm) console.log(`  ${rhythmLine(like.rhythm, lang === "zh")}`);
    for (const n of like.notes) console.log(`  ${n}`);
  }
  const filmPacing = like && pacingFromFilm(like, PACING_TABLE);
  const interactive = Boolean(process.stdin.isTTY) && !opts.yes;
  const rl = interactive ? new Prompter() : null;

  try {
    let presetId = opts.preset;
    if (!presetId) {
      const { signals, ranked, notes } = suggestPresets(footageSignals(manifest, await loadTranscripts(manifestPath, manifest.clips)));
      const pct = (x: number) => `${Math.round(x * 100)}%`;
      console.log(lang === "zh"
        ? `${T.footage.zh}：${signals.clips} 条素材，${(signals.totalSec / 60).toFixed(1)} 分钟，有人说话的部分占 ${pct(signals.speechRatio)}${signals.portrait ? "，竖屏" : ""}`
        : `${T.footage.en}: ${signals.clips} clips, ${(signals.totalSec / 60).toFixed(1)} min, speech ${pct(signals.speechRatio)}${signals.portrait ? ", vertical" : ""}`);
      console.log(`\n${T.suggested[lang]}:`);
      ranked.forEach((r, i) => {
        const p = getPreset(r.presetId);
        const why = r.reasons.length ? ` — ${r.reasons.map((x) => x[lang]).join(lang === "zh" ? "、" : ", ")}` : "";
        console.log(`  ${String(i + 1).padStart(2)}. ${padWide(p.name[lang], 36)}${pct(r.score).padStart(4)}${why}`);
      });
      for (const n of notes) console.log(`\n  ${n[lang]}`);
      if (!rl) {
        const suggested = getPreset(ranked[0]!.presetId);
        const required = suggested.fields.filter((f) => f.required).map((f) => `--set ${f.key}="<${f.options?.map((o) => o.value).join("|") ?? "value"}>"`).join(" ");
        console.error(lang === "zh"
          ? `\n非交互模式需要 --preset；简报未改动。推荐 ${suggested.id}（siftcut presets --lang zh 列出全部）。把每个 <…> 换成实际内容后运行：\nsiftcut brief ${JSON.stringify(manifestPath)} --preset ${suggested.id} ${required} --yes --lang zh`
          : `\n--preset is required when not running interactively. Brief unchanged. Recommended preset: ${suggested.id} (siftcut presets lists them all). Replace each <…>, then run:\nsiftcut brief ${JSON.stringify(manifestPath)} --preset ${suggested.id} ${required} --yes`);
        process.exitCode = 1;
        return;
      }
      const a = (await rl.question(`\n${T.pick[lang]} [1]: `)).trim() || "1";
      const n = Number(a);
      presetId = Number.isInteger(n) && n >= 1 && n <= ranked.length ? ranked[n - 1]!.presetId : a;
    }
    const preset = getPreset(presetId);
    if (rl) {
      console.log(`\n${preset.name[lang]} — ${preset.summary[lang]}`);
      if (preset.availabilityNote) console.log(`[${T.partial[lang]}] ${preset.availabilityNote[lang]}`);
      for (const f of preset.fields) {
        if (filmPacing && f.bindsTo === "pacing") continue; // measured from the film
        if (answers[f.key] === undefined) answers[f.key] = await askField(rl, f, lang);
      }
    }

    let brief;
    try {
      brief = createEditBrief(preset.id, answers, { like });
    } catch (e) {
      if (!(e instanceof IncompleteBriefError)) throw e;
      for (const p of e.problems) console.error(p);
      for (const f of e.missing) console.error(lang === "zh" ? `缺少 ${f.key}：${f.label.zh}（--set ${f.key}=${f.options ? f.options[0]!.value : "..."}）` : `missing ${f.key}: ${f.label.en}  (--set ${f.key}=${f.options ? f.options[0]!.value : "..."})`);
      process.exitCode = 1;
      return;
    }
    const out = await writeEditBrief(manifestPath, brief);
    const p = brief.params;
    const len = p.targetDurationSec === null ? "auto" : `${p.targetDurationSec}s`;
    console.log(`\n${T.saved[lang]}${lang === "zh" ? "：" : ": "}${out}`);
    console.log(lang === "zh"
      ? `  类型 ${brief.presetId} · 节奏 ${p.pacing}${filmPacing ? `（取自你的成片：停顿最长 ${p.maxPauseSec} 秒）` : ""} · 时长 ${p.targetDurationSec === null ? "自动" : `${p.targetDurationSec} 秒`} · ${p.aspect} · 顺序 ${p.order}`
      : `  preset ${brief.presetId} · pacing ${p.pacing}${filmPacing ? ` (from your film: pauses up to ${p.maxPauseSec}s)` : ""} · length ${len} · ${p.aspect} · order ${p.order}`);
    if (opts.print) console.log(`\n${brief.prompt}`);
    const names = briefVocabulary(brief);
    if (names) console.log(lang === "zh" ? `  ${T.vocabulary.zh}：siftcut transcribe <素材文件夹> --vocab ${JSON.stringify(names)}` : `  ${T.vocabulary.en}: siftcut transcribe <footage folder> --vocab ${JSON.stringify(names)}`);
    if (opts.next !== false) {
      const file = JSON.stringify(manifestPath);
      console.log(lang === "zh" ? `先运行 siftcut transcribe ${file} --lang zh（素材里说中文再加 -l zh），再运行 siftcut plan ${file} --lang zh 或让 AI 导演剪辑。`
        : `Run siftcut transcribe ${file}, then siftcut plan ${file} or ask your AI director to cut it.`);
    }
  } catch (e) {
    if (!(e instanceof InputEnded)) throw e;
    console.error(`\n${e.message}; nothing was saved.`);
    process.exitCode = 1;
  } finally {
    rl?.close();
  }
}
