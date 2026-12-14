import { assignPauses, findPauses, speechBounds, type EnergyEnvelope, type Pause } from "./align.ts";
import { normalizeText, tokenSimilarity } from "./retakes.ts";
import { FINISHED, type Word } from "./whisper.ts";

/** Transcribes parts of the clip, each on its own. */
export type Hear = (parts: Pause[]) => Promise<string[]>;

const SAME = 0.8;
const isFinished = (w: Word) => FINISHED.test(w.text);
const tokensOf = (words: Word[]) => words.flatMap((w) => normalizeText(w.text));

/** Spreads words evenly over a part. */
const spread = (words: Word[], from: number, to: number): Word[] => {
  const step = (to - from) / words.length;
  return words.map((w, k) => ({ ...w, start: from + k * step, end: from + (k + 1) * step }));
};

/**
 * Given a whole clip, whisper (large models too) can write a line that was started twice only once: "Most of my
 * [pause] most of my time" becomes "Most of my [pause] time", or the first attempt is left out. The sound after the
 * pause, transcribed on its own, gives it away: it starts with the words that whisper put before the pause. Such a
 * line gets its first attempt back, and its own words move behind the pause.
 *
 * What is heard in a short part alone is often wrong, so it never replaces words. It only decides whether words
 * whisper already wrote are said again; it adds words only for a missing attempt that starts the same way.
 * (WhisperX also transcribes by speech part, but merges the parts into 30 s blocks, which can merge attempts again.)
 */
export async function restoreRepeats(words: Word[], env: EnergyEnvelope, hear: Hear, minPauseSec?: number): Promise<Word[]> {
  const pauses = findPauses(env, minPauseSec);
  const bounds = speechBounds(env);
  if (!bounds || !words.length) return words;

  /** The last word before a pause in the middle of a line; `assigned` when a word boundary lies at the pause. */
  const before = (list: Word[], p: Pause) => {
    const boundary = [...assignPauses(list, pauses)].find(([, x]) => x === p)?.[0];
    const i = boundary ?? list.filter((w) => w.start < p.start).length - 1;
    return i < 0 || (boundary !== undefined && (isFinished(list[i]!) || list[i + 1]!.restart)) ? null : { i, assigned: boundary !== undefined };
  };
  const open = pauses.flatMap((p, n) => (before(words, p) ? [{ p, after: { start: p.end, end: pauses[n + 1]?.start ?? bounds.end } }] : []));
  if (!open.length) return words;
  const heard = await hear(open.map((o) => o.after));

  let out = words;
  for (const [n, { p }] of open.entries()) {
    const at = before(out, p);
    if (!at) continue;
    const said = normalizeText(heard[n]!);
    // A line can start at any punctuation; the longest match wins.
    let first = -1;
    for (let r = at.i; r >= 0 && !(r < at.i && isFinished(out[r]!)); r--) {
      if (r > 0 && !/\p{P}$/u.test(out[r - 1]!.text) && !out[r]!.restart) continue;
      const line = tokensOf(out.slice(r, at.assigned ? at.i + 2 : r + 5));
      if (line.length >= 3 && said.length >= line.length && tokenSimilarity(line, said.slice(0, line.length)) >= SAME && said[0] === line[0]) first = r;
      if (out[r]!.restart) break;
    }
    if (first < 0 || (at.assigned && tokensOf(out.slice(first, at.i + 1)).length < 2)) continue;

    let attempt = out.slice(first, at.i + 1);
    let from = attempt[0]!.start;
    if (!at.assigned) {
      const last = pauses.filter((x) => x.end <= from + 0.5 && x.end < p.start).at(-1);
      from = first === 0 || !last ? bounds.start : last.end;
      const [text] = await hear([{ start: from, end: p.start }]);
      const tokens = normalizeText(text!);
      const line = tokensOf(out.slice(first, first + 2));
      if (tokens.length < 2 || line.some((t, k) => t !== tokens[k])) continue;
      attempt = text!.split(/\s+/).filter(Boolean).map((t) => ({ text: t, start: 0, end: 0 }));
    }
    from = Math.min(from, p.start - 0.01);
    // The line's own words start behind the pause; those already there keep their times.
    let next = at.assigned ? at.i + 1 : first;
    while (next < out.length && out[next]!.start <= p.end) next++;
    const to = Math.max(p.end + 0.01, out[next]?.start ?? bounds.end);
    const line = spread(out.slice(first, next), p.end, to);
    line[0] = { ...line[0]!, restart: true };
    out = [...out.slice(0, first), ...spread(attempt, from, p.start), ...line, ...out.slice(next)];
  }
  return out;
}
