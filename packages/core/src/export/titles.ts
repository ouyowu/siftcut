import type { CaptionStyle, CutPlan, Title } from "../plan/schema.ts";
import { matchLetters, phrasesOf } from "../plan/words.ts";
import { framesToSeconds, fromSecondsFloat, secondsToFrames, toNumber, toString } from "../time/rational.ts";
import type { Transcript } from "../transcribe/schema.ts";
import type { ExportMedia, Piece, Timeline, TimelineCaption } from "./timeline.ts";

/** Rendered titles (clips with alpha) are looked for here, in the work folder, under the names titles.json gives. */
export const TITLES_DIR = "titles";
/** How long a title stays up, in seconds. */
export const TITLE_SEC: Record<Title["kind"], number> = { place: 3, emphasis: 2, reaction: 4 };

const HAN = /\p{Script=Han}/u;
const WORDS = new Intl.Segmenter("zh", { granularity: "word" });
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const sec = (frames: bigint, t: Pick<Timeline, "fps">) => toNumber(framesToSeconds(frames, t.fps));

/**
 * Where a stretch of a clip (seconds in the file) is heard in the cut, in timeline seconds: from its first moment in a
 * piece with the clip's own sound to its last, over the pieces that follow each other there (a line cut at its pauses).
 */
export function heardAt(t: Timeline, clipId: string, start: number, end: number, within: readonly [number, number] = [-Infinity, Infinity]): [number, number] | null {
  let span: [number, number] | null = null;
  for (const p of t.pieces) {
    // A stretch the cut plays twice (in its opening and again later) is looked for `within` one telling, in the cut's seconds.
    if (sec(p.offset + p.duration, t) <= within[0]) continue;
    if (sec(p.offset, t) >= within[1]) break;
    const from = sec(p.sourceFrame, { fps: p.media.fps });
    const to = from + sec(p.duration, t);
    const hit = p.media.clipId === clipId && p.speech && p.media.audioChannels > 0 && to > start && from < end;
    if (!hit) {
      if (span) break;
      continue;
    }
    const at = sec(p.offset, t);
    span = [span?.[0] ?? at + Math.max(0, start - from), at + Math.min(end, to) - from];
  }
  return span;
}

/** On screen, a Latin letter, digit or space is about half as wide as a Chinese character. */
const width = (s: string) => [...s].reduce((n, c) => n + (CJK.test(c) || /[^\x00-\x7f]/.test(c) ? 1 : 0.5), 0);

/** Words into as few lines of at most `max` as they fit, as even as they can be, each break between words. */
function balance(words: string[], max: number): string[] {
  const total = width(words.join("").trimEnd());
  if (total <= max || words.length < 2) return [words.join("").trimStart()].filter((l) => l.trim());
  const target = total / Math.ceil(total / max);
  // Chinese line-start rule (kinsoku): a line does not open with a particle or suffix (EP2: "看到|的", "全收集|嗎",
  // "涼涼|啊"). Such a break costs as much as being 4 characters off even.
  const particle = (w: string | undefined) => !!w && /^[的了吗嗎啊吧呢呀哦喔嘛们們着著过過地得]/.test(w);
  // Nor does it end with a word that only leans on the next one ("不是AI很 | 厉害", "测试没 | 抓到"): whisper can write
  // half a minute of Mandarin as one piece, without punctuation or the times of its pauses, and only the length is left.
  const leans = (w: string) => /^(?:很|太|更|最|没|沒|不|别|別|要|会|會|能|也|都|就|还|還|又|再|才|把|被|跟|和|对|對|从|從|在|是|第)$/.test(w.trim());
  let [acc, best, bestCost] = [0, 1, Infinity];
  for (let i = 1; i < words.length; i++) {
    acc += width(words[i - 1]!);
    if (acc > max) break;
    const cost = Math.abs(acc - target) + (particle(words[i]) ? 4 : 0) + (leans(words[i - 1]!) ? 4 : 0);
    if (cost < bestCost) [best, bestCost] = [i, cost];
  }
  return [words.slice(0, best).join("").trimStart(), ...balance(words.slice(best), max)].filter((l) => l.trim());
}

