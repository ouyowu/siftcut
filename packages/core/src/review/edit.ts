import { assemblePlan, newSegment, type Placed } from "../plan/assemble.ts";
import type { CutPlan, CutSegment, Cutaway } from "../plan/schema.ts";
import { paddedRange, sentenceRange, speechSpans, type Span } from "../plan/speech.ts";
import { validateCutPlan, type PlanContext } from "../plan/validate.ts";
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
  | { op: "cutaway"; over: Cutaway["over"]; clipId: string; start: number; end: number; reason: string }
  | { op: "no_cutaway"; over: Cutaway["over"] };

/**
 * Applies one edit and returns the new plan, made the way every plan is (assemblePlan shortens the pauses between
 * lines that now play in a row) and checked by the validator; throws on an edit that would make it invalid.
 * Segments next to the change get their padded edges back first, so a pause that no longer plays is not left cut short.
 */
export function applyEdit(input: CutPlan, ctx: PlanContext, edit: ReviewEdit): CutPlan {
  const plan = structuredClone(input);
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
  const item = edit.op === "pause" ? null : find(edit.key);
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

  if (edit.op === "ok") {
    if (!unit) throw new Error("Only a kept line can be marked as checked.");
    for (let i = unit.first; i <= unit.last; i++) plan.segments[i]!.review = false;
    return plan;
  }

  if (edit.op === "drop") {
    if (!unit) throw new Error("That line is already left out.");
    splice(unit.first, unit.last - unit.first + 1, []);
    // Without sentences it would leave out the whole clip, which may still play elsewhere in the cut.
    if (item!.sentenceIds.length || !placed.some((p) => p.segment.clipId === item!.clipId))
      plan.dropped.push({ clipId: item!.clipId, sentenceIds: item!.sentenceIds, reason: edit.reason ?? "Left out in review." });
  } else if (edit.op === "keep") {
    if (item!.state !== "drop") throw new Error("That line is already in the cut.");
    const index = plan.dropped.findIndex((d) => d.clipId === item!.clipId && d.sentenceIds.join() === item!.sentenceIds.join() && d.reason === item!.reason);
    plan.dropped.splice(index, 1);
    // After the kept line it is listed under, so it plays where it was recorded.
    const previous = items.slice(0, items.findIndex((i) => i.key === item!.key)).filter((i) => i.state !== "drop").at(-1);
    const units = planUnits(plan);
    const at = previous ? units[items.filter((i) => i.state !== "drop").indexOf(previous)]!.last + 1 : 0;
    splice(at, 0, segmentsFor(item!.clipId, item!.sentenceIds, edit.reason ?? "Brought back in review."));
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
    const plays = i >= 0 && placed.some((p, k) => p.segment.clipId === edit.clipId && p.index === i && placed[k + 1]?.segment.clipId === edit.clipId && placed[k + 1]!.index === i + 1);
    if (!plays) throw new Error(`No pause at ${edit.time}s in ${edit.clipId} between two lines that play one after the other.`);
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
  const assembled = assemblePlan({ placed, spans, brief, dropped: plan.dropped, keepPauses: plan.keepPauses, createdAt: plan.createdAt, warnings: [] });
  // The director's B-roll suggestions stay; one over a line that is left out now is listed as such at export.
  // What an edit does not make again stays: the B-roll, the episode's clips, the music (laid again over the new length).
  const next: CutPlan = { ...plan, ...assembled };
  // A line that now comes first has nothing to dissolve from.
  delete next.segments[0]?.transition;
  relayMusic(next);
  const problems = validateCutPlan(next, ctx).filter((p) => p.code !== "missing_alternatives");
  if (problems.length) throw new Error(`That change would break the plan: ${problems.map((p) => `${p.at}: ${p.message}`).join("; ")}`);
  return next;
}
