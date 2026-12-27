import { createHash } from "node:crypto";
import type { CutPlan, CutSegment } from "../plan/schema.ts";

/**
 * One line of the plan's table of places: a piece of the cut, in the cut or left out of it, at its place among all
 * of them. The table is whole: a piece left out keeps its line, where it was, marked `out`. So leaving out and
 * keeping again change one mark and no order; a move moves a line among all the lines, left out or not. A chapter
 * that begins at a piece and a dissolve held back for it are on its line, and go where it goes.
 */
export type Place = NonNullable<CutPlan["places"]>["table"][number];

const sig = (s: { clipId: string; start: number; end: number }) => `${s.clipId} ${s.start} ${s.end}`;
const shown = (s: { clipId: string; start: number; end: number }) => ({ clipId: s.clipId, start: s.start, end: s.end });

/** Chapters as the plan carries them, worked out from the table: each at the first piece in the cut at or after its line. */
export function chaptersOf(table: Place[]): { chapters: NonNullable<CutPlan["chapters"]>; from: Place[] } {
  const at = new Map<number, Place>();
  table.forEach((p, n) => {
    if (p.chapter === undefined) return;
    const then = table.slice(n).findIndex((q) => !q.out);
    // Two that would begin at one piece: the later one (the day the piece is from).
    if (then >= 0) at.set(table.slice(0, n + then).filter((q) => !q.out).length, p);
  });
  const sorted = [...at].sort((a, b) => a[0] - b[0]);
  return { chapters: sorted.map(([segment, p]) => ({ segment, title: p.chapter! })), from: sorted.map(([, p]) => p) };
}

/**
 * The table of a plan, made to fit the plan as it is now. A plan without one gets it from the order it is in. One
 * that another program has changed since (the AI director replacing a shot where it stands, a cut put in another
 * order, a plan made anew) keeps what still holds: a piece replaced where it stands keeps its line; pieces found
 * again by what they show keep theirs; pieces left out stay after the piece they were after. `recorded` orders the
 * clips as they were recorded, for a piece 0.1.8 left out without saying where.
 */
export function readPlaces(plan: CutPlan, recorded: (clipId: string) => number = () => 0): Place[] {
  let table: Place[] = structuredClone(plan.places?.table ?? []);
  const used = new Set(table.map((p) => p.id));
  let count = 0;
  const fresh = (s: { clipId: string; start: number; end: number }): Place => {
    let id: string;
    do id = `p${++count}`;
    while (used.has(id));
    used.add(id);
    return { id, ...shown(s) };
  };
  const segs = plan.segments;
  const kept = table.filter((p) => !p.out);
  const off = kept.length === segs.length ? kept.flatMap((p, n) => (sig(p) === sig(segs[n]!) ? [] : [n])) : null;
  if (off?.length && off.every((n) => !off.some((m) => m !== n && sig(kept[n]!) === sig(segs[m]!)))) {
    // Replaced where they stand: the same lines show other footage.
    for (const n of off) Object.assign(kept[n]!, shown(segs[n]!));
  } else if (!off || off.length) {
    // Another order, or other pieces: each piece of the plan takes the line of the first unused one that shows the
    // same; a piece left out stays after the piece in the cut it was after (or first).
    const pool: (Place | null)[] = kept.slice();
    const lines = segs.map((s) => {
      const n = pool.findIndex((p) => p && sig(p) === sig(s));
      if (n < 0) return fresh(s);
      const p = pool[n]!;
      pool[n] = null;
      return p;
    });
    const stays = new Set(lines);
    const after = new Map<Place, Place | null>();
    let last: Place | null = null;
    for (const p of table) {
      if (p.out) after.set(p, last);
      else if (stays.has(p)) last = p;
    }
    const outs = table.filter((p) => p.out);
    table = [...outs.filter((p) => after.get(p) === null), ...lines.flatMap((p) => [p, ...outs.filter((o) => after.get(o) === p)])];
  }
  // Pieces left out are those the plan remembers (`dropped[].was`): a line whose piece it no longer has goes; a piece
  // without a line (0.1.8 wrote it, with no place) gets one where the list shows it, after what was recorded before it.
  // What `dropped` says of a piece left out is what counts (a user may have changed its reason or its framing in
  // the file); the table says where it is. An entry's reason is its first piece's; where the two differ the entry was
  // edited by hand, and its reason is taken.
  const remembered = plan.dropped.flatMap((d) => (d.was ?? []).map((piece, n) => ({ piece, reason: d.reason, first: n === 0 })));
  // A spoken line a human left out has its line as long as `dropped` still names its sentences (another take chosen,
  // a plan made anew: then it is no longer left out in that way, and its line goes).
  const named = (piece: CutSegment) => plan.dropped.some((d) => !d.was && d.clipId === piece.clipId && piece.sentenceIds.every((id) => d.sentenceIds.includes(id)));
  table = table.filter((p) => {
    if (!p.out) return true;
    if (p.out.piece.sentenceIds.length) return named(p.out.piece);
    const n = remembered.findIndex((r) => sig(r.piece) === sig(p));
    if (n < 0) return false;
    const [r] = remembered.splice(n, 1);
    p.out = { piece: r!.piece, reason: r!.first ? r!.reason : p.out.reason };
    return true;
  });
  // (Several in one gap: in the order they were recorded, as the list shows them, not the order they were left out in.)
  const place = (s: { clipId: string; start: number }) => [recorded(s.clipId), s.start] as const;
  remembered.sort((a, b) => place(a.piece)[0] - place(b.piece)[0] || place(a.piece)[1] - place(b.piece)[1]);
  for (const r of remembered) {
    const before = (p: Place) => recorded(p.clipId) < recorded(r.piece.clipId) || (recorded(p.clipId) === recorded(r.piece.clipId) && p.start < r.piece.start);
    let at = 0;
    table.forEach((p, n) => !p.out && before(p) && (at = n + 1));
    while (table[at]?.out) at++;
    table.splice(at, 0, { ...fresh(r.piece), out: { piece: r.piece, reason: r.reason } });
  }
  // Chapters: what the plan shows is what counts. Titles changed by hand are taken; chapters that begin elsewhere
  // than the table says (another program set them) are taken as they stand.
  const { chapters, from } = chaptersOf(table);
  const have = plan.chapters ?? [];
  if (JSON.stringify(chapters) !== JSON.stringify(have)) {
    if (chapters.length === have.length && chapters.every((c, n) => c.segment === have[n]!.segment)) from.forEach((p, n) => (p.chapter = have[n]!.title));
    else {
      for (const p of table) delete p.chapter;
      const lines = table.filter((p) => !p.out);
      for (const c of have) if (lines[c.segment]) lines[c.segment]!.chapter = c.title;
    }
  }
  return table;
}

