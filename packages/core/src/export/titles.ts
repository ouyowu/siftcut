import type { CaptionStyle, CutPlan, Title } from "../plan/schema.ts";
import { framesToSeconds, fromSecondsFloat, secondsToFrames, toNumber, toString } from "../time/rational.ts";
import type { Transcript } from "../transcribe/schema.ts";
import type { ExportMedia, Piece, Timeline, TimelineCaption } from "./timeline.ts";

/** Rendered titles (clips with alpha) are looked for here, in the work folder, under the names titles.json gives. */
export const TITLES_DIR = "titles";
/** How long a title stays up, in seconds. */
export const TITLE_SEC: Record<Title["kind"], number> = { place: 3, emphasis: 2, reaction: 4 };

const WORDS = new Intl.Segmenter("zh", { granularity: "word" });
const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const sec = (frames: bigint, t: Pick<Timeline, "fps">) => toNumber(framesToSeconds(frames, t.fps));

/**
 * Where a stretch of a clip (seconds in the file) is heard in the cut, in timeline seconds: from its first moment in a
 * piece with the clip's own sound to its last, over the pieces that follow each other there (a line cut at its pauses).
 */
export function heardAt(t: Timeline, clipId: string, start: number, end: number): [number, number] | null {
  let span: [number, number] | null = null;
  for (const p of t.pieces) {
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
  const total = width(words.join(""));
  if (total <= max || words.length < 2) return [words.join("").trim()].filter(Boolean);
  const target = total / Math.ceil(total / max);
  // Chinese line-start rule (kinsoku): a line does not open with a particle or suffix (EP2: "看到|的", "全收集|嗎",
  // "涼涼|啊"). Such a break costs as much as being 4 characters off even.
  const particle = (w: string | undefined) => !!w && /^[的了吗嗎啊吧呢呀哦喔嘛们們着著过過地得]/.test(w);
  let [acc, best, bestCost] = [0, 1, Infinity];
  for (let i = 1; i < words.length; i++) {
    acc += width(words[i - 1]!);
    if (acc > max) break;
    const cost = Math.abs(acc - target) + (particle(words[i]) ? 4 : 0);
    if (cost < bestCost) [best, bestCost] = [i, cost];
  }
  return [words.slice(0, best).join("").trim(), ...balance(words.slice(best), max)].filter(Boolean);
}

/**
 * A subtitle's text in lines short enough to read: 16 Chinese characters wide (Latin letters count half), 42 characters
 * otherwise. Chinese breaks only between words (ICU's word dictionary, Intl.Segmenter: "Lululemon", "70", "机场" stay
 * whole; EP1 v3 had "par / ty time", "70元人 / 民币"), first at punctuation, the lines of a stretch about even.
 */
export function subtitleLines(text: string): string[] {
  if (!CJK.test(text)) return wrapWords(text);
  const words = text
    .split(/(?<=[，。！？；、,.!?;])/)
    .flatMap((part) => [...WORDS.segment(part)].map((x) => x.segment))
    .flatMap((w) => (width(w) > 16 ? Array.from({ length: Math.ceil(w.length / 16) }, (_, i) => w.slice(i * 16, (i + 1) * 16)) : [w]));
  // Lines of a stretch between punctuation are balanced; short stretches share a line.
  const parts: string[][] = [[]];
  for (const w of words) {
    parts.at(-1)!.push(w);
    if (/[，。！？；、,.!?;]$/.test(w)) parts.push([]);
  }
  const lines: string[] = [];
  for (const line of parts.flatMap((p) => balance(p, 16))) {
    const last = lines.at(-1);
    if (last !== undefined && width(last + line) <= 16) lines[lines.length - 1] = last + line;
    else lines.push(line);
  }
  // Chinese subtitles leave off commas and full stops at a line's end.
  return lines.map((l) => l.replace(/[，。、；,;.]+$/, "")).filter(Boolean);
}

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
  // speaker said 性能, twp made it 效能).
  return (s) => s.split(KEEP_WORDS).map((part, i) => (i % 2 ? part : convert(part))).join("");
}

/** Words `taiwanese` keeps as they are (each the same in both scripts). */
const KEEP_WORDS = /(性能)/;

export interface Cue {
  start: number;
  end: number;
  text: string;
  /** Words of it to show larger and in colour. */
  highlight?: string[];
}

/** Every kept line, in cut order, as subtitles: its lines spread over the time it is heard, by length. */
export function subtitleCues(plan: Pick<CutPlan, "segments" | "subtitles">, transcripts: ReadonlyMap<string, Transcript>, t: Timeline, convert: (s: string) => string = (s) => s): Cue[] {
  const fixed = new Map((plan.subtitles ?? []).map((f) => [`${f.clipId}/${f.sentenceId}`, f]));
  const seen = new Set<string>();
  const cues: Cue[] = [];
  for (const s of plan.segments) {
    if (s.muted) continue;
    for (const id of s.sentenceIds) {
      const key = `${s.clipId}/${id}`;
      const sentence = transcripts.get(s.clipId)?.sentences.find((x) => x.id === id);
      if (seen.has(key) || !sentence) continue;
      seen.add(key);
      const span = heardAt(t, s.clipId, sentence.start, sentence.end);
      const lines = subtitleLines(convert(fixed.get(key)?.text ?? sentence.text));
      const highlight = fixed.get(key)?.highlight?.map(convert);
      if (!span || !lines.length) continue;
      const total = lines.reduce((n, l) => n + l.length, 0);
      let at = span[0];
      for (const l of lines) {
        const end = at + ((span[1] - span[0]) * l.length) / total;
        cues.push({ start: at, end, text: l, ...(highlight && { highlight: highlight.filter((h) => l.includes(h)) }) });
        at = end;
      }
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
    const name = `${title.kind}-${text.replace(/[\\/:*?"<>|\s]+/g, "_")}.mov`;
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
/** Size and height above the frame's centre, in % of its height: clear of faces at the top, subtitles at the bottom. */
const LAYOUT: Record<Title["kind"] | "subtitle", { size: number; y: number }> = { place: { size: 5.2, y: 36 }, emphasis: { size: 7, y: 25 }, reaction: { size: 7, y: 25 }, subtitle: { size: 4.6, y: -39 } };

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
