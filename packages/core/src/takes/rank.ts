import { scoreTake, type TakeInput } from "./score.ts";
import type { Take, TakeGroup, TakeSettings } from "./schema.ts";

type Scored = Omit<Take, "rank" | "reason" | "mark">;
type Marked = Scored & { mark: Take["mark"]; cue: string | null };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What counts against a take, in words. `best` adds the comparison for takes that lost. */
function explain(t: Scored, s: TakeSettings, best?: Scored): string {
  const m = t.measures;
  const issues: string[] = [];
  if (m.abandoned) issues.push("stops before the end of the line");
  else if (m.coverage < s.completeAt) issues.push(`says ${Math.round(m.coverage * 100)}% of the line`);
  if (m.truncated) issues.push("may be cut off at the edge of the clip");
  if (m.fillers.length) issues.push(`${plural(m.fillers.length, "filler")} (${m.fillers.join(", ")})`);
  if (m.stutters.length) issues.push(`${plural(m.stutters.length, "repeat")} (${m.stutters.join(", ")})`);
  if (m.pauses) issues.push(plural(m.pauses, "pause"));
  if (m.clippedRatio !== null && m.clippedRatio >= s.clippedRatio) issues.push("distorted audio");
  if (best) {
    for (const key of ["audio", "picture"] as const) {
      const [mine, theirs] = [t.scores[key], best.scores[key]];
      if (mine !== null && theirs !== null && theirs - mine >= s.closeMargin) issues.push(`weaker ${key} (${mine.toFixed(2)} vs ${theirs.toFixed(2)})`);
    }
  }
  return issues.join(", ") || "complete and fluent";
}

const MARK_ORDER = { keep: 0, none: 1, cut: 2 };
const markOrder = (t: Marked) => MARK_ORDER[t.mark ?? "none"];

/**
 * Ranks the takes of one line. What was said on set comes first: a take marked "keep that" wins, one marked "cut
 * that" loses. Then complete takes come before incomplete ones, the higher total wins, and an exact tie goes to the
 * later take. `takes` must be in shooting order.
 */
export function rankTakes(id: string, line: string, takes: TakeInput[], s: TakeSettings): TakeGroup {
  if (takes.length < 2) throw new Error(`group ${id} needs at least two takes`);
  const complete = (t: Scored) => t.scores.completeness >= s.completeAt;
  const sorted = takes
    .map((t, order) => ({ t: { ...scoreTake(t, line, s), mark: t.mark?.kind ?? null, cue: t.mark?.cue ?? null } as Marked, order }))
    .sort((a, b) => markOrder(a.t) - markOrder(b.t) || Number(complete(b.t)) - Number(complete(a.t)) || b.t.total - a.t.total || b.order - a.order)
    .map((x) => x.t);
  const [first, second] = [sorted[0]!, sorted[1]!];
  const margin = Math.round((first.total - second.total) * 1000) / 1000;
  // Chosen on set: the scores no longer decide, so there is nothing to review.
  const chosen = first.mark === "keep" && second.mark !== "keep";
  const reviewReason = chosen ? null : !complete(first) ? "no_complete_take" : complete(second) && margin < s.closeMargin && markOrder(first) === markOrder(second) ? "close" : null;
  const onSet = (t: Marked) => (t.mark === "keep" ? `Marked to keep on set ("${t.cue}"). ` : t.mark === "cut" ? `Marked to cut on set ("${t.cue}"). ` : "");
  const ranked = sorted.map(({ cue, ...t }, i): Take => ({
    ...t,
    rank: i + 1,
    reason: `${onSet({ ...t, cue })}${i === 0 ? `Best of ${sorted.length}: ${explain(t, s)}.` : `Ranked ${i + 1}: ${explain(t, s, first)}.`}`,
  }));
  return { id, line, best: ranked[0]!, alternatives: ranked.slice(1), margin, review: reviewReason !== null, reviewReason };
}
