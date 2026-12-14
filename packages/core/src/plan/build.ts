import { naturalCompare } from "../media/discover.ts";
import type { Clip, Manifest } from "../manifest/schema.ts";
import type { EditBrief } from "../presets/schema.ts";
import { findFillers } from "../takes/score.ts";
import type { Take, TakeGroup } from "../takes/schema.ts";
import { commandOf, findKeeps, findRestarts, type Restart } from "../transcribe/restarts.ts";
import { charSimilarity, normalizeText } from "../transcribe/retakes.ts";
import type { Transcript } from "../transcribe/schema.ts";
import { REVIEW_BELOW, assemblePlan, newSegment as segment, type PlanWarning } from "./assemble.ts";
import type { CutPlan, CutSegment, KeepPause } from "./schema.ts";
import { paddedRange, sentenceRange, speechSpans, type Span } from "./speech.ts";

export type SortMode = "time" | "filename";

/** How sure the rules are. Fixed values, not probabilities. */
const CONFIDENCE = { onlyTake: 0.8, bestTake: 0.9, moved: 0.5, unclearTake: 0.4, possibleRetake: 0.4, noSpeech: 0.3 };

export interface PlanInput {
  manifest: Manifest;
  transcripts: ReadonlyMap<string, Transcript>;
  takes: TakeGroup[];
  brief: EditBrief;
  /** Overrides the brief's order. "story" needs a director, so the rules use recording time instead. */
  sort?: SortMode;
  keepPauses?: KeepPause[];
  /** ISO timestamp; injectable so tests are deterministic. */
  createdAt?: string;
}

/** Something that goes on the timeline: a sentence (or a part of it, see `Span`), or a whole clip without speech. */
interface Unit {
  clip: Clip;
  /** Position of the span in its clip; -1 for a whole clip. */
  index: number;
  /** Shooting order, for what is next to what. */
  natural: [number, number];
  /** Where it goes: the same, except for a chosen take whose line was first recorded in an earlier clip. */
  anchor: [number, number];
  segment: CutSegment;
}

/**
 * Two lines next to each other in a clip that read this much alike, but not enough to be grouped as takes, may be one
 * line said twice and misheard (IMG_1404 in the real-footage test: "try this workflow, the link is the description" /
 * "try the FOGR flow, the link is in the distraction", 0.78). Different lines next to each other there scored 0.39 at
 * most, but wording alone can't be sure, so both stay, marked for review.
 */
const POSSIBLE_REPEAT = 0.7;
const MIN_REPEAT_TOKENS = 4;

const compareKeys = (a: readonly [number, number], b: readonly [number, number]) => a[0] - b[0] || a[1] - b[1];

export function sortClips(clips: Clip[], mode: SortMode): { clips: Clip[]; fellBack: boolean } {
  const byName = [...clips].sort((a, b) => naturalCompare(a.relPath, b.relPath));
  if (mode === "filename") return { clips: byName, fellBack: false };
  // One unreliable time makes the order of all clips a guess, so it is all or nothing.
  if (clips.some((c) => !c.creationTime.valid || !c.creationTime.value)) return { clips: byName, fellBack: true };
  return { clips: byName.sort((a, b) => Date.parse(a.creationTime.value!) - Date.parse(b.creationTime.value!)), fellBack: false };
}

/**
 * The rule-based cut plan: needs no AI, and is the baseline to compare a director with. It drops only rejected
 * clips, sentences of nothing but filler words (unless the brief keeps them) and, when the brief says repeated
 * lines are retakes, takes that lost and restart phrases ("sorry, one more time") with the unfinished line before. It cuts only between sentences. Everything it is unsure about stays,
 * marked for review.
 */
