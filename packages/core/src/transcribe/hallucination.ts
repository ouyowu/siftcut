import { normalizeText, tokenSimilarity } from "./retakes.ts";

/**
 * whisper's best-known failure: on music, chanting or speech in another language it writes one sentence over and over
 * ("I'm going to eat some of the food." 14 times in 29 s of Thai chanting, real-footage test 2026-12-02). Taken as
 * speech, those become "retakes" and real footage is cut.
 *
 * OpenAI's whisper flags this with the gzip compression ratio of a window's text (> 2.4), but that also flags a
 * short clip holding one line said three times (2.95), which is exactly what retake ranking is for. What tells them
 * apart is how many times in a row: people retake a line two to four times; the loops ran 12 and 14.
 */
export const LOOP_MIN_REPEATS = 5;
const SAME = 0.8;

/**
 * The longest stretch of one unit (up to 12 tokens) said again and again in a row: copies and the share of the tokens
 * it covers. In Chinese whisper also loops inside one phrase ("好,好,好,…" 14 times, "外面老外开的挺高兴的" three times
 * in one sentence, Japan footage SERIES-DATA 2026-12-09); Han characters count one token each.
 */
export function tandemRepeat(tokens: readonly string[], maxUnit = 12): { unit: string[]; copies: number; covered: number } | null {
  let best: { unit: string[]; copies: number; covered: number } | null = null;
  for (let p = 1; p <= Math.min(maxUnit, tokens.length >> 1); p++) {
    for (let i = p, run = 0; i <= tokens.length; i++) {
      if (i < tokens.length && tokens[i] === tokens[i - p]) { run++; continue; }
      const copies = Math.floor(run / p) + 1;
      if (copies >= 2 && (!best || (copies * p) > best.copies * best.unit.length)) best = { unit: tokens.slice(i - run - p, i - run), copies, covered: (copies * p) / tokens.length };
      run = 0;
    }
  }
  return best;
}

/** One phrase that is a unit said LOOP_MIN_REPEATS times or more, and little else: whisper looping, not speech. */
export function isLoopText(text: string): boolean {
  const t = tandemRepeat(normalizeText(text));
  return !!t && t.copies >= LOOP_MIN_REPEATS && t.covered >= 0.7;
}

/** A sentence that is one phrase said a few times reads as that phrase, so a loop that varies the count is still found. */
const loopKey = (text: string) => {
  const tokens = normalizeText(text);
  const t = tandemRepeat(tokens);
  return t && t.covered >= 0.8 ? t.unit : tokens;
};

/** The longest run of consecutive near-identical sentences, if it is at least LOOP_MIN_REPEATS long. */
export function findRepetitionLoop(texts: string[]): { text: string; repeats: number } | null {
  let best = { start: 0, length: 0 };
  let start = 0;
  for (let i = 1; i <= texts.length; i++) {
    const same = i < texts.length && tokenSimilarity(loopKey(texts[i - 1]!), loopKey(texts[i]!)) >= SAME;
    if (same) continue;
    if (i - start > best.length) best = { start, length: i - start };
    start = i;
  }
  return best.length >= LOOP_MIN_REPEATS ? { text: texts[best.start]!, repeats: best.length } : null;
}
