import type { Manifest } from "../manifest/schema.ts";
import type { CutPlan } from "../plan/schema.ts";
import type { FinishedClip } from "./read.ts";
import type { ComparedShot, AddedShot } from "./schema.ts";

type Range = [number, number];
const length = (rs: Range[]) => rs.reduce((s, [a, b]) => s + b - a, 0);
const and = (rs: Range[], [a, b]: Range): Range[] => rs.map(([x, y]): Range => [Math.max(x, a), Math.min(y, b)]).filter(([x, y]) => y > x);
const minus = (rs: Range[], [a, b]: Range): Range[] => rs.flatMap(([x, y]): Range[] => [[x, Math.min(y, a)], [Math.max(x, b), y]]).filter(([x, y]) => y > x + 1e-6);

/** Edges this close are the same: an editor puts them on its own frames. */
const SAME_SEC = 0.1;
/** This much of a shot still in the finished film (or half of it, if shorter) is the shot kept. */
const KEPT_SEC = 0.5;

/** A finished clip of the footage folder (`clipId`), or null: music videos, titles, stock. */
export interface Used extends FinishedClip {
  clipId: string | null;
}

/**
 * What became of each planned shot, and what the editor put in. A shot without speech counts where it can be seen: a
 * clip laid over it on a higher track hides it. A line counts where it plays, whatever lies over it.
 */
export function compareCut(plan: Pick<CutPlan, "segments" | "dropped" | "cutaways">, manifest: Pick<Manifest, "clips">, used: Used[]): { shots: ComparedShot[]; added: AddedShot[]; moved: number } {
  const nameOf = new Map(manifest.clips.map((c) => [c.id, c.relPath]));
  const planned = [
    ...plan.segments.map((s) => ({ ...s, kind: s.sentenceIds.length && !s.muted ? ("line" as const) : ("shot" as const) })),
    ...(plan.cutaways ?? []).map((s) => ({ ...s, kind: "broll" as const })),
  ];

  // What of each finished clip is heard (all of it) and seen (not under another clip of the footage), in its file's time.
  const items = used.map((u) => {
    const whole: Range[] = [[u.start, u.end]];
    const rate = (u.end - u.start) / (u.duration || 1);
    const over = used.filter((o) => o.clipId && o.lane > u.lane && o.at < u.at + u.duration && o.at + o.duration > u.at);
    const seen = over.reduce((rs, o) => minus(rs, [u.start + (o.at - u.at) * rate, u.start + (o.at + o.duration - u.at) * rate]), whole);
    return { ...u, whole, seen, free: whole, matched: false };
  });
  type Item = (typeof items)[number];

  const unheard = ({ i, u }: { i: number; u: Item }) => Number(planned[i]!.kind === "line" && !!u.silent);
  // The largest overlaps first, each second of the finished film given to one planned shot: a shot played twice in the
  // plan (a teaser) and once in the film was kept once. A silent clip goes to a line only when no shot wants it: the
  // teaser's muted words are not the line, but a line whose sound was detached still is.
  const pairs = planned
    .flatMap((p, i) => items.filter((u) => u.clipId === p.clipId).map((u) => ({ i, u, sec: length(and(p.kind === "line" ? u.whole : u.seen, [p.start, p.end])), far: Math.abs(i / planned.length - items.indexOf(u) / items.length) })))
    .filter((x) => x.sec > 0)
    .sort((a, b) => unheard(a) - unheard(b) || b.sec - a.sec || a.far - b.far);
  const got = planned.map(() => ({ sec: 0, most: 0, at: -1, items: [] as Item[] }));
  for (const { i, u } of pairs) {
    const p = planned[i]!;
    const part = and(p.kind === "line" ? u.free : u.free.flatMap((r) => and(u.seen, r)), [p.start, p.end]);
    if (!part.length) continue;
    const g = got[i]!;
    g.sec += length(part);
    g.items.push(u);
    // Where the shot stands: its largest part (planned neighbours may overlap by a few frames).
    if (length(part) > g.most) [g.most, g.at] = [length(part), items.indexOf(u)];
    for (const r of part) u.free = minus(u.free, r);
    u.matched = true;
  }

  const shots: ComparedShot[] = planned.map((p, i) => {
    const { sec, items: its } = got[i]!;
    const planSec = p.end - p.start;
    const kept = sec >= Math.min(KEPT_SEC, planSec / 2) - 1e-6;
    const cut = planSec - sec > SAME_SEC;
    const more = its.some((u) => length(u.free) > SAME_SEC);
    return {
      clipId: p.clipId, file: nameOf.get(p.clipId) ?? p.clipId, start: p.start, end: p.end, kind: p.kind, reason: p.reason,
      outcome: kept ? (cut && more ? "slipped" : cut ? "shorter" : more ? "longer" : "same") : "gone",
      keptSec: Math.round(sec * 1000) / 1000,
      ...("lessons" in p && p.lessons && { lessons: p.lessons }),
    };
  });
  const isKept = (i: number) => !["gone", "other part"].includes(shots[i]!.outcome);
  // Too little left of a shot to call it kept: the clip is then the editor's choice.
  for (const u of items) if (u.matched && !got.some((g, i) => isKept(i) && g.items.includes(u))) u.matched = false;

  const fresh = items.filter((u) => !u.matched && (!u.clipId || length(u.seen) > SAME_SEC));
  for (const s of shots) if (s.outcome === "gone" && fresh.some((u) => u.clipId === s.clipId)) s.outcome = "other part";
  const added: AddedShot[] = fresh.map((u) => ({
    clipId: u.clipId, file: u.clipId ? nameOf.get(u.clipId)! : u.path, start: u.start, end: u.end, at: u.at, lane: u.lane,
    leftOutBecause: plan.dropped.find((d) => d.clipId === u.clipId && !d.sentenceIds.length)?.reason ?? null,
  }));

  // Kept shots in the order of the film: the longest run that still follows the plan stays, the others were moved.
  const anchors = plan.segments.flatMap((_, i) => (isKept(i) ? [{ i, n: got[i]!.at }] : []));
  const best = anchors.map((_, k) => ({ len: 1, from: -1, k }));
  for (let k = 0; k < anchors.length; k++)
    for (let j = 0; j < k; j++) if (anchors[j]!.n <= anchors[k]!.n && best[j]!.len + 1 > best[k]!.len) best[k] = { len: best[j]!.len + 1, from: j, k };
  const run: typeof anchors = [];
  for (let b = [...best].sort((x, y) => y.len - x.len)[0]; b; b = best[b.from]) run.unshift(anchors[b.k]!);

  // Between two shots that stayed, what went and what came are taken as swapped, in order; the same clip first.
  const swap = (from: number, to: number, after: number, before: number) => {
    const went = plan.segments.map((_, i) => i).filter((i) => i > from && i < to && !isKept(i));
    const came = fresh.map((u, k) => ({ k, n: items.indexOf(u), clipId: u.clipId })).filter((x) => x.n > after && x.n < before && x.clipId);
    const take = (i: number, x: (typeof came)[number] | undefined) => {
      if (!x) return;
      shots[i]!.replacedBy = x.k;
      came.splice(came.indexOf(x), 1);
    };
    for (const i of went) take(i, came.find((x) => x.clipId === shots[i]!.clipId));
    for (const i of went) if (shots[i]!.replacedBy === undefined) take(i, came[0]);
  };
  let [from, after] = [-1, -1];
  for (const a of [...run, { i: plan.segments.length, n: items.length }]) {
    swap(from, a.i, after, a.n);
    [from, after] = [a.i, a.n];
  }
  return { shots, added, moved: anchors.length - run.length };
}
