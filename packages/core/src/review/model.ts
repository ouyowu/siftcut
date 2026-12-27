import { shotText } from "../director/report.ts";
import { outLines, readPlaces, spokenLine, type Place } from "./places.ts";
import type { ClipSummary } from "../director/schema.ts";
import { DROP_KINDS, dropClassifier } from "../export/review.ts";
import type { CutPlan } from "../plan/schema.ts";
import { sentenceRange, speechSpans, type Span } from "../plan/speech.ts";
import type { PlanContext } from "../plan/validate.ts";
import { phrasesOf, timedByPhrase, withCutWords } from "../plan/words.ts";
import type { Take } from "../takes/schema.ts";

/**
 * What the review page shows: every line of the footage once, in the order of the cut, with what was left out placed
 * after the kept line it was recorded after. Takes that lost to a kept take are not lines of their own: they are
 * listed with it, to swap in.
 */

export interface ReviewTake {
  clipId: string;
  /** The clip's file as the list shows it, so a take is named the way its line is. */
  file: string;
  sentenceIds: string[];
  text: string;
  /** Seconds in the clip, to play it. */
  start: number;
  end: number;
  score: number | null;
  why: string;
}

export interface ReviewItem {
  /** Stays the same when the line is kept or left out, so the page can keep it selected. */
  key: string;
  clipId: string;
  file: string;
  sentenceIds: string[];
  text: string;
  state: "keep" | "review" | "drop";
  /** For left-out lines: Retake, Filler, No speech, Bad footage or Editor's choice. */
  dropKind: string | null;
  reason: string;
  /** Seconds in the clip, to play it. */
  start: number;
  end: number;
  /** Where it starts in the cut; null when left out. */
  cutAt: number | null;
  /** Its dissolve is held back: here the pieces beside it have no footage left for one. It has it again when they do. */
  dissolveHeld?: true;
  /** Its line on the plan's table of places (places.ts), for a piece no sentence names: which one this is, also where two show the very same stretch. */
  id?: string;
  /** What plays, in seconds of the clip: the segments in the cut (pauses shortened), or all of a left-out line. */
  parts: Array<{ start: number; end: number }>;
  /** The take in the cut first, then the others; empty when the line was recorded once. */
  takes: ReviewTake[];
  /** A kept line's phrases, where words can be cut out of it (Chinese; whisper times those by phrase): `out` are cut out. */
  phrases: Array<{ sentenceId: string; text: string; out: boolean }>;
  /** For footage without speech: the shots the AI director tagged in what it plays ("0:04–0:09 long · harbour"). */
  shots: string[];
  /** For footage without speech: its contact sheet (tiles left to right, top to bottom, at `times` seconds). */
  sheet: { columns: number; times: number[] } | null;
  /** Long pauses this line plays, inside it or after it, as shortened (seconds in the clip; `keptSec` of each stays). */
  pauses: Array<{ start: number; end: number; keptSec: number }>;
}

export interface ReviewModel {
  totalSec: number;
  targetSec: number | null;
  items: ReviewItem[];
}

/** Runs of segments that play one line (a sentence and its parts) or one stretch without speech. */
export interface Unit {
  first: number;
  last: number;
}

export function planUnits(plan: Pick<CutPlan, "segments">): Unit[] {
  const units: Unit[] = [];
  plan.segments.forEach((s, i) => {
    const prev = plan.segments[i - 1];
    const same = prev && prev.clipId === s.clipId && s.sentenceIds.length > 0 && prev.sentenceIds.join() === s.sentenceIds.join();
    if (same) units.at(-1)!.last = i;
    else units.push({ first: i, last: i });
  });
  return units;
}

export const lineKey = (clipId: string, sentenceIds: string[]) => `${clipId}#${sentenceIds.join("+") || "*"}`;

