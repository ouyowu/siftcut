import { join } from "node:path";
import { FRAME_SEC, energyEnvelope, type EnergyEnvelope } from "../transcribe/align.ts";
import type { Sentence, Transcript } from "../transcribe/schema.ts";
import { UNSPACED_LANGUAGES, joinWords, type Word } from "../transcribe/whisper.ts";
import { readWavMono16 } from "../transcribe/wav.ts";
import type { CutPlan, CutWords } from "./schema.ts";
import { round3 } from "./speech.ts";
import type { PlanContext } from "./validate.ts";

/**
 * Words cut out of a line that stays, where the speaker made no pause. The plan holds them (`cutWords`); the transcript
 * file is never changed. Everything that works from a plan reads the line without them (`withCutWords`), as if the
 * speaker had paused there and nothing of the pause were kept.
 */

const letters = (s: string) => s.replace(/[\s\u200b]/g, "");

/** The timed words that spell a sentence (in Chinese, whisper's phrases); empty when they do not. */
export function phrasesOf(t: Pick<Transcript, "words">, s: Sentence): Word[] {
  const own = t.words.filter((w) => w.start >= s.start - 0.05 && w.end <= s.end + 0.05 && letters(w.text));
  return own.map((w) => letters(w.text)).join("") === letters(s.text) ? own : [];
}

/** Whether the line still says at that place what was cut there: not after it was transcribed again. */
export const stillSays = (phrases: readonly Word[], w: CutWords) => letters(phrases.slice(w.first, w.last + 1).map((p) => p.text).join("")) === letters(w.text);

/** The context a plan is read in: its lines without the words it cuts out. Starts from what was said, so it can be asked again after an edit. */
export function withCutWords<T extends Pick<PlanContext, "transcripts" | "said">>(ctx: T, plan: Pick<CutPlan, "cutWords">): T {
  const said = ctx.said ?? ctx.transcripts;
  const cuts = plan.cutWords ?? [];
  const transcripts = new Map(said);
  for (const clipId of new Set(cuts.map((w) => w.clipId))) if (said.has(clipId)) transcripts.set(clipId, without(said.get(clipId)!, cuts.filter((w) => w.clipId === clipId)));
  return { ...ctx, said, transcripts };
}

function without(t: Transcript, cuts: CutWords[]): Transcript {
  const gone = new Set<Word>();
  const sentences = t.sentences.map((s): Sentence => ({ ...s }));
  t.sentences.forEach((s, i) => {
    const own = phrasesOf(t, s);
    const mine = cuts.filter((w) => w.sentenceId === s.id && stillSays(own, w));
    const left = own.filter((_, k) => !mine.some((w) => k >= w.first && k <= w.last));
    if (!mine.length || !left.length) return;
    for (const w of own) if (!left.includes(w)) gone.add(w);
    const [head, tail] = [mine.find((w) => w.first === 0), mine.find((w) => w.last === own.length - 1)];
    const inner = mine.filter((w) => w !== head && w !== tail);
    const [speechStart, speechEnd] = [head?.end ?? s.speechStart, tail?.start ?? s.speechEnd];
    const pauses = [...s.pauses.filter((p) => p.start > speechStart && p.end < speechEnd && inner.every((w) => p.end <= w.start || p.start >= w.end)), ...inner.map(({ start, end }) => ({ start, end, cut: true as const }))];
    // A word whose neighbour before it is gone is no longer written as one with what now stands there.
    const kept = left.map((w) => (left.includes(own[own.indexOf(w) - 1]!) ? w : { ...w, spaced: undefined }));
    Object.assign(sentences[i]!, { text: joinWords(kept), start: left[0]!.start, end: left.at(-1)!.end, speechStart, speechEnd, pauses: pauses.sort((a, b) => a.start - b.start) });
    // The line beside words that are gone may still not reach into them for its padding.
    const [prev, next] = [sentences[i - 1], sentences[i + 1]];
    if (head) {
      Object.assign(sentences[i]!, { cutIn: speechStart, padFrom: speechStart });
      if (prev) prev.padTo ??= Math.max(prev.speechEnd, (prev.speechEnd + s.speechStart) / 2);
    }
    if (tail) {
      Object.assign(sentences[i]!, { cutOut: speechEnd, padTo: speechEnd });
      if (next) next.padFrom ??= Math.min(next.speechStart, (s.speechEnd + next.speechStart) / 2);
    }
  });
  return { ...t, sentences, words: t.words.filter((w) => !gone.has(w)) };
}