/**
 * A subtitle's text in lines short enough to read: 16 Chinese characters wide (Latin letters count half), 42 characters
 * otherwise. Chinese breaks only between words (ICU's word dictionary, Intl.Segmenter: "Lululemon", "70", "机场" stay
 * whole; EP1 v3 had "par / ty time", "70元人 / 民币"), first at punctuation, the lines of a stretch about even.
 */
export function subtitleLines(text: string, names: ReadonlySet<string> = new Set()): string[] {
  if (!CJK.test(text)) return wrapWords(text.replaceAll(PHRASE_EDGE, ""));
  // A stretch ends at punctuation, at a space between two Chinese characters (a director's corrected text marks its phrases that way) or where the
  // speaker's phrase ended (PHRASE_EDGE, from the transcript): turbo writes spoken Mandarin without any punctuation,
  // and lines evened out by length alone broke inside phrases ("他們因為人 / 太多了").
  const parts = text
    .replaceAll(EDGE_IN_ONE, "")
    // Not at the comma of 1,000 or the dot of 3.5, Node.js and example.com: cut there, the end of a line lost it ("1 | 000元").
    .split(/(?<=[，。！？；、!?;\u200b])|(?<=,)(?!(?<=\d,)\d)|(?<=\.)(?!(?<=[A-Za-z\d]\.)[a-z\d])|(?<=[：:])(?!\d)|(?<=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]\s+)(?=[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af])/)
    .map((part) => part.replaceAll(PHRASE_EDGE, ""))
    // A space after punctuation ("OK, let's go") begins the next stretch, where it would be trimmed: it ends this one.
    .reduce<string[]>((all, part) => (all.length && /^\s/.test(part) ? [...all.slice(0, -1), `${all.at(-1)!.trimEnd()} `, part.trimStart()] : [...all, part]), [])
    .filter(Boolean)
    .map((part) => wordsOf(part, names).flatMap((w) => (width(w) > 16 ? Array.from({ length: Math.ceil(w.length / 16) }, (_, i) => w.slice(i * 16, (i + 1) * 16)) : [w])));
  // Lines of a stretch are balanced; short stretches share a line.
  const lines: string[] = [];
  for (const line of parts.flatMap((p) => balance(p, 16))) {
    const last = lines.at(-1);
    if (last !== undefined && width(joinLines(last, line)) <= 16) lines[lines.length - 1] = joinLines(last, line);
    else lines.push(line);
  }
  // Chinese subtitles leave off commas and full stops at a line's end.
  return lines.map((l) => l.trim().replace(/[，。、；,;.]+$/, "")).filter(Boolean);
}

/** The words of a text by ICU's dictionary, never cut inside one of the names or a time (10:30). */
function wordsOf(text: string, names: ReadonlySet<string>): string[] {
  const inside = new Set<number>();
  for (const name of names) {
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) for (let i = 1; i < name.length; i++) inside.add(at + i);
  }
  for (const { index } of text.matchAll(/(?<=\d)[:：](?=\d)/g)) inside.add(index).add(index + 1);
  const words: string[] = [];
  for (const { segment, index } of WORDS.segment(text)) {
    if (inside.has(index)) words[words.length - 1] += segment;
    else words.push(segment);
  }
  return words;
}

/**
 * Names the dictionary cuts in two, found in the film's own words ("海岛浪 | 中岛": it does not know 浪中岛, and cuts it
 * differently from line to line). The usual way to find new Chinese words, by characters: 2 to 4 of them, said three
 * times or more, that hold together (however they are split, one part hardly ever stands without the other) and stand
 * freely (different neighbours on both sides, so a piece of a name or of a repeated phrase is none).
 */