export function buildCutPlan(input: PlanInput): { plan: CutPlan; warnings: PlanWarning[] } {
  const { manifest, transcripts, brief } = input;
  const { params } = brief;
  const warnings: PlanWarning[] = [];
  const dropped: CutPlan["dropped"] = [];

  for (const c of manifest.clips) if (c.status === "rejected") dropped.push({ clipId: c.id, sentenceIds: [], reason: `Rejected by scan: ${c.rejectReasons.join(", ")}.` });
  const mode = input.sort ?? (params.order === "story" ? "time" : params.order);
  if (!input.sort && params.order === "story") warnings.push({ code: "story_order", message: "The brief leaves the order to a director; the rules use recording order." });
  const { clips, fellBack } = sortClips(manifest.clips.filter((c) => c.status === "candidate"), mode);
  if (fellBack) warnings.push({ code: "unreliable_time", message: "Some clips have no reliable recording time, so all clips are sorted by file name." });

  const key = (clipId: string, sentenceId: string): string => JSON.stringify([clipId, sentenceId]);
  const spans = new Map<string, Span[]>();
  const naturalOf = new Map<string, [number, number]>();
  clips.forEach((clip, order) => {
    const t = transcripts.get(clip.id);
    if (!t?.sentences.length) return;
    const s = speechSpans(t);
    spans.set(clip.id, s);
    s.forEach((x, i) => naturalOf.set(key(clip.id, x.id), naturalOf.get(key(clip.id, x.id)) ?? [order, i]));
  });

  // Repeated lines count as retakes only when the brief says so (at a live event they are not).
  const groupOf = new Map<string, TakeGroup>();
  if (params.dropRetakes) for (const g of input.takes) for (const t of [g.best, ...g.alternatives]) groupOf.set(key(t.clipId, t.sentenceId), g);
  const asAlternative = (t: Take) => {
    return { clipId: t.clipId, sentenceIds: [t.sentenceId], ...sentenceRange(spans.get(t.clipId)!, t.sentenceId, params.padSec, clipOf.get(t.clipId)!.durationSec), score: t.total };
  };
  const clipOf = new Map(clips.map((c) => [c.id, c]));

  const units: Unit[] = [];
  clips.forEach((clip, order) => {
    const t = transcripts.get(clip.id);
    const clipSpans = spans.get(clip.id);
    if (!t || !clipSpans) {
      const why = t?.discarded
        ? `Transcript discarded (${t.discarded.reason}), so it counts as no speech`
        : t || clip.flags.mostlySilent || clip.flags.noAudio
          ? "No speech"
          : "Not transcribed";
      const looks = (["blurry", "overexposed", "underexposed"] as const).filter((f) => clip.flags[f]);
      units.push({
        clip,
        index: -1,
        natural: [order, 0],
        anchor: [order, 0],
        segment: segment(clip.id, [], 0, clip.durationSec, `${why}: the whole clip is kept to choose from${looks.length ? ` (${looks.join(", ")})` : ""}.`, CONFIDENCE.noSpeech),
      });
      return;
    }
    // At a live event "sorry" and "wait" are part of what happened.
    const restarts = params.dropRetakes ? findRestarts(t.sentences, isFillerOnly) : new Map<string, Restart>();
    const keeps = params.dropRetakes ? findKeeps(t.sentences, isFillerOnly) : new Map<string, string>();
    /** Adds every part of a sentence, so the pauses between them can be shortened. */
    const keep = (id: string, reason: string, confidence: number, take?: { anchor: [number, number]; alternatives: CutSegment["alternatives"]; rank: number }) => {
      let first = true;
      clipSpans.forEach((span, index) => {
        if (span.id !== id) return;
        const { start, end } = paddedRange(clipSpans, index, params.padSec, clip.durationSec);
        const s = segment(clip.id, [id], start, end, first ? reason : `${reason} (Continued after a pause.)`, confidence);
        const natural: [number, number] = [order, index];
        units.push({ clip, index, natural, anchor: take && take.anchor[0] !== order ? take.anchor : natural, segment: { ...s, takeRank: take?.rank ?? null, alternatives: first && take ? take.alternatives : [] } });
        first = false;
      });
    };
    t.sentences.forEach((sentence) => {
      const g = groupOf.get(key(clip.id, sentence.id));
      if (g && (g.best.clipId !== clip.id || g.best.sentenceId !== sentence.id)) {
        const take = g.alternatives.find((a) => a.clipId === clip.id && a.sentenceId === sentence.id)!;
        dropped.push({ clipId: clip.id, sentenceIds: [sentence.id], reason: `Another take of "${g.line}" is better. ${take.reason}` });
        return;
      }
      const restart = restarts.get(sentence.id);
      // The best take of a repeated line stays: without it the line would be gone.
      if (restart && !g) {
        dropped.push({
          clipId: clip.id,
          sentenceIds: [sentence.id],
          reason:
            restart.kind === "cue"
              ? `${["cut", "keep"].includes(commandOf(restart.cue) ?? "") ? "Shooting command" : "Restart phrase"}: "${restart.cue}".`
              : restart.kind === "cut"
                ? `Marked to cut on set ("${restart.cue}").`
                : `Unfinished line right before a restart phrase ("${restart.cue}").`,
        });
        return;
      }
      if (!params.keepFillers && isFillerOnly(sentence.text)) {
        dropped.push({ clipId: clip.id, sentenceIds: [sentence.id], reason: "Only filler words." });
        return;
      }
      if (g) {
        // Re-recorded in a later clip: it replaces the last attempt in the first clip, so what followed that attempt
        // still follows. Restarted in the same clip: it stays, because what follows belongs to this attempt.
        const positions = [g.best, ...g.alternatives].map((x) => naturalOf.get(key(x.clipId, x.sentenceId))!);
        const firstClip = Math.min(...positions.map(([clipOrder]) => clipOrder));
        const anchor = positions.filter(([clipOrder]) => clipOrder === firstClip).sort(compareKeys).at(-1)!;
        const note = (g.reviewReason === "close" ? " Too close to the next take to be sure." : "") + (restart ? (restart.kind === "cut" ? " But every take was marked to cut on set." : ` But it comes right before a restart phrase ("${restart.cue}").`) : "");
        keep(sentence.id, g.best.reason + note, g.review || restart ? CONFIDENCE.unclearTake : CONFIDENCE.bestTake, { anchor, alternatives: g.alternatives.map(asAlternative), rank: g.best.rank });
      } else if (params.dropRetakes && sentence.ng) {
        keep(sentence.id, "May be a failed take, but no better take of the same line was found.", CONFIDENCE.possibleRetake);
      } else if (keeps.has(sentence.id)) {
        keep(sentence.id, `Marked to keep on set ("${keeps.get(sentence.id)}").`, CONFIDENCE.onlyTake);
      } else {
        keep(sentence.id, "The only take of this line.", CONFIDENCE.onlyTake);
      }
    });
  });
  if (!params.dropRetakes) {
    for (const u of units) if (u.index >= 0) u.segment.reason = "Kept: this brief does not treat repeated lines as retakes.";
  } else flagPossibleRepeats(units, transcripts, groupOf, key);

  const missing = units.filter((u) => u.index < 0 && u.segment.reason.startsWith("Not transcribed")).length;
  if (missing) warnings.push({ code: "not_transcribed", message: `${missing} of ${clips.length} clips are not transcribed, so they are kept whole. Run transcribe first if they contain English speech.` });

  // A take moved to its line's first clip changes the order only if something else lies in between.
  for (const u of units) {
    if (compareKeys(u.anchor, u.natural) === 0) continue;
    if (!units.some((x) => x !== u && compareKeys(x.anchor, u.anchor) > 0 && compareKeys(x.anchor, u.natural) < 0)) continue;
    u.segment.reason += " Moved to where the line was first recorded.";
    setConfidence(u.segment, Math.min(u.segment.confidence, CONFIDENCE.moved));
  }
  units.sort((a, b) => compareKeys(a.anchor, b.anchor));

  const plan = assemblePlan({ placed: units, spans, brief, dropped, keepPauses: input.keepPauses ?? [], createdAt: input.createdAt, warnings });
  const target = params.targetDurationSec;
  if (target !== null && plan.totalDurationSec > target)
    warnings.push({ code: "over_target", message: `The cut is ${plan.totalDurationSec.toFixed(1)}s, ${(plan.totalDurationSec - target).toFixed(1)}s over the target. The rules cannot tell which lines matter, so nothing was cut for length.` });
  return { plan, warnings };
}

