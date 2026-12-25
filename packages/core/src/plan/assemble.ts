import type { EditBrief } from "../presets/schema.ts";
import { CutPlanSchema, type CutPlan, type CutSegment, type KeepPause } from "./schema.ts";
import { paddedRange, round3, type Span } from "./speech.ts";

/** Below this confidence a human should look. */
export const REVIEW_BELOW = 0.6;
/** A pause is shortened only if that saves this much; otherwise it plays whole. */
export const MIN_PAUSE_CUT_SEC = 0.5;
/** Two cuts in one shot this close leave a flash of it ("OK", then a jump): the smaller pause beside it plays whole… */
export const MIN_PIECE_SEC = 1;
/** …if that costs no more than this: a flash is better than seconds of nothing. */
export const MAX_PAUSE_BACK_SEC = 1.5;

export interface PlanWarning {
  code: "story_order" | "unreliable_time" | "not_transcribed" | "over_target" | "pause_not_found" | "no_music" | "music_repeats" | "not_chosen";
  message: string;
}

/** A segment and the span it plays in its clip (-1 for footage without speech). */
export interface Placed {
  index: number;
  segment: CutSegment;
}

export function newSegment(clipId: string, sentenceIds: string[], start: number, end: number, reason: string, confidence: number): CutSegment {
  return { clipId, sentenceIds, start, end, reason, confidence, takeRank: null, alternatives: [], review: confidence < REVIEW_BELOW };
}

export interface AssembleInput {
  /** In timeline order. The segments' edges change where pauses are shortened. */
  placed: Placed[];
  spans: ReadonlyMap<string, Span[]>;
  brief: EditBrief;
  dropped: CutPlan["dropped"];
  keepPauses: KeepPause[];
  createdAt?: string;
  /** After an edit: only the pauses beside these are laid out again; the others stay as the plan has them (made by earlier rules, or moved by hand). */
  changed?: ReadonlySet<Placed>;
  /** Receives marks that match no pause. */
  warnings: PlanWarning[];
}

/** The last step of every plan, whoever chose the segments: shortens the pauses and adds everything up. */
export function assemblePlan({ placed, spans, brief, dropped, keepPauses, createdAt, changed, warnings }: AssembleInput): CutPlan {
  const { params } = brief;
  // Pauses between (or inside) sentences that play one after the other, as they were recorded.
  const pauses: CutPlan["pauses"] = [];
  const found = new Set<KeepPause>();
  /** The cuts inside a shot, by the index of the segment after them, and what playing the pause whole would add. */
  const cuts = new Map<number, { gap: number; adds: number; marked: boolean }>();
  const lay = (i: number, kept: number) => {
    const [a, b] = [placed[i - 1]!, placed[i]!];
    const [from, to] = [spans.get(a.segment.clipId)![a.index]!.end, spans.get(a.segment.clipId)![b.index]!.start];
    a.segment.end = round3(from + kept / 2);
    b.segment.start = kept === to - from ? a.segment.end : round3(to - kept / 2);
  };
  for (let i = 1; i < placed.length; i++) {
    const [a, b] = [placed[i - 1]!, placed[i]!];
    const { clipId } = a.segment;
    if (b.segment.clipId !== clipId || a.index < 0 || b.index !== a.index + 1) continue;
    const s = spans.get(clipId)!;
    const [from, to] = [s[a.index]!.end, s[b.index]!.start];
    const stays = changed && !changed.has(a) && !changed.has(b);
    if (s[a.index]!.to !== undefined || s[b.index]!.from !== undefined) {
      // Not a pause: words the plan cuts out lie between them.
      a.segment.end = paddedRange(s, a.index, params.padSec, Infinity).end;
      b.segment.start = paddedRange(s, b.index, params.padSec, Infinity).start;
      continue;
    }
    const gap = to - from;
    const marks = keepPauses.filter((k) => k.clipId === clipId && k.time >= from && k.time <= to);
    for (const m of marks) found.add(m);
    const mark = marks.at(-1);
    // A pause is only shortened where it saves at least MIN_PAUSE_CUT_SEC: a cut inside one shot is a visible jump, and
    // 59 cuts of 0.02–0.4 s in a 4-minute vlog played as stutter (found on real footage).
    const shorter = Math.min(gap, params.maxPauseSec);
    const kept = stays ? a.segment.end - from + to - b.segment.start : mark ? Math.min(gap, mark.keepSec ?? gap) : gap - shorter >= MIN_PAUSE_CUT_SEC ? shorter : gap;
    if (!stays) lay(i, kept);
    if (!stays && kept < gap) cuts.set(i, { gap, adds: gap - kept, marked: !!mark });
    if (gap > params.maxPauseSec) pauses.push({ clipId, start: round3(from), end: round3(to), keptSec: round3(kept) });
  }
  // A guide's shots opened on 0.3 s of "OK" and jumped, and one line of an EP1 jumped four times in 3 s.
  const touches = (i: number) => i > 0 && i < placed.length && placed[i]!.segment.clipId === placed[i - 1]!.segment.clipId && placed[i]!.segment.start === placed[i - 1]!.segment.end;
  for (let i = 0; i < placed.length; ) {
    let last = i;
    while (touches(last + 1)) last++;
    const sec = placed[last]!.segment.end - placed[i]!.segment.start;
    const back = [i, last + 1].filter((k) => cuts.has(k) && !cuts.get(k)!.marked && cuts.get(k)!.adds <= MAX_PAUSE_BACK_SEC).sort((a, b) => cuts.get(a)!.adds - cuts.get(b)!.adds)[0];
    if (sec >= MIN_PIECE_SEC || back === undefined) {
      i = last + 1;
      continue;
    }
    const { gap } = cuts.get(back)!;
    cuts.delete(back);
    lay(back, gap);
    const from = round3(spans.get(placed[back]!.segment.clipId)![placed[back]!.index - 1]!.end);
    pauses.find((p) => p.clipId === placed[back]!.segment.clipId && p.start === from)!.keptSec = round3(gap);
    // The piece it joined may still be short: look again from where that one begins.
    while (touches(i)) i--;
  }
  for (const k of keepPauses) {
    if (found.has(k)) continue;
    const here = pauses.filter((p) => p.clipId === k.clipId).map((p) => `${p.start}–${p.end}`);
    warnings.push({ code: "pause_not_found", message: `No pause between or inside kept sentences at ${k.time}s in ${k.clipId}${here.length ? ` (long pauses there: ${here.join(", ")})` : ""}. The mark is saved but has no effect.` });
  }

  const segments = placed.map((u) => u.segment);
  return CutPlanSchema.parse({
    schema: "siftcut.cut_plan",
    version: 1,
    createdAt: createdAt ?? new Date().toISOString(),
    briefPresetId: brief.presetId,
    params,
    targetDurationSec: params.targetDurationSec,
    segments,
    dropped,
    keepPauses,
    pauses,
    totalDurationSec: round3(segments.reduce((sum, s) => sum + s.end - s.start, 0)),
  } satisfies CutPlan);
}