export function splitNames(texts: readonly string[]): Set<string> {
  const seen = new Map<string, { n: number; before: Set<string>; after: Set<string> }>();
  texts.forEach((text, line) => {
    const said = text.replaceAll(PHRASE_EDGE, "");
    for (let i = 0; i < said.length; i++) {
      for (let k = 1; k <= 4 && i + k <= said.length && HAN.test(said[i + k - 1]!); k++) {
        const w = said.slice(i, i + k);
        const s = seen.get(w) ?? { n: 0, before: new Set(), after: new Set() };
        seen.set(w, s);
        s.n++;
        s.before.add(said[i - 1] ?? `start ${line}`);
        s.after.add(said[i + k] ?? `end ${line}`);
      }
    }
  });
  const count = (w: string) => seen.get(w)!.n;
  return new Set(
    [...seen]
      .filter(([w, s]) => w.length > 1 && s.n >= 3 && s.before.size > 1 && s.after.size > 1)
      .filter(([w, s]) => [...w].slice(1).every((_, i) => s.n >= 0.9 * Math.min(count(w.slice(0, i + 1)), count(w.slice(i + 1)))))
      .map(([w]) => w),
  );
}

/** Marks where a phrase of the speaker ended, in text handed to subtitleLines; never shown. */
export const PHRASE_EDGE = "\u200b";
/** The end of a phrase inside a number or a dotted name ("1,\u200b000", "Node.\u200bjs"): no place to end a line. */
const EDGE_IN_ONE = /(?<=\d,|[A-Za-z\d]\.)\u200b(?=\d)|(?<=[A-Za-z\d]\.)\u200b(?=[a-z])/g;
/** Chinese, Japanese and Thai, and full-width punctuation: written without spaces. */
const UNSPACED = /[\u3000-\u9fff\uff00-\uffef\p{Script=Thai}]/u;
/**
 * The speaker's phrases as one text, each phrase's end marked, with a space between two of them:
 * - never beside a script written without spaces;
 * - where whisper wrote one ("OK," and " let's go");
 * - where it wrote none, only between two letters or digits ("原价89" and "59马币" are two prices): after punctuation
 *   the pieces are one number, time or address, which whisper times in pieces ("1," "000"; "10:" "30"; "https:" "//a.com");
 * - in a transcript made before 0.1.10, which does not say: as those versions wrote it. Everywhere in a text without
 *   Chinese or Japanese; in one with them, not after the punctuation a line is cut at (the cut took the space with it).
 */
type Phrase = { text: string; spaced?: boolean };
function asSaid(all: Phrase[]): string {
  const phrases = all.filter((p) => p.text);
  const cjk = CJK.test(phrases.map((p) => p.text).join(""));
  const space = (a: string, b: Phrase) =>
    !UNSPACED.test(a.at(-1)!) && !UNSPACED.test(b.text[0]!) && (b.spaced ?? (cjk ? !/[,.!?;:]$/.test(a) : true) ? true : b.spaced === false && /[\p{L}\p{N}]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b.text));
  return phrases.reduce((text, p) => (text ? `${text}${space(text, p) ? " " : ""}${PHRASE_EDGE}${p.text}` : p.text), "");
}
/** Two stretches on one line: the space a corrected text put between them is kept, as subtitles write a pause. */
const joinLines = (a: string, b: string) => (/\s$/.test(a) || !a ? `${a}${b}` : a + b);

/** English and other spaced text: as many words as fit in 42 characters. */
function wrapWords(text: string): string[] {
  const lines: string[] = [];
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && (last + " " + w).length <= 42) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  return lines;
}

/**
 * Simplified Chinese to Traditional with Taiwan's words (OpenCC's "cn" → "twp" with its phrase lists: 视频 → 影片,
 * 出租车 → 計程車), from opencc-js (MIT; OpenCC's dictionaries, Apache-2.0), loaded only when asked for.
 */