/** The table as it is saved with `segments` (its lines in the cut are theirs, in order), and `dropped` as it follows from it. */
export function writePlaces(plan: CutPlan, table: Place[]): void {
  const lines = table.filter((p) => !p.out);
  lines.forEach((p, n) => Object.assign(p, shown(plan.segments[n]!)));
  for (const p of table) if (p.out) Object.assign(p, shown(p.out.piece));
  plan.places = { of: createHash("sha1").update(lines.map(sig).join("|")).digest("hex").slice(0, 16), table };
  // What is left out of a clip in review, as `dropped` says it (0.1.8 reads this): one entry for the clip, its
  // pieces in the table's order. Each piece's own reason is on its line.
  const whole = plan.dropped.filter((d) => !d.was);
  // (Spoken lines left out are in `dropped` by their sentences already.)
  const outs = table.filter((p) => p.out && !p.out.piece.sentenceIds.length);
  const clips = [...new Set(outs.map((p) => p.clipId))];
  // What else the clip's entry says (`badFootage`, and whatever the schema gives it later) stays as it is.
  const had = new Map(plan.dropped.filter((d) => d.was).map((d) => [d.clipId, d]));
  plan.dropped = [...whole, ...clips.map((clipId) => {
    const mine = outs.filter((p) => p.clipId === clipId);
    return { ...had.get(clipId), clipId, sentenceIds: [], reason: mine[0]!.out!.reason, was: mine.map((p) => p.out!.piece) };
  })];
  const { chapters } = chaptersOf(table);
  if (chapters.length) plan.chapters = chapters;
  else delete plan.chapters;
}

/** The line of each piece `dropped[].was` remembers, in that order: the first unused line that is out and shows the same. */
export function outLines(table: Place[], d: CutPlan["dropped"][number]): (Place | undefined)[] {
  const pool = table.filter((p) => p.out && p.clipId === d.clipId && !p.out.piece.sentenceIds.length);
  return (d.was ?? []).map((w: CutSegment) => {
    const n = pool.findIndex((p) => sig(p) === sig(w));
    return n < 0 ? undefined : pool.splice(n, 1)[0];
  });
}

/** The line of a spoken line a human left out (`dropped` names its sentences), if it has one. */
export const spokenLine = (table: Place[], d: CutPlan["dropped"][number]): Place | undefined =>
  d.was || !d.sentenceIds.length ? undefined : table.find((p) => p.out && p.out.piece.clipId === d.clipId && p.out.piece.sentenceIds.join() === d.sentenceIds.join());

/**
 * A dissolve stays its piece's own. Where it cannot be used (its piece is first, or the pieces now beside it have no
 * footage left for it) it is held back on its line, and given back as soon as it fits: after an edit in the review
 * page, and after the AI director has put other footage where a piece stands. Returns the pieces (by their number
 * in the cut) whose dissolve was held back this time.
 */
export function settleDissolves(plan: CutPlan, table: Place[], unfit: (plan: CutPlan) => number[]): number[] {
  const lines = table.filter((p) => !p.out);
  const held: number[] = [];
  const hold = (n: number) => {
    lines[n]!.dissolve = plan.segments[n]!.transition!;
    delete plan.segments[n]!.transition;
    held.push(n);
  };
  if (plan.segments[0]?.transition) hold(0);
  for (let tries = 0; tries < plan.segments.length; tries++) {
    const n = unfit(plan).find((i) => i > 0 && plan.segments[i]?.transition);
    if (n === undefined) break;
    hold(n);
  }
  lines.forEach((line, n) => {
    if (!line.dissolve) return;
    // A piece that has a dissolve again (given by hand, or by the director) needs no held one.
    if (n > 0 && !plan.segments[n]!.transition) {
      plan.segments[n]!.transition = line.dissolve;
      if (unfit(plan).includes(n)) return void delete plan.segments[n]!.transition;
    } else if (n === 0 || !plan.segments[n]!.transition) return;
    delete line.dissolve;
  });
  return held.filter((n) => lines[n]!.dissolve);
}