/** For each letter of `b` the same letter of `a`, by their longest common run of letters; -1 for one `a` does not have. */
export function matchLetters(a: readonly string[], b: readonly string[]): Int32Array {
  const [n, m] = [a.length, b.length];
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const match = new Int32Array(m).fill(-1);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) match[j++] = i++;
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
    else j++;
  }
  return match;
}

/** The plan's corrected subtitles and emphasis words without what is cut out of their lines. */
export function captionsWithoutCut(plan: Pick<CutPlan, "cutWords" | "subtitles" | "titles">, ctx: Pick<PlanContext, "transcripts" | "said">): Pick<CutPlan, "subtitles" | "titles"> {
  const lineOf = (from: ReadonlyMap<string, Transcript> | undefined, l: { clipId: string; sentenceId: string }) => from?.get(l.clipId)?.sentences.find((s) => s.id === l.sentenceId);
  const cutsOf = (l: { clipId: string; sentenceId: string }) => (plan.cutWords ?? []).filter((w) => w.clipId === l.clipId && w.sentenceId === l.sentenceId);
  const says = (s: Sentence | undefined, text: string) => !!s && plain(s.text).includes(plain(text));
  return {
    subtitles: plan.subtitles?.map((f) => {
      const [cuts, s] = [cutsOf(f), lineOf(ctx.said, f)];
      return cuts.length && s && f.text ? { ...f, text: correctedWithout(phrasesOf(ctx.said!.get(f.clipId)!, s), cuts, f.text) || undefined } : f;
    }),
    titles: plan.titles?.filter(({ over, kind, text }) => "at" in over || kind !== "emphasis" || !cutsOf(over).length || !says(lineOf(ctx.said, over), text) || says(lineOf(ctx.transcripts, over), text)),
  };
}

/** A text without case, spaces and punctuation, to compare what is said. */
export const plain = (s: string) => s.toLowerCase().replace(/[\p{P}\p{S}\s\u200b]+/gu, "");

/** A corrected line without its cut words: each letter goes with the one it stands for in the transcript, punctuation with the letter before it. */
function correctedWithout(phrases: readonly Word[], cuts: readonly CutWords[], fixed: string): string {
  const said = phrases.flatMap((p, i) => [...plain(p.text)].map((c) => ({ c, out: cuts.some((w) => i >= w.first && i <= w.last) })));
  const chars = [...fixed];
  const places = chars.flatMap((c, i) => (plain(c) ? [i] : []));
  const match = matchLetters(said.map((x) => x.c), places.map((i) => plain(chars[i]!)));
  const out = new Array<boolean>(chars.length).fill(false);
  for (let j = 0; j < places.length; ) {
    if (match[j]! >= 0) {
      out[places[j]!] = said[match[j]!]!.out;
      j++;
      continue;
    }
    // Other letters than were transcribed: spread over the ones they stand in for.
    let n = j;
    while (n < places.length && match[n]! < 0) n++;
    const [from, to] = [j ? match[j - 1]! + 1 : 0, n < places.length ? match[n]! : said.length];
    for (let k = j; k < n; k++) out[places[k]!] = said[Math.max(0, Math.min(said.length - 1, to > from ? from + Math.floor(((k - j) * (to - from)) / (n - j)) : from - 1))]!.out;
    j = n;
  }
  chars.forEach((c, i) => {
    if (!plain(c)) out[i] = i > 0 && out[i - 1]!;
  });
  return chars.filter((_, i) => !out[i]).join("").replace(/^[\p{P}\s]+/u, "").trim();
}

