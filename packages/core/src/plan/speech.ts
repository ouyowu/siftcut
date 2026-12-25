import type { Transcript } from "../transcribe/schema.ts";

/** A stretch of speech: a sentence, or part of one between its pauses. The parts of a sentence share its id. */
export interface Span {
  id: string;
  start: number;
  end: number;
  /** Beside words the plan cuts out: its padding may not reach before `from` or past `to`. */
  from?: number;
  to?: number;
}

export const round3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Where each sentence is spoken, in order, one span per part. Neighbours whose measured times overlap meet in
 * the middle.
 */
export function speechSpans(t: Transcript): Span[] {
  const spans = t.sentences.map((s) => ({ id: s.id, start: s.speechStart, end: Math.max(s.speechStart, s.speechEnd) }));
  for (let i = 1; i < spans.length; i++) {
    const [prev, cur] = [spans[i - 1]!, spans[i]!];
    if (cur.start >= prev.end) continue;
    const middle = round3(Math.max(prev.start, (prev.end + cur.start) / 2));
    prev.end = middle;
    cur.start = middle;
    cur.end = Math.max(cur.end, middle);
  }
  return t.sentences.flatMap((s, i) => {
    const { id, start, end } = spans[i]!;
    const pauses = s.pauses.filter((p) => p.start > start && p.end < end);
    return [...pauses, null].map((p, k) => {
      const [before, after] = [pauses[k - 1], p];
      const [from, to] = [before ? (before.cut && before.end) : s.padFrom, after ? (after.cut && after.start) : s.padTo];
      return { id, start: before ? before.end : start, end: after ? after.start : end, ...(from && { from }), ...(to && { to }) };
    });
  });
}

/** All of a sentence with `padSec` around it. */
export function sentenceRange(spans: Span[], id: string, padSec: number, durationSec: number): { start: number; end: number } {
  const first = spans.findIndex((s) => s.id === id);
  const last = first + spans.filter((s) => s.id === id).length - 1;
  return { start: paddedRange(spans, first, padSec, durationSec).start, end: paddedRange(spans, last, padSec, durationSec).end };
}

/** Span `i` with `padSec` around it, never reaching past the middle of the gap to a neighbour. */
export function paddedRange(spans: Span[], i: number, padSec: number, durationSec: number): { start: number; end: number } {
  const s = spans[i]!;
  const before = s.from ?? (i > 0 ? (spans[i - 1]!.end + s.start) / 2 : 0);
  const after = s.to ?? (i + 1 < spans.length ? (s.end + spans[i + 1]!.start) / 2 : Math.max(durationSec, s.end));
  return { start: round3(Math.max(before, s.start - padSec)), end: round3(Math.min(after, s.end + padSec)) };
}
