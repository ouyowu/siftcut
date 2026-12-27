import type { Manifest } from "../manifest/schema.ts";
import type { TakeGroup } from "../takes/schema.ts";
import type { Transcript } from "../transcribe/schema.ts";
import { checkOutline } from "../series/check.ts";
import type { Episode } from "../series/schema.ts";
import type { CutPlan, KeepPause } from "./schema.ts";
import { speechSpans, type Span } from "./speech.ts";
import { phrasesOf, stillSays, withCutWords } from "./words.ts";

export interface PlanProblem {
  code:
    | "unknown_clip"
    | "unknown_sentence"
    | "bad_range"
    | "cuts_sentence"
    | "partial_sentence"
    | "wrong_sentences"
    | "unaccounted"
    | "kept_and_dropped"
    | "missing_alternatives"
    | "pause_not_kept"
    | "outline"
    | "cut_words"
    | "wrong_total";
  /** Where in the plan, e.g. "segments[3]". */
  at: string;
  message: string;
}

export interface PlanContext {
  manifest: Manifest;
  transcripts: ReadonlyMap<string, Transcript>;
  /** The transcripts as they are on disk, when `transcripts` leaves out the words a plan cuts out (withCutWords). */
  said?: ReadonlyMap<string, Transcript>;
  takes: TakeGroup[];
  /** The outline of the episode these clips are for, when the folder is one of a series. */
  outline?: Episode | null;
}

/** Times are rounded to milliseconds. */
const EPS = 0.0015;

/**
 * Checks a plan (from the rules, a director or a human) against the footage. Schema errors, such as a missing
 * reason or confidence, are caught earlier by `CutPlanSchema`. Returns every problem; an empty list means valid.
 */