/** Marks neighbouring kept lines that may be one line said twice (POSSIBLE_REPEAT). */
function flagPossibleRepeats(units: Unit[], transcripts: PlanInput["transcripts"], groupOf: ReadonlyMap<string, TakeGroup>, key: (c: string, s: string) => string) {
  const firsts = units.filter((u, i) => u.index >= 0 && !(i > 0 && units[i - 1]!.clip === u.clip && units[i - 1]!.segment.sentenceIds[0] === u.segment.sentenceIds[0]));
  for (let i = 1; i < firsts.length; i++) {
    const [a, b] = [firsts[i - 1]!, firsts[i]!];
    if (a.clip !== b.clip) continue;
    const [ida, idb] = [a.segment.sentenceIds[0]!, b.segment.sentenceIds[0]!];
    const ga = groupOf.get(key(a.clip.id, ida));
    if (ga && ga === groupOf.get(key(b.clip.id, idb))) continue;
    const text = new Map(transcripts.get(a.clip.id)!.sentences.map((s) => [s.id, normalizeText(s.text)]));
    const [ta, tb] = [text.get(ida)!, text.get(idb)!];
    if (Math.min(ta.length, tb.length) < MIN_REPEAT_TOKENS || charSimilarity(ta, tb) < POSSIBLE_REPEAT) continue;
    for (const [u, other] of [[a, idb], [b, ida]] as const) {
      u.segment.reason += ` Reads much like ${other} next to it: maybe the same line said twice; keep one.`;
      setConfidence(u.segment, Math.min(u.segment.confidence, CONFIDENCE.possibleRetake));
    }
  }
}

/** A sentence of nothing but filler words ("um", "uh", "you know"). */
export function isFillerOnly(text: string): boolean {
  const tokens = normalizeText(text);
  return tokens.length > 0 && findFillers(tokens).length === tokens.length;
}

function setConfidence(s: CutSegment, confidence: number) {
  s.confidence = confidence;
  s.review = confidence < REVIEW_BELOW;
}