export async function taiwanese(): Promise<(s: string) => string> {
  const { Converter } = await import("opencc-js");
  const convert = Converter({ from: "cn", to: "twp" });
  // Words said that OpenCC would swap for another word rather than write in Traditional: kept as said (EP2: the
  // speaker said 性能, twp made it 效能; a guide's 性价比 became 價效比).
  return (s) => s.split(/(性能|性价比)/).map((part, i) => (i % 2 ? KEEP_WORDS[part as keyof typeof KEEP_WORDS] : convert(part))).join("");
}

/** Words `taiwanese` only writes in Traditional. */
const KEEP_WORDS = { 性能: "性能", 性价比: "性價比" };

export interface Cue {
  start: number;
  end: number;
  text: string;
  /** Words of it to show larger and in colour. */
  highlight?: string[];
}

const letters = (s: string) => s.replace(/[\s\u200b]/g, "").length;

/**
 * When each part of a sentence is said, from the timed words that spell it (in Chinese, whisper's phrases): seconds in
 * the clip for a place in its text, 0–1, counted in letters. `edge` says which side of a word boundary is meant: a
 * line starts with the next word and ends with the one before. Null when the words do not spell the sentence.
 */
function spokenAt(sentence: Transcript["sentences"][number], words: Transcript["words"]): { phrases: Phrase[]; at: (place: number, edge: "start" | "end") => number } | null {
  const own = phrasesOf({ words }, sentence);
  const total = own.reduce((n, w) => n + letters(w.text), 0);
  if (!total) return null;
  const at = (place: number, edge: "start" | "end") => {
    const target = Math.min(1, Math.max(0, place)) * total;
    let before = 0;
    for (const [i, w] of own.entries()) {
      const n = letters(w.text);
      const last = i === own.length - 1;
      // Rounding must not push a boundary into the neighbouring word.
      if (target < before + n - 1e-6 || last || (edge === "end" && target < before + n + 1e-6)) {
        if (edge === "start" && target <= before + 1e-6) return w.start;
        return w.start + ((w.end - w.start) * Math.min(n, Math.max(0, target - before))) / n;
      }
      before += n;
    }
    return sentence.end;
  };
  return { phrases: own.map((w) => ({ text: w.text.trim(), spaced: w.spaced })), at };
}

/**
 * Where the letters of a corrected text lie in the original: for a place in `fixed` (letters before it), the place in
 * `original` of the next letter both have (`start`) or just after the last one before it (`end`), by their longest
 * common run of letters. A correction that leaves words out then stays with the speaker instead of running ahead.
 */
function alignLetters(original: string, fixed: string): (place: number, edge: "start" | "end") => number {
  const [a, b] = [[...original.replace(/[\s\u200b]/g, "")], [...fixed.replace(/[\s\u200b]/g, "")]];
  const [n, m] = [a.length, b.length];
  const match = matchLetters(a, b);
  return (place, edge) => {
    if (edge === "start") {
      for (let j = Math.round(place); j < m; j++) if (match[j]! >= 0) return match[j]!;
      return n;
    }
    for (let j = Math.round(place) - 1; j >= 0; j--) if (match[j]! >= 0) return match[j]! + 1;
    return 0;
  };
}

/** How far a segment may lie from where the plan's seconds put it, after every piece before it was rounded to frames. */
const SEGMENT_SLACK_SEC = 1;

/** A subtitle stays at least this long where the next one leaves room, and bridges pauses up to this length. */
const MIN_CUE_SEC = 0.8;

/**
 * Every kept line, in cut order, as subtitles. Each of its lines is shown while its own words are said (the
 * transcript's timed words; a corrected or converted text is placed by how far into the line it is), since spread by
 * length alone a minute-long line ran seconds ahead of the speaker. Without usable words, by length as before.
 */