export function validateCutPlan(plan: CutPlan, context: PlanContext): PlanProblem[] {
  const ctx = withCutWords(context, plan);
  const problems: PlanProblem[] = [];
  // A montage cuts pictures to music: speech may be cut anywhere, so only clips and ranges are checked.
  const speech = plan.kind !== "montage";
  const add = (code: PlanProblem["code"], at: string, message: string) => problems.push({ code, at, message });
  const clips = new Map(ctx.manifest.clips.map((c) => [c.id, c]));
  const spans = new Map<string, Span[]>(Array.from(ctx.transcripts, ([id, t]) => [id, speechSpans(t)]));
  const key = (clipId: string, sentenceId: string) => JSON.stringify([clipId, sentenceId]);

  /** Positions of the spans (sentences or parts of them) that a range plays. */
  const playedParts = (r: { clipId: string; start: number; end: number }) =>
    (spans.get(r.clipId) ?? []).flatMap((s, i) => (s.end <= r.start + EPS || s.start >= r.end - EPS ? [] : [i]));

  // Sentences the plan leaves out (the director's or a summary's: noise, whisper's inventions).
  const leftOut = new Set(plan.dropped.flatMap((d) => d.sentenceIds.map((id) => key(d.clipId, id))));

  /**
   * A range must play exactly the sentences it lists, and cut them only at their measured pauses. A muted range plays
   * no sound, so its sentences do not matter; one the director kept as shot may run over sentences the plan leaves out.
   */
  const checkRange = (r: { clipId: string; sentenceIds: string[]; start: number; end: number; muted?: boolean; asShot?: boolean }, at: string) => {
    const clip = clips.get(r.clipId);
    if (!clip) return add("unknown_clip", at, `no clip "${r.clipId}" in the manifest`);
    if (r.end <= r.start || r.end > clip.durationSec + EPS) add("bad_range", at, `${r.start}–${r.end} is not a range within the clip (0–${clip.durationSec})`);
    if (!speech || r.muted) return;
    const all = spans.get(r.clipId) ?? [];
    for (const id of r.sentenceIds) if (!all.some((s) => s.id === id)) add("unknown_sentence", at, `clip ${r.clipId} has no sentence "${id}"`);
    const parts = playedParts(r).filter((i) => !(r.asShot && leftOut.has(key(r.clipId, all[i]!.id)) && !r.sentenceIds.includes(all[i]!.id)));
    const inside = [...new Set(parts.map((i) => all[i]!.id))];
    for (const id of r.sentenceIds) if (all.some((s) => s.id === id) && !inside.includes(id)) add("wrong_sentences", at, `lists ${id} but does not play it`);
    for (const s of parts.map((i) => all[i]!)) {
      if (s.start < r.start - EPS || s.end > r.end + EPS) add("cuts_sentence", at, `cuts into ${s.id}, which is spoken at ${s.start}–${s.end}`);
      if (!r.sentenceIds.includes(s.id)) add("wrong_sentences", at, `plays ${s.id} but does not list it`);
    }
    const listed = r.sentenceIds.filter((id) => inside.includes(id));
    if (listed.join() !== inside.filter((id) => listed.includes(id)).join()) add("wrong_sentences", at, "lists its sentences out of order or more than once");
  };

  const played = plan.segments.map((s) => (speech && !s.muted ? playedParts(s) : []));
  // One problem per sentence and place, however many of its parts are missing there.
  played.forEach((parts, j) => {
    const s = plan.segments[j]!;
    const all = spans.get(s.clipId) ?? [];
    const joins = (k: number, part: number | undefined, i: number) => plan.segments[k]?.clipId === s.clipId && part === i;
    const [first, last] = [parts[0], parts.at(-1)];
    // A stretch the director kept as shot may begin or end at a pause inside a sentence: the words beyond are left out
    // (a line's trailing chatter, searching through a rack).
    if (first === undefined || last === undefined || s.asShot) return;
    const startsLate = all[first - 1]?.id === all[first]!.id && !joins(j - 1, played[j - 1]?.at(-1), first - 1);
    const endsEarly = all[last + 1]?.id === all[last]!.id && !joins(j + 1, played[j + 1]?.[0], last + 1);
    for (const id of new Set([...(startsLate ? [all[first]!.id] : []), ...(endsEarly ? [all[last]!.id] : [])]))
      add("partial_sentence", `segments[${j}]`, `plays only part of ${id}: the rest must come right before or after it`);
  });

  const kept = new Set<string>();
  const keptClips = new Set<string>();
  plan.segments.forEach((s, i) => {
    if (s.transition) {
      // A dissolve borrows half its length from each side of the cut: both files must have it.
      const prev = plan.segments[i - 1];
      const half = s.transition.sec / 2;
      if (!prev) add("bad_range", `segments[${i}].transition`, "the first segment has nothing to dissolve from");
      else if (prev.end + half > (clips.get(prev.clipId)?.durationSec ?? 0) + EPS || s.start - half < -EPS)
        add("bad_range", `segments[${i}].transition`, `a ${s.transition.sec} s dissolve needs ${half} s more of ${prev.clipId} after ${prev.end} and of ${s.clipId} before ${s.start}`);
    }
    checkRange(s, `segments[${i}]`);
    s.alternatives.forEach((a, k) => checkRange(a, `segments[${i}].alternatives[${k}]`));
    keptClips.add(s.clipId);
    for (const id of s.sentenceIds) kept.add(key(s.clipId, id));
  });

  const droppedSentences = new Set<string>();
  const droppedClips = new Set<string>();
  plan.dropped.forEach((d, i) => {
    const at = `dropped[${i}]`;
    if (!clips.has(d.clipId)) return add("unknown_clip", at, `no clip "${d.clipId}" in the manifest`);
    // Shots left out in review (`was`) while other shots of the clip still play: not the whole clip.
    const shots = !!d.was?.length && keptClips.has(d.clipId);
    if (!d.sentenceIds.length && !shots) droppedClips.add(d.clipId);
    for (const id of d.sentenceIds) {
      if (!spans.get(d.clipId)?.some((s) => s.id === id)) add("unknown_sentence", at, `clip ${d.clipId} has no sentence "${id}"`);
      droppedSentences.add(key(d.clipId, id));
      if (kept.has(key(d.clipId, id))) add("kept_and_dropped", at, `${d.clipId} ${id} is also in segments`);
    }
    if (!d.sentenceIds.length && !shots && keptClips.has(d.clipId)) add("kept_and_dropped", at, `${d.clipId} is dropped whole but also in segments`);
  });

  // Nothing may disappear without a reason.
  for (const clip of ctx.manifest.clips) {
    if (droppedClips.has(clip.id) || (plan.clips && !plan.clips.includes(clip.id))) continue;
    const all = spans.get(clip.id) ?? [];
    if (speech) for (const id of new Set(all.map((s) => s.id))) if (!kept.has(key(clip.id, id)) && !droppedSentences.has(key(clip.id, id))) add("unaccounted", clip.id, `sentence ${id} is neither kept nor dropped`);
    if ((!all.length || !speech) && !keptClips.has(clip.id) && !plan.cutaways?.some((c) => c.clipId === clip.id)) add("unaccounted", clip.id, "the clip is neither kept nor dropped");
  }

  // The other takes of a kept line must stay available to swap in.
  if (speech && plan.params.dropRetakes) {
    for (const g of ctx.takes) {
      const members = [g.best, ...g.alternatives].map((t) => ({ t, id: key(t.clipId, t.sentenceId) }));
      const at = plan.segments.findIndex((s) => members.some((m) => s.sentenceIds.some((id) => key(s.clipId, id) === m.id)));
      if (at < 0) continue;
      const offered = new Set(
        plan.segments
          .filter((s) => s.sentenceIds.some((id) => members.some((m) => m.id === key(s.clipId, id))))
          .flatMap((s) => s.alternatives.flatMap((a) => a.sentenceIds.map((id) => key(a.clipId, id)))),
      );
      const lost = members.filter((m) => !kept.has(m.id) && !offered.has(m.id));
      if (lost.length) add("missing_alternatives", `segments[${at}]`, `"${g.line}" was recorded ${members.length} times, but these takes are not in alternatives: ${lost.map((m) => `${m.t.clipId} ${m.t.sentenceId}`).join(", ")}`);
    }
  }

  // A marked pause between two spans that play in a row must be as long as the mark says.
  const markOf = new Map<string, { k: KeepPause; i: number; before: Span; after: Span }>();
  plan.keepPauses.forEach((k, n) => {
    if (!clips.has(k.clipId)) return add("unknown_clip", `keepPauses[${n}]`, `no clip "${k.clipId}" in the manifest`);
    const all = spans.get(k.clipId) ?? [];
    const i = all.findIndex((s, j) => j + 1 < all.length && k.time >= s.end && k.time <= all[j + 1]!.start);
    if (i < 0) return;
    markOf.set(JSON.stringify([k.clipId, i]), { k, i, before: all[i]!, after: all[i + 1]! });
  });
  for (const { k, i, before, after } of markOf.values()) {
    const gap = after.start - before.end;
    const wanted = Math.min(gap, k.keepSec ?? gap);
    const check = (j: number, keptSec: number) => {
      if (Math.abs(keptSec - wanted) > 2 * EPS) add("pause_not_kept", `segments[${j}]`, `${wanted.toFixed(2)}s of the pause at ${before.end}–${after.start} is marked to keep, but the cut keeps ${keptSec.toFixed(2)}s`);
    };
    plan.segments.forEach((s, j) => {
      if (s.clipId !== k.clipId) return;
      const next = plan.segments[j + 1];
      if (played[j]!.includes(i) && played[j]!.includes(i + 1)) check(j, gap);
      else if (played[j]!.at(-1) === i && next?.clipId === k.clipId && played[j + 1]![0] === i + 1) check(j, s.end - before.end + after.start - next.start);
    });
  }

  (plan.cutaways ?? []).forEach((c, i) => {
    const at = `cutaways[${i}]`;
    if (!clips.has(c.over.clipId)) add("unknown_clip", at, `no clip "${c.over.clipId}" in the manifest`);
    else if (!spans.get(c.over.clipId)?.some((s) => s.id === c.over.sentenceId)) add("unknown_sentence", `${at}.over`, `clip ${c.over.clipId} has no sentence "${c.over.sentenceId}"`);
    else if (c.over.at !== undefined) {
      const line = spans.get(c.over.clipId)!.filter((s) => s.id === c.over.sentenceId);
      const [from, to] = [line[0]!.start, line.at(-1)!.end];
      if (c.over.at < from - EPS || c.over.at >= to) add("bad_range", `${at}.over`, `${c.over.at} is not inside ${c.over.sentenceId}, spoken at ${from}–${to}`);
    }
    const clip = clips.get(c.clipId);
    if (!clip) add("unknown_clip", at, `no clip "${c.clipId}" in the manifest`);
    else if (c.end <= c.start || c.end > clip.durationSec + EPS) add("bad_range", at, `${c.start}–${c.end} is not a range within the clip (0–${clip.durationSec})`);
  });

  (plan.cutWords ?? []).forEach((w, i) => {
    const t = ctx.said!.get(w.clipId);
    const s = t?.sentences.find((x) => x.id === w.sentenceId);
    if (!t || !s || !stillSays(phrasesOf(t, s), w)) add("cut_words", `cutWords[${i}]`, `${w.clipId} ${w.sentenceId} no longer says "${w.text}" there (transcribed again?): take it out of cutWords and cut the words again`);
  });

  (plan.zooms ?? []).forEach((zoom, i) => {
    const clip = clips.get(zoom.clipId);
    if (!clip) add("unknown_clip", `zooms[${i}]`, `no clip "${zoom.clipId}" in the manifest`);
    else if (zoom.end <= zoom.start || zoom.end > clip.durationSec + EPS) add("bad_range", `zooms[${i}]`, `${zoom.start}–${zoom.end} is not a range within the clip (0–${clip.durationSec})`);
  });
  for (const [name, list] of [["titles", (plan.titles ?? []).map((t) => t.over)], ["subtitles", plan.subtitles ?? []]] as const)
    list.forEach((l, i) => {
      if (!clips.has(l.clipId)) add("unknown_clip", `${name}[${i}]`, `no clip "${l.clipId}" in the manifest`);
      else if ("at" in l) {
        if (!plan.segments.some((s) => s.clipId === l.clipId && s.start <= l.at && l.at < s.end)) add("bad_range", `${name}[${i}]`, `the cut does not show ${l.clipId} at ${l.at} s`);
      }
      else if (!spans.get(l.clipId)?.some((s) => s.id === l.sentenceId)) add("unknown_sentence", `${name}[${i}]`, `clip ${l.clipId} has no sentence "${l.sentenceId}"`);
    });

  if (ctx.outline) for (const p of checkOutline(plan, ctx.outline, ctx.manifest)) add("outline", p.at, p.message);

  const total = plan.segments.reduce((sum, s) => sum + s.end - s.start, 0);
  if (Math.abs(total - plan.totalDurationSec) > 0.01) add("wrong_total", "totalDurationSec", `is ${plan.totalDurationSec}, but the segments add up to ${total.toFixed(3)}`);
  return problems;
}
