import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolPaths } from "../tools.ts";
import { ExecError, run } from "../util/exec.ts";
import { isLoopText } from "./hallucination.ts";
import { encodeWavMono16 } from "./wav.ts";

export interface Word {
  text: string;
  start: number; // seconds
  end: number;
  /** The speaker starts the line over here (see repeats.ts). */
  restart?: boolean;
  /** Whether whisper wrote a space before this word. Not in a transcript made before 0.1.10: there nobody knows. */
  spaced?: boolean;
}

interface WhisperJson {
  transcription?: Array<{ offsets?: { from: number; to: number }; text?: string }>;
}

/** Scripts written without spaces between words: each whisper token of them is a word of its own. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
/** Sentence-ending punctuation, Western and full-width. */
export const FINISHED = /[.?!。？！]["')\]”’）」』]*$/;

/** Joins two pieces of text: with a space, except next to a character of a script written without spaces. */
export const joinText = (a: string, b: string) => (!a || !b || (UNSPACED.test(a.at(-1)!) && UNSPACED.test(b[0]!)) || (UNSPACED.test(a.at(-1)!) && /^\p{P}/u.test(b)) ? a + b : `${a} ${b}`);

/** Half-width punctuation, as inside a number, a time or an address: "1,000", "10:30", "https://a.com", "Node.js". */
const HALF_PUNCT = /[!-/:-@[-`{-~]/;
/**
 * Whisper times a number or an address in pieces ("1," and "000元"; "https:" and "//a.com"): where it wrote no space
 * between two of them and half-width punctuation is at the seam, they are one thing and are written as one.
 */
export const oneWritten = (a: string, b: Pick<Word, "text" | "spaced">) =>
  b.spaced === false && !!a && !!b.text && /^[!-~]$/.test(a.at(-1)!) && /^[!-~]/.test(b.text) && (HALF_PUNCT.test(a.at(-1)!) || HALF_PUNCT.test(b.text[0]!));
/** The text of words said one after another: as `joinText` writes it, without the space whisper did not write (see `oneWritten`). */
export const joinWords = (words: readonly Pick<Word, "text" | "spaced">[]) => words.reduce((text, w) => (oneWritten(text, w) ? text + w.text : joinText(text, w.text)), "");

/**
 * Merge whisper's per-token segments into words: tokens without a leading space continue the previous word, except in
 * scripts written without spaces (Chinese, Japanese), where each token is a word and punctuation joins the one before.
 */
export function parseWhisperWords(json: WhisperJson): Word[] {
  const words: Word[] = [];
  for (const seg of json.transcription ?? []) {
    const raw = seg.text ?? "";
    if (!raw.trim() || /^\s*\[[^\]]*\]\s*$/.test(raw) || !seg.offsets) continue; // skip [BLANK_AUDIO] etc.
    const start = seg.offsets.from / 1000;
    const end = seg.offsets.to / 1000;
    const prev = words.at(-1);
    const unspaced = prev && (UNSPACED.test(raw) || UNSPACED.test(prev.text.at(-1)!));
    if (prev && !/^\s/.test(raw) && (!unspaced || /^\p{P}+$/u.test(raw.trim()))) {
      prev.text += raw.trim();
      prev.end = Math.max(prev.end, end);
    } else {
      words.push({ text: raw.trim(), start, end, spaced: /^\s/.test(raw) });
    }
  }
  return dropKnownHallucinations(dropSoundTags(words));
}

/** A tag left open this many words is a cut-off one ("[NON-ENGLISH"): only its first word goes. */
const MAX_TAG_WORDS = 6;

/**
 * Takes out what whisper writes for sounds instead of speech: "(upbeat music)", "[NON-ENGLISH SPEECH]", "♪". Kept, they
 * read as lines, and the same tag twice as a retake (21 lines of an event's footage were dropped that way in the
 * real-footage retest). As subtitle editors' "remove text for hearing impaired" does: text in round or square
 * brackets and music notes. A word left with only punctuation gives a full stop to the word before.
 */
export function dropSoundTags(words: Word[]): Word[] {
  const out: Word[] = [];
  for (let i = 0; i < words.length; i++) {
    let text = words[i]!.text;
    for (;;) {
      const open = text.search(/[([（【]/);
      if (open < 0) break;
      let j = i;
      while (j < words.length && j - i < MAX_TAG_WORDS && !/[)\]）】]/.test(j === i ? text.slice(open) : words[j]!.text)) j++;
      if (j < words.length && j - i < MAX_TAG_WORDS) {
        const close = j === i ? open + text.slice(open).search(/[)\]）】]/) : words[j]!.text.search(/[)\]）】]/);
        text = text.slice(0, open) + (j === i ? text.slice(close + 1) : "");
        if (j > i) {
          keep(text, words[i]!);
          i = j;
          text = words[j]!.text.slice(close + 1);
        }
      } else text = text.slice(0, open);
    }
    keep(text, words[i]!);
  }
  return out;

  function keep(text: string, w: Word) {
    const t = text.replace(/[♩♪♫♬]/g, "").trim();
    if (/[\p{L}\p{N}]/u.test(t)) out.push({ ...w, text: t });
    else if (/[.!?。？！]/.test(t) && out.length && !/[.!?。？！]$/.test(out.at(-1)!.text)) out.at(-1)!.text += t.match(/[.!?。？！]/)![0];
  }
}

/**
 * What whisper writes over music or silence in Chinese, learnt from the subtitles it was trained on (credits of
 * subtitle groups and video channels). Only their distinctive parts, so that a vlogger saying "记得点赞订阅" stays.
 * Heard with large-v3-turbo: "优优独播剧场——YoYo Television Series Exclusive" (a test tone) and "中文字幕志愿者 杨栋梁"
 * (real footage). The others are widely reported by whisper users (not reproduced here).
 */
/** A credit only where a phrase begins with it: someone who says "今天教大家做中文字幕：第一步…" is talking about subtitles. */
const SUBTITLE_CREDIT = /(?:中文)?字幕\s*[:：]/;
const KNOWN_HALLUCINATIONS = [
  /(?:优优独播剧场|中文字幕)?[\s—–-]*yoyo\s*television\s*series\s*exclusive|优优独播剧场/i,
  /(?:字幕由|小编字幕由)?\s*amara\s*\.?\s*org\s*(?:社区提供|社區提供)?/i,
  /请不吝点赞.{0,8}订阅.{0,8}转发.{0,8}打赏支持明镜与点点栏目|明镜与点点栏目/,
  /字幕\s*by\s*\S+/i,
  // Heard in the middle of a Japan travel vlog (REPORT-ZH-TRANSCRIBE): "中文字幕志愿者 杨栋梁".
  /(?:中文)?字幕志愿者[\s:：]*(?:杨栋梁|李宗盛)?/,
  // Japan footage, 2026-12-09 (SERIES-DATA): "中文字幕:CM 李宗盛", "中文字幕:王宏", "明镜需要您的支持 欢迎订阅明镜", "…优优独播".
  SUBTITLE_CREDIT, // the name after it is in the same phrase, which goes whole
  // Over water, 2026-12-26: "中文字幕 李宗盛", "字幕:CM", "作詞・作曲・編曲 初音ミク".
  /中文字幕\s*李宗盛/,
  /作[詞词]\s*・\s*作曲|初音ミク/,
  /明镜需要您的支持|欢迎订阅明镜/,
  /优优独播/,
];

/** Takes out whole runs of words that read as one of KNOWN_HALLUCINATIONS, and phrases that are one unit looped. */
export function dropKnownHallucinations(words: Word[]): Word[] {
  words = words.filter((w) => !isLoopText(w.text));
  if (!words.length) return words;
  const at: number[] = [];
  let text = "";
  words.forEach((w, i) => {
    const t = joinText(text, w.text);
    // The space joinText puts between two pieces belongs to neither: counted with the next word, a credit that
    // begins that word would read as the middle of a phrase.
    for (let k = text.length; k < t.length - w.text.length; k++) at.push(-1);
    for (let k = 0; k < w.text.length; k++) at.push(i);
    text = t;
  });
  const drop = new Set<number>();
  for (const re of KNOWN_HALLUCINATIONS)
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))) {
      if (re === SUBTITLE_CREDIT && m.index > 0 && at[m.index - 1] === at[m.index]) continue;
      for (let k = m.index; k < m.index + m[0].length; k++) if (at[k]! >= 0) drop.add(at[k]!);
    }
  return drop.size ? words.filter((_, i) => !drop.has(i)) : words;
}

/** Group words into sentences on terminal punctuation, long gaps, or where `splitAfter(i)` says so. */
export function groupSentences(
  words: Word[],
  opts: { maxGapSec?: number; splitAfter?: (i: number) => boolean } = {},
): Array<{ text: string; start: number; end: number; words: Word[] }> {
  const maxGap = opts.maxGapSec ?? 0.7;
  const out: Array<{ text: string; start: number; end: number; words: Word[] }> = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    out.push({ text: joinWords(cur), start: cur[0]!.start, end: cur.at(-1)!.end, words: cur });
    cur = [];
  };
  words.forEach((w, i) => {
    cur.push(w);
    const next = words[i + 1];
    const pause = next && (next.start - w.end > maxGap || opts.splitAfter?.(i));
    // "Node." and "js", "3." and "5公斤": whisper timed one name or number in pieces, its dot ends no sentence.
    const dotInside = next && /[A-Za-z\d]\.$/.test(w.text) && /^[a-z\d]/.test(next.text) && oneWritten(w.text, next);
    if ((FINISHED.test(w.text) && !dotInside) || pause) flush();
  });
  flush();
  return out;
}

export interface WhisperOptions {
  modelPath: string;
  language: string; // "en", "auto", "zh", ...
  threads?: number;
  /** Normal backend only. CPU fallback uses four unless the user chose a thread count. */
  defaultThreads?: number;
  /** Names, brands and jargon to bias recognition toward (whisper's initial prompt). */
  vocabulary?: string;
}

/** Languages written without spaces between words. */
export const UNSPACED_LANGUAGES = new Set(["zh", "ja", "yue", "th", "lo", "my", "km", "bo"]);

/** whisper.cpp CLI arguments; exported for tests. */
export function whisperArgs(wavPath: string, outBase: string, o: WhisperOptions): string[] {
  const args = [
    "-m", o.modelPath, "-f", wavPath, "-l", o.language,
    "-t", String(o.threads ?? 4),
    // Spaced languages: one segment per word. Unspaced ones (Chinese): whisper's own segments, a phrase each, as the
    // words. Per token (-ml 1) their times sit on whole seconds and drift a second or more on real footage, so pauses
    // split sentences inside words ("飞大 / 阪", REPORT-ZH-TRANSCRIBE); DTW token times (-dtw, which also needs
    // flash attention off) were right at most pauses but put a phrase's last token into the silence after it.
    ...(UNSPACED_LANGUAGES.has(o.language) ? [] : ["-ml", "1", ...(o.language === "auto" ? [] : ["-sow"])]),
    "-oj", "-of", outBase, "-np",
  ];
  const vocab = o.vocabulary?.trim();
  if (vocab) args.push("--prompt", vocab);
  return args;
}

// Some Mac sessions expose a GPU but ggml aborts while allocating its backend buffer.
const cpuOnly = new Set<string>();
async function invokeWhisper(cmd: string, o: WhisperOptions, args: (options: WhisperOptions) => string[]) {
  const cpu = () => run(cmd, ["-ng", ...args(o)]);
  if (cpuOnly.has(cmd)) return cpu();
  try {
    return await run(cmd, args({ ...o, threads: o.threads ?? o.defaultThreads }));
  } catch (error) {
    if (!(error instanceof ExecError) || !error.result.stderr.includes("GGML_ASSERT(buffer) failed")) throw error;
    const result = await cpu();
    cpuOnly.add(cmd);
    return result;
  }
}

async function readWhisperJson(path: string): Promise<WhisperJson> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error("Whisper produced no readable JSON. Check the model and run siftcut doctor.", { cause: error });
  }
}

/** Run whisper.cpp on a 16 kHz mono WAV and return word-level timings. */
export async function runWhisper(wavPath: string, tools: Pick<ToolPaths, "whisper">, o: WhisperOptions): Promise<Word[]> {
  const dir = await mkdtemp(join(tmpdir(), "siftcut-whisper-"));
  try {
    const base = join(dir, "out");
    await invokeWhisper(tools.whisper, o, (opts) => whisperArgs(wavPath, base, opts));
    return parseWhisperWords(await readWhisperJson(`${base}.json`));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Cuts reach this far into the silence around a part; whisper also needs silence around it and at least a second. */
const PART_MARGIN_SEC = 0.1;
const PART_LEAD_SEC = 0.5;
const PART_TAIL_SEC = 1;

/** Transcribes parts of a clip, each as its own file, so that none of them can borrow words from the others. */
export async function hearParts(
  audio: { samples: Float32Array; sampleRate: number },
  parts: Array<{ start: number; end: number }>,
  tools: Pick<ToolPaths, "whisper">,
  o: WhisperOptions,
): Promise<string[]> {
  if (!parts.length) return [];
  const dir = await mkdtemp(join(tmpdir(), "siftcut-parts-"));
  try {
    const at = (sec: number) => Math.round(sec * audio.sampleRate);
    const bases = parts.map((_, i) => join(dir, `part${i}`));
    for (const [i, p] of parts.entries()) {
      const speech = audio.samples.subarray(Math.max(0, at(p.start - PART_MARGIN_SEC)), at(p.end + PART_MARGIN_SEC));
      const samples = new Float32Array(at(PART_LEAD_SEC) + speech.length + at(PART_TAIL_SEC));
      samples.set(speech, at(PART_LEAD_SEC));
      await writeFile(`${bases[i]}.wav`, encodeWavMono16(samples, audio.sampleRate));
    }
    const files = bases.flatMap((b) => ["-f", `${b}.wav`, "-of", b]);
    const vocab = o.vocabulary?.trim();
    await invokeWhisper(tools.whisper, o, ({ threads }) => ["-m", o.modelPath, ...files, "-l", o.language, "-t", String(threads ?? 4), "-oj", "-np", ...(vocab ? ["--prompt", vocab] : [])]);
    return await Promise.all(
      bases.map(async (b) => {
        const segments = (await readWhisperJson(b + ".json")).transcription ?? [];
        const words = segments.map((s) => ({ text: s.text ?? "", start: 0, end: 0 }));
        return dropKnownHallucinations(dropSoundTags(words)).map((w) => w.text).reduce(joinText, "");
      }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