export function subtitleCues(plan: Pick<CutPlan, "segments" | "subtitles">, transcripts: ReadonlyMap<string, Transcript>, t: Timeline, convert: (s: string) => string = (s) => s): Cue[] {
  const fixed = new Map((plan.subtitles ?? []).map((f) => [`${f.clipId}/${f.sentenceId}`, f]));
  // The segment a line was last told in: its next segments carry the same telling on (a line cut at its pauses), any
  // later one tells it again (an opening shot, then the scene itself) and is subtitled again.
  const toldIn = new Map<string, number>();
  const cues: Cue[] = [];
  const kept = new Map(plan.segments.flatMap((s) => (s.muted ? [] : s.sentenceIds.map((id) => [`${s.clipId}/${id}`, fixed.get(`${s.clipId}/${id}`)?.text ?? transcripts.get(s.clipId)?.sentences.find((x) => x.id === id)?.text ?? ""] as const))));
  const names = splitNames([...kept.values()].map(convert));
  let begins = 0;
  for (const [i, s] of plan.segments.entries()) {
    // Where this segment plays, to within the rounding of the pieces before it.
    const from = begins - SEGMENT_SLACK_SEC;
    begins += s.end - s.start;
    if (s.muted) continue;
    for (const id of s.sentenceIds) {
      const key = `${s.clipId}/${id}`;
      const sentence = transcripts.get(s.clipId)?.sentences.find((x) => x.id === id);
      const before = toldIn.get(key);
      toldIn.set(key, i);
      if (before === i - 1 || !sentence) continue;
      // This telling: the segment and those after it that carry the line on.
      let until = begins;
      for (let k = i + 1; plan.segments[k]?.clipId === s.clipId && plan.segments[k]!.sentenceIds.includes(id); k++) until += plan.segments[k]!.end - plan.segments[k]!.start;
      const within = [from, until + SEGMENT_SLACK_SEC] as const;
      // From where it is spoken, not from the pause before it: that reaches into the piece before.
      const span = heardAt(t, s.clipId, sentence.speechStart, Math.max(sentence.speechStart, sentence.speechEnd), within);
      const spoken = spokenAt(sentence, transcripts.get(s.clipId)!.words);
      const corrected = fixed.get(key)?.text;
      const inOriginal = spoken && corrected ? alignLetters(sentence.text, corrected) : null;
      const lines = subtitleLines(convert(corrected ?? (spoken ? asSaid(spoken.phrases) : sentence.text)), names);
      const highlight = fixed.get(key)?.highlight?.map(convert);
      if (!span || !lines.length) continue;
      const total = lines.reduce((n, l) => n + letters(l), 0) || 1;
      const whole = letters(sentence.text) || 1;
      // Lines are counted in the letters shown (converted to Traditional they may differ by a few from the text they
      // were made from), then placed in the original's letters.
      const shown = letters(corrected ?? sentence.text) || 1;
      const place = (letter: number, edge: "start" | "end") => (inOriginal ? inOriginal((letter / total) * shown, edge) / whole : letter / total);
      const own: Cue[] = [];
      let done = 0;
      for (const l of lines) {
        const share = [done / total, (done + letters(l)) / total] as const;
        const [a, b] = [place(done, "start"), place(done + letters(l), "end")];
        done += letters(l);
        // Its words on the timeline. A line this telling does not say (an opening shot plays the end of a line, a
        // range stops in a pause) is not shown; without timed words, each line takes its share of the whole.
        const said = spoken && b > a ? heardAt(t, s.clipId, spoken.at(a, "start"), spoken.at(b, "end"), within) : null;
        if (spoken && !(said && said[1] > said[0])) continue;
        const [start, end] = said ?? [span[0] + (span[1] - span[0]) * share[0], span[0] + (span[1] - span[0]) * share[1]];
        own.push({ start: Math.max(start, own.at(-1)?.start ?? span[0]), end, text: l, ...(highlight && { highlight: highlight.filter((h) => l.includes(h)) }) });
      }
      own.forEach((c, i) => {
        const limit = own[i + 1]?.start ?? span[1];
        if (limit - c.end < MIN_CUE_SEC || c.end - c.start < MIN_CUE_SEC) c.end = Math.max(c.end, Math.min(limit, Math.max(c.end, c.start + MIN_CUE_SEC, limit - c.end < MIN_CUE_SEC ? limit : 0)));
        c.end = Math.min(c.end, limit);
        if (c.end > c.start) cues.push(c);
      });
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

const srtTime = (s: number) => {
  const ms = Math.round(s * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

export const toSrt = (cues: Cue[]) => cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");

export interface PlacedTitle {
  kind: Title["kind"];
  text: string;
  /** Where its rendered clip is looked for, relative to the work folder. */
  file: string;
  start: number;
  end: number;
  color?: Title["color"];
}

/** Where a moment of a clip (seconds in the file) is seen in the cut, in timeline seconds; B-roll aside. */
function seenAt(t: Timeline, clipId: string, at: number): number | null {
  for (const p of t.pieces) {
    const from = sec(p.sourceFrame, { fps: p.media.fps });
    if (p.media.clipId === clipId && from <= at + 0.001 && at < from + sec(p.duration, t)) return sec(p.offset, t) + Math.max(0, at - from);
  }
  return null;
}

/** The plan's titles on the timeline: from where their line is first heard (an emphasis word where the line says it, by its place in the line's text), or at their moment of a shot. */
export function placeTitles(plan: Pick<CutPlan, "titles">, transcripts: ReadonlyMap<string, Transcript>, t: Timeline, convert: (s: string) => string = (s) => s): PlacedTitle[] {
  const length = sec(t.duration, t);
  const placed: PlacedTitle[] = [];
  const names = new Map<string, string>();
  for (const title of plan.titles ?? []) {
    const { over } = title;
    let start: number | null;
    if ("at" in over) start = seenAt(t, over.clipId, over.at);
    else {
      const sentence = transcripts.get(over.clipId)?.sentences.find((x) => x.id === over.sentenceId);
      const span = sentence && heardAt(t, over.clipId, sentence.start, sentence.end);
      if (!sentence || !span) continue;
      const plain = (s: string) => s.replace(/[\s，。！？、,.!?]/g, "").toLowerCase();
      const where = title.kind === "emphasis" ? plain(sentence.text).indexOf(plain(title.text)) : -1;
      start = where > 0 ? span[0] + ((span[1] - span[0]) * where) / plain(sentence.text).length : span[0];
    }
    if (start === null) continue;
    const text = convert(title.text);
    const base = `${title.kind}-${text.replace(/[\\/:*?"<>|\s]+/g, "_")}`;
    let name = base + ".mov";
    for (let n = 2; names.has(name.toLowerCase()) && names.get(name.toLowerCase()) !== text; n++) name = base + "-" + n + ".mov";
    names.set(name.toLowerCase(), text);
    placed.push({ kind: title.kind, text, file: `${TITLES_DIR}/${name}`, start, end: Math.min(length, start + (title.sec ?? TITLE_SEC[title.kind])), ...(title.color && { color: title.color }) });
  }
  return placed.sort((a, b) => a.start - b.start);
}

/** titles.json: what to render, at the timeline's size and rate, and where each clip goes. */
export const titlesJson = (titles: PlacedTitle[], t: Timeline) =>
  `${JSON.stringify(
    {
      schema: "siftcut.titles",
      version: 1,
      width: t.width,
      height: t.height,
      fps: toString(t.fps),
      titles: titles.map((x) => ({ ...x, start: +x.start.toFixed(3), end: +x.end.toFixed(3), durationSec: +(x.end - x.start).toFixed(3) })),
    },
    null,
    2,
  )}\n`;

/** Rendered titles as pieces for a third video track: each from its place, as long as planned or its file, cut short by the next. */
export function titlePieces(titles: { title: PlacedTitle; media: ExportMedia }[], t: Timeline): Piece[] {
  const pieces = titles.map(({ title, media }): Piece => {
    const offset = secondsToFrames(fromSecondsFloat(title.start), t.fps);
    const own = secondsToFrames(framesToSeconds(media.frames, media.fps), t.fps);
    const planned = secondsToFrames(fromSecondsFloat(title.end), t.fps) - offset;
    return { media, sourceFrame: 0n, offset, duration: own < planned ? own : planned, fade: 0n, fill: false, blur: false, frameX: 0.5, motion: null, dissolveIn: 0n, speech: false, markers: [] };
  });
  pieces.forEach((p, i) => {
    const next = pieces[i + 1];
    if (next && p.offset + p.duration > next.offset) p.duration = next.offset - p.offset;
  });
  return pieces.filter((p) => p.duration > 0n);
}

/** Colours of the titles the editor draws. */
const COLORS = { yellow: "#FFDD3C", pink: "#FF5C85", orange: "#FF9426", green: "#3DD68C", white: "#FFFFFF" } as const;
/** Reactions without a colour of their own take these in turn. */
const TURN = ["yellow", "pink", "orange", "green"] as const;
/** A font every Mac has, with Chinese. */
const DEFAULT_FONT = "PingFang SC";
/** A highlighted word's size against the rest of its subtitle. */
const HIGHLIGHT_SCALE = 1.3;
/**
 * Size and height above the frame's centre, in % of its height: titles at the top (at 25 a reaction lay over the eyes of
 * a speaker the picture was pushed in on), subtitles at the bottom. One title shows at a time.
 */
const LAYOUT: Record<Title["kind"] | "subtitle", { size: number; y: number }> = { place: { size: 5.2, y: 36 }, emphasis: { size: 7, y: 36 }, reaction: { size: 7, y: 36 }, subtitle: { size: 4.6, y: -39 } };

/** A subtitle's text split at its highlighted words. */
function runsOf(text: string, highlight: readonly string[]): TimelineCaption["runs"] {
  const words = [...new Set(highlight)].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = words.length ? text.split(new RegExp(`(${words.join("|")})`)) : [text];
  return parts.flatMap((part, i) => (part ? [{ text: part, color: i % 2 ? COLORS.yellow : COLORS.white, scale: i % 2 ? HIGHLIGHT_SCALE : 1 }] : []));
}

/** Titles without a rendered clip, and the subtitles when asked for, as text the editor draws. */
export function timelineCaptions(titles: readonly PlacedTitle[], cues: readonly Cue[], style: CaptionStyle | undefined, t: Timeline): TimelineCaption[] {
  const frame = (s: number) => secondsToFrames(fromSecondsFloat(s), t.fps);
  const font = style?.font ?? DEFAULT_FONT;
  let turn = 0;
  const all = [
    ...titles.map((x): TimelineCaption => {
      const color = COLORS[x.color ?? (x.kind === "reaction" ? TURN[turn++ % TURN.length]! : "yellow")];
      return { kind: "title", at: frame(x.start), duration: frame(x.end) - frame(x.start), runs: [{ text: x.text, color, scale: 1 }], ...LAYOUT[x.kind], font, pop: true };
    }),
    ...(style?.subtitles ? cues : []).map((c): TimelineCaption => ({ kind: "subtitle", at: frame(c.start), duration: frame(c.end) - frame(c.start), runs: runsOf(c.text, c.highlight ?? []), ...LAYOUT.subtitle, font, pop: false })),
  ].sort((a, b) => Number(a.at - b.at));
  // One at a time of each kind: each gives way to the next.
  for (const [i, c] of all.entries()) {
    const next = all.slice(i + 1).find((x) => x.kind === c.kind);
    if (next && c.at + c.duration > next.at) c.duration = next.at - c.at;
  }
  return all.filter((c) => c.duration > 0n);
}