export function reviewModel(plan: CutPlan, context: PlanContext, clipShots: ReadonlyMap<string, ClipSummary["shots"]> = new Map()): ReviewModel {
  const ctx = withCutWords(context, plan);
  const cuts = plan.cutWords ?? [];
  const phrasesIn = (clipId: string, ids: string[]): ReviewItem["phrases"] => {
    const t = ctx.said!.get(clipId);
    if (!t || !timedByPhrase(t)) return [];
    return t.sentences
      .filter((s) => ids.includes(s.id))
      .flatMap((s) => phrasesOf(t, s).map((w, i) => ({ sentenceId: s.id, text: w.text.trim(), out: cuts.some((c) => c.clipId === clipId && c.sentenceId === s.id && i >= c.first && i <= c.last) })));
  };
  const sheetOf = (clipId: string, ids: string[]) => {
    const sheet = ids.length ? null : clips.get(clipId)?.clip.contactSheet;
    return sheet ? { columns: sheet.columns, times: sheet.times } : null;
  };
  const shotsIn = (clipId: string, ids: string[], start: number, end: number) =>
    ids.length ? [] : (clipShots.get(clipId) ?? []).filter((s) => s.end > start && s.start < end).map(shotText);
  const clips = new Map(ctx.manifest.clips.map((c, order) => [c.id, { clip: c, order }]));
  const spans = new Map<string, Span[]>(Array.from(ctx.transcripts, ([id, t]) => [id, speechSpans(t)]));
  const textOf = (clipId: string, ids: string[]) => {
    const all = ctx.transcripts.get(clipId)?.sentences ?? [];
    if (ids.length) return ids.map((id) => all.find((s) => s.id === id)?.text ?? id).join(" ");
    const seconds = Math.round(clips.get(clipId)?.clip.durationSec ?? 0);
    if (all.length) return `Whole clip (${seconds} s): ${all[0]!.text}${all.length > 1 ? " …" : ""}`;
    return ctx.transcripts.has(clipId) ? `No speech (${seconds} s)` : `Whole clip, not transcribed (${seconds} s)`;
  };
  const wholeRange = (clipId: string, ids: string[]) => {
    const duration = clips.get(clipId)?.clip.durationSec ?? 0;
    const own = spans.get(clipId) ?? [];
    if (!ids.length || !own.length) return { start: 0, end: duration };
    return { start: sentenceRange(own, ids[0]!, plan.params.padSec, duration).start, end: sentenceRange(own, ids.at(-1)!, plan.params.padSec, duration).end };
  };
  const takes = new Map<string, Take>(ctx.takes.flatMap((g) => [g.best, ...g.alternatives].map((t) => [`${t.clipId} ${t.sentenceId}`, t] as const)));
  const takeOf = (clipId: string, ids: string[]) => (ids.length === 1 ? takes.get(`${clipId} ${ids[0]}`) : undefined);
  const fileOf = (clipId: string) => clips.get(clipId)?.clip.relPath ?? clipId;
  const seen = new Map<string, number>();
  const uniqueKey = (clipId: string, ids: string[]) => {
    const base = lineKey(clipId, ids);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}~${n}`;
  };

  let at = 0;
  // The plan's table of places, as an edit would read it: the lines of the pieces in the cut, and of those left out.
  const table = readPlaces(plan, (id) => clips.get(id)?.order ?? Number.MAX_SAFE_INTEGER);
  const lines = table.filter((p) => !p.out);
  const kept = planUnits(plan).map((u): ReviewItem => {
    const segs = plan.segments.slice(u.first, u.last + 1);
    const s = segs[0]!;
    const cutAt = at;
    at += segs.reduce((sum, x) => sum + x.end - x.start, 0);
    const current = takeOf(s.clipId, s.sentenceIds);
    const takesList: ReviewTake[] = s.alternatives.length
      ? [
          { clipId: s.clipId, file: fileOf(s.clipId), sentenceIds: s.sentenceIds, text: textOf(s.clipId, s.sentenceIds), start: s.start, end: segs.at(-1)!.end, score: current?.total ?? null, why: current?.reason ?? "" },
          ...s.alternatives.map((a) => ({ clipId: a.clipId, file: fileOf(a.clipId), sentenceIds: a.sentenceIds, text: textOf(a.clipId, a.sentenceIds), start: a.start, end: a.end, score: a.score, why: takeOf(a.clipId, a.sentenceIds)?.reason ?? "" })),
        ]
      : [];
    return {
      key: uniqueKey(s.clipId, s.sentenceIds),
      clipId: s.clipId,
      file: fileOf(s.clipId),
      sentenceIds: s.sentenceIds,
      text: textOf(s.clipId, s.sentenceIds),
      state: segs.some((x) => x.review) ? "review" : "keep",
      dropKind: null,
      reason: s.reason,
      ...(lines[u.first]?.dissolve && { dissolveHeld: true as const }),
      ...(lines[u.first] && { id: lines[u.first]!.id }),
      start: s.start,
      end: segs.at(-1)!.end,
      cutAt,
      parts: segs.map((x) => ({ start: x.start, end: x.end })),
      takes: takesList,
      phrases: phrasesIn(s.clipId, s.sentenceIds),
      shots: shotsIn(s.clipId, s.sentenceIds, s.start, segs.at(-1)!.end),
      sheet: sheetOf(s.clipId, s.sentenceIds),
      // A pause starts where this line's speech stops, so inside the line or at its (shortened) end.
      pauses: plan.pauses.filter((p) => p.clipId === s.clipId && p.start >= s.start && p.start <= segs.at(-1)!.end).map(({ start, end, keptSec }) => ({ start, end, keptSec })),
    };
  });

  // Takes offered with a kept line appear there, not again as left-out lines.
  const offered = new Set(plan.segments.flatMap((s) => s.alternatives.flatMap((a) => a.sentenceIds.map((id) => `${a.clipId} ${id}`))));
  const kind = dropClassifier(ctx);
  const dropped = plan.dropped
    .filter((d) => !d.sentenceIds.length || !d.sentenceIds.every((id) => offered.has(`${d.clipId} ${id}`)))
    // A shot left out in review is a line of its own, with the range it had: that is what comes back, and what is played.
    .flatMap((d): { d: CutPlan["dropped"][number]; shot?: { start: number; end: number }; line?: Place }[] => {
      if (!d.was?.length) return [{ d, line: spokenLine(table, d) }];
      const mine = outLines(table, d);
      return d.was.map((shot, n) => ({ d: { ...d, reason: mine[n]?.out?.reason ?? d.reason }, shot, line: mine[n] }));
    })
    .map(({ d, shot, line }): ReviewItem & { order: number } => {
      const rangeOf = (clipId: string, ids: string[]) => (shot ? { start: shot.start, end: shot.end } : wholeRange(clipId, ids));
      const entry = clips.get(d.clipId);
      const sentence = ctx.transcripts.get(d.clipId)?.sentences.find((s) => s.id === d.sentenceIds[0]) ?? null;
      return {
        key: uniqueKey(d.clipId, d.sentenceIds),
        clipId: d.clipId,
        file: fileOf(d.clipId),
        sentenceIds: d.sentenceIds,
        text: textOf(d.clipId, d.sentenceIds),
        state: "drop",
        ...(line && { id: line.id }),
        dropKind: entry ? DROP_KINDS[kind(entry.clip, d.sentenceIds.length ? sentence : null, d)].label : null,
        reason: d.reason,
        ...rangeOf(d.clipId, d.sentenceIds),
        cutAt: null,
        parts: [rangeOf(d.clipId, d.sentenceIds)],
        shots: ((r) => shotsIn(d.clipId, d.sentenceIds, r.start, r.end))(rangeOf(d.clipId, d.sentenceIds)),
        pauses: [],
        sheet: sheetOf(d.clipId, d.sentenceIds),
        takes: [],
        phrases: [],
        order: entry?.order ?? Number.MAX_SAFE_INTEGER,
      };
    });

  // Each left-out line goes after the latest line in the cut that was recorded before it (clip order, then time).
  const position = (x: { clipId: string; start: number }) => [clips.get(x.clipId)?.order ?? Number.MAX_SAFE_INTEGER, x.start] as const;
  const before = (a: readonly [number, number], b: readonly [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const after = new Map<number, typeof dropped>();
  for (const d of dropped) {
    let anchor = -1;
    kept.forEach((k, i) => before(position(k), position(d)) && (anchor = i));
    after.set(anchor, [...(after.get(anchor) ?? []), d]);
  }
  const strip = ({ order: _, ...item }: ReviewItem & { order: number }): ReviewItem => item;
  const sorted = (xs: typeof dropped = []) => [...xs].sort((a, b) => (before(position(a), position(b)) ? -1 : 1)).map(strip);
  const items = [...sorted(after.get(-1)), ...kept.flatMap((k, i) => [k, ...sorted(after.get(i))])];
  return { totalSec: plan.totalDurationSec, targetSec: plan.targetDurationSec, items };
}
