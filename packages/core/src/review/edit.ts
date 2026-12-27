import { assemblePlan, newSegment, type Placed } from "../plan/assemble.ts";
import type { CutPlan, CutSegment, CutWords, Cutaway, Title } from "../plan/schema.ts";
import { paddedRange, sentenceRange, speechSpans, type Span } from "../plan/speech.ts";
import { validateCutPlan, type PlanContext } from "../plan/validate.ts";
import { findCutWords, plain, withCutWords } from "../plan/words.ts";
import type { EditBrief } from "../presets/schema.ts";
import type { Take } from "../takes/schema.ts";
import { relayMusic } from "../director/compile.ts";
import { planUnits, reviewModel } from "./model.ts";

/**
 * One change to the cut, from the review page or the AI director. `key` is a ReviewItem's; `take` an index into its
 * `takes`; `after` the key of the kept line to play it after (null: first); `pause` keeps `keepSec` of the pause
 * around `time` (seconds in the clip) between two lines that play in a row.
 */
export type ReviewEdit =
  | { op: "drop" | "keep" | "ok"; key: string; reason?: string }
  | { op: "take"; key: string; take: number; reason?: string }
  | { op: "move"; key: string; after: string | null }
  | { op: "pause"; clipId: string; time: number; keepSec: number }
  /** What is cut out of these sentences of a clip wherever they play: all of `whole` (only out of a longer range), and `cuts`. Made by `editPlan`. */
  | { op: "words"; clipId: string; sentenceIds: string[]; cuts: CutWords[]; whole: string[] }
  | { op: "cutaway"; over: Cutaway["over"]; clipId: string; start: number; end: number; reason: string }
  | { op: "no_cutaway"; over: Cutaway["over"] };

/**
 * Cuts words out of a kept line: `text` as the line says it, added to what is cut out of it already; or `phrases`, all
 * that is to be out (indices into the item's `phrases`; none brings every word back).
 */
export type WordsRequest = { op: "cut_words"; key: string; text: string } | { op: "cut_words"; key: string; phrases: number[] };

/** A caption or B-roll comes up at most this long before the words it is about. */
const LEAD_SEC = 0.5;

/** applyEdit, for edits that need the clip's sound first: where to cut words out is measured there. */
export async function editPlan(plan: CutPlan, ctx: PlanContext, workDir: string, edit: ReviewEdit | WordsRequest): Promise<CutPlan> {
  if (edit.op !== "cut_words") return applyEdit(plan, ctx, edit);
  const item = reviewModel(plan, ctx).items.find((i) => i.key === edit.key);
  if (!item || item.state === "drop") throw new Error(`No line "${edit.key}" in the cut.`);
  const { phrases } = item;
  if (!phrases.length) throw new Error("Words cannot be cut out of this line: only where whisper times speech phrase by phrase (Chinese; not English).");
  let out: Set<number>;
  if ("phrases" in edit) out = new Set(edit.phrases);
  else {
    out = new Set(phrases.flatMap((p, i) => (p.out ? [i] : [])));
    const runs: number[][] = [];
    for (let a = 0; a < phrases.length; a++)
      for (let b = a, said = ""; b < phrases.length && said.length < plain(edit.text).length; b++) {
        said += plain(phrases[b]!.text);
        if (said && said === plain(edit.text)) runs.push(Array.from({ length: b - a + 1 }, (_, k) => a + k));
      }
    if (runs.length !== 1) throw new Error(`${runs.length ? `The line says "${edit.text}" ${runs.length} times: give the words around it too` : `"${edit.text}" does not begin and end where the line can be cut`}. It can be cut at each |: ${phrases.map((p) => p.text).join(" | ")}`);
    for (const i of runs[0]!) out.add(i);
  }
  const cuts: CutWords[] = [];
  const whole: string[] = [];
  for (const id of item.sentenceIds) {
    const own = phrases.flatMap((p, i) => (p.sentenceId === id ? [i] : []));
    if (!own.length) continue;
    if (own.every((i) => out.has(i))) whole.push(id);
    else cuts.push(...(await findCutWords(ctx, workDir, item.clipId, id, new Set(own.flatMap((i, n) => (out.has(i) ? [n] : []))), plan.params.padSec)));
  }
  if (whole.length === item.sentenceIds.length) throw new Error("That is all the line says: leave the line out instead.");
  return applyEdit(plan, ctx, { op: "words", clipId: item.clipId, sentenceIds: item.sentenceIds, cuts, whole });
}