/** Whisper puts the edge of a phrase this far from where it is heard, at most (24 edges in a Mandarin vlog, heard again on both sides). */
const REACH_SEC = 0.35;
/** The dip a cut goes into is looked for in the mean of this many frames, a quieter one further off only if it is 1 dB quieter per 0.1 s. */
const DIP_FRAMES = 5;

/**
 * Where to cut between two phrases said without a pause: at the quietest moment near the edge whisper gives. `out`: the
 * words before it end; `in`: those after it begin. The same moment in running speech; with a breath between them each
 * keeps up to `padSec` of it.
 */
export function cutPoint(env: EnergyEnvelope, before: Word, after: Word, padSec: number): { out: number; in: number } {
  const edge = (before.end + after.start) / 2;
  const from = Math.max(edge - REACH_SEC, (before.start + before.end) / 2);
  const to = Math.min(edge + REACH_SEC, (after.start + after.end) / 2);
  const half = (DIP_FRAMES - 1) / 2;
  let [best, low] = [Math.round(edge / FRAME_SEC), Infinity];
  for (let f = Math.round(from / FRAME_SEC); f <= Math.round(to / FRAME_SEC); f++) {
    let power = 0;
    for (let k = -half; k <= half; k++) power += 10 ** ((env.db[f + k] ?? -120) / 10);
    const level = 10 * Math.log10(power / DIP_FRAMES) + Math.abs(f * FRAME_SEC - edge) * 10;
    if (level < low) [best, low] = [f, level];
  }
  if (env.voiced[best]) return { out: round3(best * FRAME_SEC), in: round3(best * FRAME_SEC) };
  // The silence it lies in, from the end of the last sound to the next one.
  let [a, b] = [best, best];
  while (a > 0 && !env.voiced[a - 1]) a--;
  while (b < env.voiced.length && !env.voiced[b]) b++;
  return { out: round3(Math.min(b * FRAME_SEC, a * FRAME_SEC + padSec)), in: round3(Math.max(a * FRAME_SEC, b * FRAME_SEC - padSec)) };
}

/**
 * The words to cut out of a sentence, given which of its phrases go: one entry per run of them, with its times from the
 * clip's audio. Only in languages whisper times by phrase: the times of single English words were wrong at 25 of 30 places.
 */
export async function findCutWords(ctx: PlanContext, workDir: string, clipId: string, sentenceId: string, out: ReadonlySet<number>, padSec: number): Promise<CutWords[]> {
  const t = (ctx.said ?? ctx.transcripts).get(clipId);
  const s = t?.sentences.find((x) => x.id === sentenceId);
  const wav = ctx.manifest.clips.find((c) => c.id === clipId)?.audioWav;
  if (!t || !s || !wav) throw new Error(`No sound or transcript for ${clipId} ${sentenceId}.`);
  const own = phrasesOf(t, s);
  const audio = await readWavMono16(join(workDir, wav));
  const env = energyEnvelope(audio.samples, audio.sampleRate);
  const cuts: CutWords[] = [];
  for (let first = 0; first < own.length; first++) {
    if (!out.has(first)) continue;
    let last = first;
    while (out.has(last + 1) && last + 1 < own.length) last++;
    const start = first ? cutPoint(env, own[first - 1]!, own[first]!, padSec).out : s.speechStart;
    const end = last + 1 < own.length ? cutPoint(env, own[last]!, own[last + 1]!, padSec).in : s.speechEnd;
    if (end <= start) throw new Error(`"${own.slice(first, last + 1).map((w) => w.text).join("")}" is too short to cut out cleanly.`);
    cuts.push({ clipId, sentenceId, first, last, text: joinWords(own.slice(first, last + 1)), start, end });
    first = last;
  }
  return cuts;
}

export const timedByPhrase = (t: Transcript | undefined) => !!t && UNSPACED_LANGUAGES.has(t.language);