/**
 * Applies one edit and returns the new plan, made the way every plan is (assemblePlan shortens the pauses between
 * lines that now play in a row) and checked by the validator; throws on an edit that would make it invalid.
 * Segments next to the change get their padded edges back first, so a pause that no longer plays is not left cut short.
 */
export function applyEdit(input: CutPlan, context: PlanContext, edit: ReviewEdit): CutPlan {
  const plan = structuredClone(input);
  if (edit.op === "words") {
    const rest = (plan.cutWords ?? []).filter((w) => w.clipId !== edit.clipId || !edit.sentenceIds.includes(w.sentenceId));
    plan.cutWords = [...rest, ...edit.cuts];
    if (!plan.cutWords.length) delete plan.cutWords;
  }
  const ctx = withCutWords(context, plan);
  // B-roll over a line: set or taken away, all of the line's, or only the one at `at`; the segments stay as they are.
  if (edit.op === "cutaway" || edit.op === "no_cutaway") {
    const over = (c: Cutaway) => c.over.clipId === edit.over.clipId && c.over.sentenceId === edit.over.sentenceId && (edit.over.at === undefined || c.over.at === edit.over.at);
    const rest = (plan.cutaways ?? []).filter((c) => !over(c));
    if (edit.op === "no_cutaway" && rest.length === (plan.cutaways ?? []).length) throw new Error("There is no B-roll over that line, or none at that time.");
    const { op: _, ...cutaway } = edit;
    const cutaways = edit.op === "cutaway" ? [...rest, cutaway as Cutaway] : rest;
    if (cutaways.length) plan.cutaways = cutaways;
    else delete plan.cutaways;
    const problems = validateCutPlan(plan, ctx).filter((p) => p.at.startsWith("cutaways"));
    if (problems.length) throw new Error(`That B-roll does not fit: ${problems.map((p) => `${p.at}: ${p.message}`).join("; ")}`);
    return plan;
  }
  const items = reviewModel(plan, ctx).items;
  const find = (key: string) => {
    const found = items.find((i) => i.key === key);
    if (!found) throw new Error(`No line "${key}" in the plan; reload the page.`);
    return found;
  };
  const item = edit.op === "pause" || edit.op === "words" ? null : find(edit.key);
  const clips = new Map(ctx.manifest.clips.map((c) => [c.id, c]));
  const spans = new Map<string, Span[]>(Array.from(ctx.transcripts, ([id, t]) => [id, speechSpans(t)]));
  const pad = plan.params.padSec;
  const takes = new Map<string, Take>(ctx.takes.flatMap((g) => [g.best, ...g.alternatives].map((t) => [`${t.clipId} ${t.sentenceId}`, t] as const)));

  /** The span a segment plays, when it plays exactly one: pauses are shortened only between such neighbours. */
  const indexOf = (s: CutSegment) => {
    if (s.asShot) return -1;
    const own = spans.get(s.clipId) ?? [];
    const hits = own.flatMap((x, i) => (s.sentenceIds.includes(x.id) && x.end > s.start && x.start < s.end ? [i] : []));
    return hits.length === 1 ? hits[0]! : -1;
  };
  const placed: Placed[] = plan.segments.map((segment) => ({ index: indexOf(segment), segment }));
  /** The segments as they were, in order: a chapter is told by the shot it began at, not by its number. */
  const before = plan.segments.slice();
  const fresh = new Set<Placed>();
  /** Segments that play `ids` of a clip, one per spoken part; the whole clip when `ids` is empty and it has no speech. */
  const segmentsFor = (clipId: string, ids: string[], reason: string): Placed[] => {
    const clip = clips.get(clipId);
    if (!clip) throw new Error(`No clip "${clipId}" in the manifest.`);
    const own = spans.get(clipId) ?? [];
    const wanted = ids.length ? ids : [...new Set(own.map((s) => s.id))];
    if (!wanted.length) return [{ index: -1, segment: newSegment(clipId, [], 0, clip.durationSec, reason, 1) }];
    const out: Placed[] = [];
    own.forEach((span, index) => {
      if (!wanted.includes(span.id)) return;
      const { start, end } = paddedRange(own, index, pad, clip.durationSec);
      out.push({ index, segment: newSegment(clipId, [span.id], start, end, out.length ? `${reason} (Continued after a pause.)` : reason, 1) });
    });
    return out;
  };
  /** Puts `parts` in place of `count` segments at `at`, and marks them and their neighbours to be laid out again. */
  const splice = (at: number, count: number, parts: Placed[]) => {
    placed.splice(at, count, ...parts);
    for (const p of [placed[at - 1], ...parts, placed[at + parts.length]]) if (p) fresh.add(p);
  };
  const forget = (clipId: string, ids: string[]) => {
    plan.dropped = plan.dropped.flatMap((d) => {
      if (d.clipId !== clipId || !d.sentenceIds.length) return [d];
      const rest = d.sentenceIds.filter((id) => !ids.includes(id));
      return rest.length ? [{ ...d, sentenceIds: rest }] : [];
    });
  };
  const unitOf = (it: (typeof items)[number]) =>
    planUnits(plan).find((u) => {
      const s = plan.segments[u.first]!;
      return it.state !== "drop" && s.clipId === it.clipId && s.sentenceIds.join() === it.sentenceIds.join() && s.start === it.start;
    });
  const unit = item ? unitOf(item) : undefined;

  /**
   * A range kept as shot, without the words cut out of it: the pieces of it that still say something. `at`: its first
   * segment; earlier cuts, given back now, are where the next one goes on after them.
   */
  const reshoot = (at: number, whole: string[]): { count: number; parts: Placed[] } => {
    const first = placed[at]!.segment;
    const { clipId } = first;
    const near = (a: number, b: number) => Math.abs(a - b) < 0.0015;
    const was = (input.cutWords ?? []).filter((w) => w.clipId === clipId);
    let count = 1;
    let { start, end } = first;
    for (let n = placed[at + 1]?.segment; n?.asShot && n.clipId === clipId && was.some((w) => near(w.start, end) && near(w.end, n!.start)); n = placed[at + count]?.segment) {
      end = n.end;
      count++;
    }
    const ids = new Set(placed.slice(at, at + count).flatMap((p) => p.segment.sentenceIds));
    const said = speechSpans(ctx.said!.get(clipId)!);
    const duration = clips.get(clipId)!.durationSec;
    for (const w of was) {
      if (near(w.end, start)) start = Math.min(start, sentenceRange(said, w.sentenceId, pad, duration).start);
      if (near(w.start, end)) end = Math.max(end, sentenceRange(said, w.sentenceId, pad, duration).end);
    }
    const own = spans.get(clipId)!;
    const holes = (plan.cutWords ?? []).filter((w) => w.clipId === clipId).map((w) => ({ start: w.start, end: w.end }));
    for (const id of whole) {
      const mine = own.flatMap((s, i) => (s.id === id ? [i] : []));
      if (mine.length) holes.push({ start: mine[0]! ? paddedRange(own, mine[0]! - 1, pad, duration).end : 0, end: own[mine.at(-1)! + 1] ? paddedRange(own, mine.at(-1)! + 1, pad, duration).start : duration });
    }
    let pieces = [{ start, end }];
    for (const h of holes) pieces = pieces.flatMap((p) => (p.end <= h.start || p.start >= h.end ? [p] : [{ start: p.start, end: Math.min(p.end, h.start) }, { start: Math.max(p.start, h.end), end: p.end }].filter((x) => x.end > x.start)));
    const parts = pieces.flatMap((p): Placed[] => {
      const says = [...new Set(own.filter((s) => s.end > p.start + 0.0015 && s.start < p.end - 0.0015 && ids.has(s.id) && !whole.includes(s.id)).map((s) => s.id))];
      return says.length ? [{ index: -1, segment: { ...first, ...p, sentenceIds: says } }] : [];
    });
    for (const p of parts.slice(1)) {
      p.segment.alternatives = [];
      delete p.segment.transition;
    }
    return { count, parts };
  };

  if (edit.op === "words") {
    for (let i = 0; i < placed.length; ) {
      const s = placed[i]!.segment;
      if (s.clipId !== edit.clipId || s.muted || !s.sentenceIds.some((id) => edit.sentenceIds.includes(id))) {
        i++;
        continue;
      }
      let [count, parts] = [1, [] as Placed[]];
      if (s.asShot) ({ count, parts } = reshoot(i, edit.whole));
      else {
        while (placed[i + count]?.segment.clipId === s.clipId && !placed[i + count]!.segment.asShot && placed[i + count]!.segment.sentenceIds.join() === s.sentenceIds.join()) count++;
        const { transition, alternatives, ...same } = s;
        parts = segmentsFor(s.clipId, s.sentenceIds, s.reason).map(({ index, segment }, k) => ({ index, segment: { ...same, alternatives: k ? [] : alternatives, ...(!k && transition && { transition }), start: segment.start, end: segment.end, reason: segment.reason } }));
      }
      splice(i, count, parts);
      i += parts.length;
    }
    if (edit.whole.length) plan.dropped.push({ clipId: edit.clipId, sentenceIds: edit.whole, reason: "Cut out of a longer shot in review." });
  }

  if (edit.op === "ok") {
    if (!unit) throw new Error("Only a kept line can be marked as checked.");
    for (let i = unit.first; i <= unit.last; i++) plan.segments[i]!.review = false;
    return plan;
  }

  if (edit.op === "drop") {
    if (!unit) throw new Error("That line is already left out.");
    // Pieces no sentence names are remembered as they played: there is nothing else to make them from again.
    const was = item!.sentenceIds.length ? undefined : placed.slice(unit.first, unit.last + 1).map((p) => structuredClone(p.segment));
    splice(unit.first, unit.last - unit.first + 1, []);
    // Without sentences it would leave out the whole clip, which may still play elsewhere in the cut.
    if (item!.sentenceIds.length || !placed.some((p) => p.segment.clipId === item!.clipId))
      plan.dropped.push({ clipId: item!.clipId, sentenceIds: item!.sentenceIds, reason: edit.reason ?? "Left out in review.", ...(was && { was }) });
  } else if (edit.op === "keep") {
    if (item!.state !== "drop") throw new Error("That line is already in the cut.");
    const index = plan.dropped.findIndex((d) => d.clipId === item!.clipId && d.sentenceIds.join() === item!.sentenceIds.join() && d.reason === item!.reason);
    const [back] = plan.dropped.splice(index, 1);
    // After the kept line it is listed under, so it plays where it was recorded.
    const previous = items.slice(0, items.findIndex((i) => i.key === item!.key)).filter((i) => i.state !== "drop").at(-1);
    const units = planUnits(plan);
    const at = previous ? units[items.filter((i) => i.state !== "drop").indexOf(previous)]!.last + 1 : 0;
    // A shot left out in review comes back as the shot it was (its in and out, its length on the beat), where the list
    // shows it; anything else is made from its sentences, or is the whole clip.
    splice(at, 0, back?.was?.length ? back.was.map((segment) => ({ index: -1, segment })) : segmentsFor(item!.clipId, item!.sentenceIds, edit.reason ?? "Brought back in review."));
  } else if (edit.op === "move") {
    if (!unit) throw new Error("Only a line in the cut can be moved.");
    const target = edit.after === null ? null : find(edit.after);
    const targetUnit = target ? unitOf(target) : null;
    if (target && !targetUnit) throw new Error("Move it after a line that is in the cut.");
    if (targetUnit === unit) return input;
    const moving = placed.slice(unit.first, unit.last + 1);
    splice(unit.first, moving.length, []);
    const at = targetUnit ? placed.findIndex((p) => p.segment === plan.segments[targetUnit.last]) + 1 : 0;
    splice(at, 0, moving);
  } else if (edit.op === "pause") {
    // The gap between two spoken parts of the clip that holds `time`; it must play, so both sides are in the cut in a row.
    const own = spans.get(edit.clipId) ?? [];
    const i = own.findIndex((x, k) => k + 1 < own.length && edit.time >= x.end && edit.time <= own[k + 1]!.start);
    const beside = i < 0 ? [] : placed.flatMap((p, k) => (p.segment.clipId === edit.clipId && p.index === i && placed[k + 1]?.segment.clipId === edit.clipId && placed[k + 1]!.index === i + 1 ? [p, placed[k + 1]!] : []));
    for (const p of beside) fresh.add(p);
    if (!beside.length) throw new Error(`No pause at ${edit.time}s in ${edit.clipId} between two lines that play one after the other.`);
    const [from, to] = [own[i]!.end, own[i + 1]!.start];
    plan.keepPauses = [...plan.keepPauses.filter((k) => k.clipId !== edit.clipId || k.time < from || k.time > to), { clipId: edit.clipId, time: edit.time, keepSec: edit.keepSec }];
  } else if (edit.op === "take") {
    if (!unit) throw new Error("Only a kept line can change its take.");
    const first = plan.segments[unit.first]!;
    const chosen = first.alternatives[edit.take - 1];
    if (!chosen) return plan;
    if (plan.dropped.some((d) => d.clipId === chosen.clipId && !d.sentenceIds.length)) throw new Error(`${chosen.clipId} is left out as a whole clip; bring it back first.`);
    const own = spans.get(first.clipId) ?? [];
    const duration = clips.get(first.clipId)?.durationSec ?? first.end;
    const old = {
      clipId: first.clipId,
      sentenceIds: first.sentenceIds,
      start: sentenceRange(own, first.sentenceIds[0]!, pad, duration).start,
      end: sentenceRange(own, first.sentenceIds.at(-1)!, pad, duration).end,
      score: first.sentenceIds.length === 1 ? (takes.get(`${first.clipId} ${first.sentenceIds[0]}`)?.total ?? null) : null,
    };
    const take = chosen.sentenceIds.length === 1 ? takes.get(`${chosen.clipId} ${chosen.sentenceIds[0]}`) : undefined;
    const parts = segmentsFor(chosen.clipId, chosen.sentenceIds, `${edit.reason ?? "Take chosen in review."}${take ? ` ${take.reason}` : ""}`);
    parts[0]!.segment.alternatives = [old, ...first.alternatives.filter((a) => a !== chosen)];
    for (const p of parts) p.segment.takeRank = take?.rank ?? null;
    splice(unit.first, unit.last - unit.first + 1, parts);
    forget(chosen.clipId, chosen.sentenceIds);
    plan.dropped.push({ clipId: old.clipId, sentenceIds: old.sentenceIds, reason: "Another take was chosen in review." });
  }

  for (const p of fresh) {
    if (p.index < 0) continue;
    const clip = clips.get(p.segment.clipId)!;
    Object.assign(p.segment, paddedRange(spans.get(clip.id)!, p.index, pad, clip.durationSec));
  }
  const brief = { presetId: plan.briefPresetId, params: plan.params } as EditBrief;
  const assembled = assemblePlan({ placed, spans, brief, dropped: plan.dropped, keepPauses: plan.keepPauses, createdAt: plan.createdAt, changed: fresh, warnings: [] });
  // The director's B-roll suggestions stay; one over a line that is left out now is listed as such at export.
  // What an edit does not make again stays: the B-roll, the episode's clips, the music (laid again over the new length).
  // The length it was asked to be stays too: assemblePlan takes the brief's, and a montage's own (--length) is not there.
  const next: CutPlan = { ...plan, ...assembled, targetDurationSec: plan.targetDurationSec };
  // A caption on a moment of a shot goes when the cut no longer shows it (refused for it, such a line could not be left
  // out), and so does B-roll that was to begin on words that are cut out. One put just ahead of words that stay moves to them.
  const shows = (p: CutPlan, clipId: string, at: number) => p.segments.some((s) => s.clipId === clipId && s.start <= at && at < s.end);
  const moments = <T extends { over: Title["over"] | Cutaway["over"] }>(list: T[] | undefined): T[] | undefined => {
    const left = list?.flatMap((x) => {
      const { clipId, at, sentenceId } = x.over as { clipId: string; at?: number; sentenceId?: string };
      if (at === undefined || shows(next, clipId, at) || !shows(input, clipId, at)) return [x];
      const resumes = edit.op === "words" ? next.segments.find((s) => s.clipId === clipId && s.start > at && s.start <= at + LEAD_SEC && (!sentenceId || s.sentenceIds.includes(sentenceId))) : undefined;
      return resumes ? [{ ...x, over: { ...x.over, at: resumes.start } }] : [];
    });
    return left?.length ? left : undefined;
  };
  next.titles = moments(next.titles);
  if (!next.titles) delete next.titles;
  if (edit.op === "words") next.cutaways = moments(next.cutaways);
  if (!next.cutaways) delete next.cutaways;
  // A chapter begins at the shot it began at, wherever that is now; if that shot is gone, at the next one that stays.
  // Two chapters that would begin at one shot: the later one (the day the shot is from).
  if (next.chapters) {
    const now = new Map(placed.map((p, i) => [p.segment, i]));
    const moved = new Map<number, string>();
    for (const c of next.chapters) {
      const at = before.slice(c.segment).map((s) => now.get(s)).find((i) => i !== undefined);
      if (at !== undefined) moved.set(at, c.title);
    }
    next.chapters = [...moved].sort((a, b) => a[0] - b[0]).map(([segment, title]) => ({ segment, title }));
    if (!next.chapters.length) delete next.chapters;
  }
  // A line that now comes first has nothing to dissolve from.
  delete next.segments[0]?.transition;
  relayMusic(next);
  const problems = validateCutPlan(next, ctx).filter((p) => p.code !== "missing_alternatives");
  if (problems.length) throw new Error(`That change would break the plan: ${problems.map((p) => `${p.at}: ${p.message}`).join("; ")}`);
  return next;
}
