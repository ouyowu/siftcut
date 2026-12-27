import { FRAMINGS, type ClipSummary } from "../director/schema.ts";
import { shotText } from "../director/report.ts";
import type { Clip } from "../manifest/schema.ts";
import { isFillerOnly, type CutPlan, type CutSegment, type PlanContext } from "../plan/index.ts";
import type { Cutaway } from "../plan/schema.ts";
import { framesToSeconds, toNumber } from "../time/rational.ts";
import { findRestarts } from "../transcribe/restarts.ts";
import type { Sentence } from "../transcribe/schema.ts";
import type { CutCheck } from "./qc.ts";
import { cutawayLine, type MarkerColor, type Timeline, type TimelineMarker } from "./timeline.ts";

/**
 * Nothing SiftCut drops is lost: the dropped material goes on its own timeline (rejects.fcpxml / .otio), in shooting
 * order with a "DROP: reason" marker each, and decisions.md lists every decision with its reason. A separate timeline
 * rather than disabled clips in the cut, because how NLEs import disabled clips from FCPXML is untested; a second
 * timeline uses only what the main export already does ("selects / rejects" reels are an editor's habit anyway).
 */

/**
 * Why something was dropped, worked out from the data rather than from the reason's wording (the director writes
 * free text). Colours are the ones both OTIO and DaVinci Resolve have; FCPXML shows the label in the marker title.
 */
export type DropKind = "retake" | "filler" | "silent" | "bad_footage" | "editorial";
export const DROP_KINDS: Record<DropKind, { label: string; color: MarkerColor }> = {
  retake: { label: "Retake", color: "RED" },
  filler: { label: "Filler", color: "PINK" },
  silent: { label: "No speech", color: "YELLOW" },
  bad_footage: { label: "Bad footage", color: "PURPLE" },
  editorial: { label: "Editor's choice", color: "BLUE" },
};

/** Classifies dropped material: lost takes, NG and restarts are retakes; scan's verdicts decide whole clips. */
export function dropClassifier(ctx: PlanContext): (clip: Clip, sentence: Sentence | null, drop?: Pick<CutPlan["dropped"][number], "badFootage">) => DropKind {
  const losers = new Set(ctx.takes.flatMap((g) => g.alternatives.map((a) => `${a.clipId} ${a.sentenceId}`)));
  const restarts = new Map<string, Set<string>>();
  for (const [clipId, t] of ctx.transcripts) restarts.set(clipId, new Set(findRestarts(t.sentences, isFillerOnly).keys()));
  return (clip, sentence, drop) => {
    // Whoever dropped it saw the picture; whisper's retake marks on a misfire's mumbling do not outweigh that.
    if (drop?.badFootage) return "bad_footage";
    if (sentence) {
      if (losers.has(`${clip.id} ${sentence.id}`) || sentence.ng || restarts.get(clip.id)?.has(sentence.id)) return "retake";
      if (isFillerOnly(sentence.text)) return "filler";
      return "editorial";
    }
    const f = clip.flags;
    if (clip.status === "rejected" || f.misfire || f.black || f.blurry || f.overexposed || f.underexposed) return "bad_footage";
    if (f.noAudio || f.mostlySilent || !ctx.transcripts.get(clip.id)?.sentences.length) return "silent";
    return "editorial";
  };
}

const sentenceMap = (ctx: PlanContext, clipId: string) => new Map((ctx.transcripts.get(clipId)?.sentences ?? []).map((s) => [s.id, s]));

/** Sentences the cut plays, per clip. */
function keptSentences(plan: Pick<CutPlan, "segments">): Map<string, Set<string>> {
  const kept = new Map<string, Set<string>>();
  for (const s of plan.segments) for (const id of s.sentenceIds) (kept.get(s.clipId) ?? kept.set(s.clipId, new Set()).get(s.clipId)!).add(id);
  return kept;
}

const segment = (clipId: string, sentenceIds: string[], start: number, end: number, reason: string): CutSegment => ({
  clipId,
  sentenceIds,
  start,
  end,
  reason,
  confidence: 0,
  takeRank: null,
  alternatives: [],
  review: false,
});

/**
 * The dropped material as segments, in shooting order (manifest order, then time). Whole clips without video, and
 * sentences the cut plays after all, are left out.
 */
export interface RejectedSegment {
  segment: CutSegment;
  kind: DropKind;
}

export function rejectedSegments(plan: Pick<CutPlan, "segments" | "dropped" | "cutWords">, ctx: PlanContext): RejectedSegment[] {
  const kept = keptSentences(plan);
  const kindOf = dropClassifier(ctx);
  const out: RejectedSegment[] = [];
  for (const clip of ctx.manifest.clips) {
    if (!clip.video) continue;
    const drops = plan.dropped.filter((d) => d.clipId === clip.id);
    const words = (plan.cutWords ?? []).filter((w) => w.clipId === clip.id);
    if (!drops.length && !words.length) continue;
    const whole = drops.find((d) => !d.sentenceIds.length);
    if (whole && !kept.has(clip.id) && !plan.segments.some((s) => s.clipId === clip.id)) {
      out.push({ segment: segment(clip.id, [], 0, clip.durationSec, whole.reason), kind: kindOf(clip, null, whole) });
      continue;
    }
    const sentences = sentenceMap(ctx, clip.id);
    const parts = words.map((w): RejectedSegment => ({ segment: segment(clip.id, [w.sentenceId], w.start, w.end, `Cut out of its line: "${w.text}"`), kind: "editorial" }));
    for (const d of drops) {
      if (!d.sentenceIds.length && plan.segments.some((s) => s.clipId === clip.id))
        for (const was of d.was ?? []) parts.push({ segment: segment(clip.id, was.sentenceIds, was.start, was.end, d.reason), kind: kindOf(clip, null, d) });
      for (const id of d.sentenceIds) {
        const s = sentences.get(id);
        if (s && !kept.get(clip.id)?.has(id) && s.cutOut > s.cutIn) parts.push({ segment: segment(clip.id, [id], s.cutIn, s.cutOut, d.reason), kind: kindOf(clip, s, d) });
      }
    }
    out.push(...parts.sort((a, b) => a.segment.start - b.segment.start));
  }
  return out;
}

/** Markers for the rejects timeline: "DROP · Retake: reason", coloured by kind. */
export function rejectMarkers(rejected: readonly RejectedSegment[]): (s: CutSegment, at: bigint) => TimelineMarker {
  const kinds = new Map(rejected.map((r) => [r.segment, r.kind]));
  return (s, at) => {
    const k = DROP_KINDS[kinds.get(s) ?? "editorial"];
    return { at, title: `DROP · ${k.label}: ${s.reason}`, note: `${s.clipId}${s.sentenceIds.length ? ` ${s.sentenceIds.join(",")}` : " (whole clip)"}`, review: false, color: k.color };
  };
}

// ---------------------------------------------------------------------------
// decisions.md
// ---------------------------------------------------------------------------

export const clock = (sec: number) => {
  const tenths = Math.round(sec * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
};
/** Table cells: no pipes or line breaks, and long lines shortened. */
const cell = (s: string, max = 90) => {
  const t = s.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Where each segment of the plan starts in the cut, in seconds. One marker per segment, in order (timeline.ts). */
function cutPositions(t: Timeline): number[] {
  return t.pieces.flatMap((p) => p.markers.filter((m) => !m.extra).map((m) => toNumber(framesToSeconds(p.offset + m.at, t.fps))));
}

/**
 * Seconds into its segment (cutawayLine) where a cutaway starts: at its `at`, else where the line's speech begins, as measured (a range the
 * director kept as shot may start well before it: REPORT-3 §2.5). Not whisper's start: that was 0.5 s after she began
 * (REPORT-4 §c).
 */
export function cutawayLead(c: Cutaway, segment: Pick<CutSegment, "start" | "end">, ctx: Pick<PlanContext, "transcripts">): number {
  if (c.over.at !== undefined) return c.over.at < segment.end ? Math.max(0, c.over.at - segment.start) : 0;
  const line = ctx.transcripts.get(c.over.clipId)?.sentences.find((s) => s.id === c.over.sentenceId);
  return line ? Math.max(0, line.speechStart - segment.start) : 0;
}

/** The segment each suggested cutaway begins in, or -1 when its line is not in the cut. */
const cutawayPlaces = (plan: Pick<CutPlan, "segments" | "cutaways">) =>
  (plan.cutaways ?? []).map((c) => plan.segments.indexOf(cutawayLine(plan.segments, c)!));

/** Markers for the director's B-roll suggestions, after the marker of the line they would cover. */
export function cutawayMarkers(plan: Pick<CutPlan, "segments" | "cutaways">, ctx: Pick<PlanContext, "manifest">): (s: CutSegment) => Omit<TimelineMarker, "at">[] {
  const places = cutawayPlaces(plan);
  const name = (id: string) => ctx.manifest.clips.find((c) => c.id === id)?.relPath ?? id;
  return (s) =>
    (plan.cutaways ?? [])
      .filter((_, i) => plan.segments[places[i]!] === s)
      .map((c) => ({ title: `B-roll: ${name(c.clipId)} ${c.start.toFixed(1)}–${c.end.toFixed(1)}s`, note: c.reason, review: false, color: "BLUE" as const }));
}

/** The plan's chapters: a montage's, or one where each section of an episode begins. */
export const chaptersOf = (plan: Pick<CutPlan, "segments" | "chapters">): NonNullable<CutPlan["chapters"]> =>
  plan.chapters ?? plan.segments.flatMap((s, segment) => (s.section && !s.hook && s.section !== (plan.segments[segment - 1]?.hook ? undefined : plan.segments[segment - 1]?.section) ? [{ segment, title: s.section }] : []));

/** chapters.txt: "0:00 Title" lines, as YouTube reads them from a description (the first at 0:00, each 10 s or more). */
export function chapterLines(chapters: { at: number; title: string }[], opening: string): string | null {
  const lines = chapters[0] && chapters[0].at >= 10 ? [{ at: 0, title: opening }, ...chapters] : chapters.map((c, i) => (i ? c : { ...c, at: 0 }));
  const time = (s: number) => `${s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}` : Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, "0")}`;
  return lines.length ? `${lines.map((c) => `${time(c.at)} ${c.title}`).join("\n")}\n` : null;
}

/** A yellow marker on the first shot of each chapter. */
export function chapterMarkers(plan: Pick<CutPlan, "segments" | "chapters">): (s: CutSegment) => Omit<TimelineMarker, "at">[] {
  const note = plan.chapters ? "The shoot moves on here: another day, place or time of day." : "A section of the episode's outline begins.";
  return (s) =>
    chaptersOf(plan).flatMap((c, n) => (plan.segments[c.segment] === s ? [{ title: `Chapter ${n + 1} · ${c.title}`, note, review: false, color: "YELLOW" as const }] : []));
}

/** A montage's chapters with their place in the cut. */
function chapterSection(plan: CutPlan, positions: number[]): string[] {
  const chapters = chaptersOf(plan);
  if (!chapters.length) return [];
  return ["## Chapters", "", `${plan.chapters ? "Where the shoot moves on by 20 minutes or more (recording time as the camera wrote it)." : "The sections of the episode's outline."} Yellow markers on the timeline.`, "", ...chapters.map((c, n) => `${n + 1}. ${clock(positions[c.segment] ?? 0)} — ${c.title}`), ""];
}

/** The director's B-roll suggestions, in cut order: where, over which line, which shot and why. */
function cutawaySection(plan: CutPlan, ctx: PlanContext, positions: number[]): string[] {
  if (!plan.cutaways?.length) return [];
  const places = cutawayPlaces(plan);
  const name = (id: string) => ctx.manifest.clips.find((c) => c.id === id)?.relPath ?? id;
  const text = (clipId: string, id: string) => ctx.transcripts.get(clipId)?.sentences.find((s) => s.id === id)?.text ?? id;
  const rows = plan.cutaways
    .map((c, i) => ({ c, at: places[i]! >= 0 ? (positions[places[i]!] ?? 0) + cutawayLead(c, plan.segments[places[i]!]!, ctx) : null }))
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return [
    "## Suggested cutaways",
    "",
    "B-roll the director put over a line: on the second video track from where the line begins or names the thing, picture only, with a blue marker.",
    "",
    "| In the cut | Over the line | B-roll | Why |",
    "|---|---|---|---|",
    ...rows.map(({ c, at }) => `| ${at === null ? "— (line not in the cut)" : clock(at)} | ${cell(text(c.over.clipId, c.over.sentenceId), 60)} | ${cell(name(c.clipId), 40)} ${clock(c.start)}–${clock(c.end)} | ${cell(c.reason, 120)} |`),
    "",
  ];
}

/**
 * Shots the AI director tagged that are not mostly speech, by framing (wide first), each with its place in the cut or
 * "over a line" (a cutaway) or "not used": cutaways to choose from. Empty without tags.
 */
function brollSection(plan: CutPlan, ctx: PlanContext, positions: number[], shots: ReadonlyMap<string, ClipSummary["shots"]> | undefined): string[] {
  // A shot is a cutaway unless someone talks through most of it (to the camera): from its first spoken word to its
  // last, pauses included. A line said in passing, or a shot with no speech, is fine.
  const speechIn = (clipId: string, start: number, end: number) => {
    const inShot = (ctx.transcripts.get(clipId)?.sentences ?? []).filter((s) => s.speechEnd > start && s.speechStart < end);
    if (!inShot.length) return 0;
    return Math.min(end, Math.max(...inShot.map((s) => s.speechEnd))) - Math.max(start, Math.min(...inShot.map((s) => s.speechStart)));
  };
  const rows = ctx.manifest.clips.flatMap((clip) =>
    (shots?.get(clip.id) ?? [])
      .filter((shot) => speechIn(clip.id, shot.start, shot.end) <= (shot.end - shot.start) / 2)
      .map((shot) => {
        const i = plan.segments.findIndex((s) => s.clipId === clip.id && s.end > shot.start && s.start < shot.end);
        const s = plan.segments[i];
        const over = plan.cutaways?.some((c) => c.clipId === clip.id && c.end > shot.start && c.start < shot.end);
        const at = s && positions[i] !== undefined ? clock(positions[i]! + Math.max(0, shot.start - s.start)) : over ? "over a line" : "not used";
        return { clip, shot, at };
      }),
  );
  if (!rows.length) return [];
  rows.sort((a, b) => FRAMINGS.indexOf(a.shot.framing) - FRAMINGS.indexOf(b.shot.framing) || a.clip.relPath.localeCompare(b.clip.relPath) || a.shot.start - b.shot.start);
  return [
    "## B-roll, by framing",
    "",
    "Shots the AI director tagged that are not mostly someone talking, wide first, to pick cutaways from.",
    "",
    "| Framing | Clip | Source | In the cut | Subject · action |",
    "|---|---|---|---|---|",
    ...rows.map(({ clip, shot, at }) => `| ${shot.framing} | ${cell(clip.relPath, 40)} | ${clock(shot.start)}–${clock(shot.end)} | ${at} | ${cell(`${shot.subject}${shot.action ? ` · ${shot.action}` : ""}`, 120)} |`),
    "",
  ];
}

interface Row {
  start: number;
  end: number;
  at: number | null;
  decision: string;
  line: string;
  reason: string;
}

export interface LedgerInput {
  plan: CutPlan;
  ctx: PlanContext;
  /** The exported cut, for where each kept segment lands. */
  timeline: Timeline;
  /** Name of the plan file, for the header. */
  planName: string;
  /** Rejects timelines written next to decisions.md; empty when no timeline format was exported; null when nothing was dropped. */
  rejectsFiles: string[] | null;
  /** The pre-export check of every cut (qc.ts). */
  cuts: CutCheck[];
  /** Shots the AI director tagged, per clip (director summaries). */
  shots?: ReadonlyMap<string, ClipSummary["shots"]>;
}

function cutCheckSection(cuts: CutCheck[], ctx: PlanContext): string[] {
  const head = ["## Cut check", ""];
  if (!cuts.length) return [...head, "No cut with sound to check.", ""];
  const checked = cuts.filter((c) => !c.unchecked);
  const unchecked = cuts.filter((c) => c.unchecked);
  const margins = checked.map((c) => c.marginSec).filter(Number.isFinite).sort((a, b) => a - b);
  const ms = (s: number) => `${Math.round(s * 1000)} ms`;
  const median = margins.length ? margins[margins.length >> 1]! : NaN;
  const flagged = cuts.filter((c) => c.problem);
  const name = (id: string) => ctx.manifest.clips.find((c) => c.id === id)?.relPath ?? id;
  return [
    ...head,
    `Every cut was measured against the clip's audio, after rounding to frames. ${checked.length} cuts; silence before speech: smallest ${margins.length ? ms(margins[0]!) : "—"}, median ${Number.isFinite(median) ? ms(median) : "—"}.`,
    ...(unchecked.length
      ? [`${unchecked.length} more ${unchecked.length === 1 ? "cut is" : "cuts are"} not checked: the background in ${[...new Set(unchecked.map((c) => cell(name(c.clipId), 40)))].join(", ")} (music, a crowd) is too loud to tell speech from it. Listen to those cuts if speech matters there.`]
      : []),
    flagged.length ? `**${flagged.length} may clip speech** — listen to these first:` : checked.length ? "None looks like it clips speech." : "",
    ...(flagged.length
      ? ["", "| In the cut | Clip | Cut | Problem |", "|---|---|---|---|", ...flagged.map((c) => `| ${clock(c.at)} | ${cell(name(c.clipId), 40)} | ${c.side === "in" ? "start of a piece" : "end of a piece"} | ${c.problem === "cuts_sound" ? "cuts into sound (a word or breath)" : `only ${ms(c.marginSec)} of silence, less than the ${ms(c.fadeSec)} fade`} |`)]
      : []),
    "",
  ];
}

/** decisions.md: every clip, every sentence, what happened to it and why. */
export function decisionLedger({ plan, ctx, timeline, planName, rejectsFiles, cuts, shots }: LedgerInput): string {
  const positions = cutPositions(timeline);
  const kindOf = dropClassifier(ctx);
  const byKind = new Map<DropKind, number>();
  const count = (k: DropKind) => byKind.set(k, (byKind.get(k) ?? 0) + 1);
  const dropped = new Map<string, Map<string, CutPlan["dropped"][number]>>();
  const wholeClip = new Map<string, CutPlan["dropped"][number]>();
  for (const d of plan.dropped) {
    if (!d.sentenceIds.length) wholeClip.set(d.clipId, d);
    for (const id of d.sentenceIds) (dropped.get(d.clipId) ?? dropped.set(d.clipId, new Map()).get(d.clipId)!).set(id, d);
  }

  const lines: string[] = [];
  const reviews: string[] = [];
  let droppedSentences = 0;
  let droppedSpeech = 0;
  let droppedClips = 0;

  const sections: string[] = [];
  for (const clip of ctx.manifest.clips) {
    const sentences: Sentence[] = ctx.transcripts.get(clip.id)?.sentences ?? [];
    const segs = plan.segments.map((s, i) => ({ s, at: positions[i] ?? null })).filter((x) => x.s.clipId === clip.id);
    const rows: Row[] = [];
    for (const sentence of sentences) {
      const first = segs.find((x) => x.s.sentenceIds.includes(sentence.id));
      const drop = dropped.get(clip.id)?.get(sentence.id);
      const reason = drop?.reason;
      if (first) {
        const { s, at } = first;
        const label = s.review ? `REVIEW ${s.confidence.toFixed(2)}` : `KEEP ${s.confidence.toFixed(2)}`;
        const out = (plan.cutWords ?? []).filter((w) => w.clipId === clip.id && w.sentenceId === sentence.id).map((w) => ` Cut out of it: "${w.text}".`).join("");
        const take = s.takeRank ? ` Take ${s.takeRank} of ${s.alternatives.length + 1}.` : "";
        rows.push({ start: sentence.cutIn, end: sentence.cutOut, at, decision: label, line: sentence.text, reason: `${s.reason}${take}${out}` });
        if (s.review) reviews.push(`- ${clock(at ?? 0)} in the cut — ${cell(clip.relPath, 40)} — "${cell(sentence.text, 60)}": ${cell(s.reason, 120)}`);
      } else if (reason || wholeClip.has(clip.id)) {
        droppedSentences++;
        droppedSpeech += Math.max(0, sentence.speechEnd - sentence.speechStart);
        const kind = drop ? kindOf(clip, sentence, drop) : kindOf(clip, null, wholeClip.get(clip.id));
        count(kind);
        rows.push({ start: sentence.cutIn, end: sentence.cutOut, at: null, decision: `DROP · ${DROP_KINDS[kind].label}`, line: sentence.text, reason: reason ?? wholeClip.get(clip.id)!.reason });
      } else {
        rows.push({ start: sentence.cutIn, end: sentence.cutOut, at: null, decision: "?", line: sentence.text, reason: "Not in the plan: neither kept nor dropped." });
      }
    }
    for (const { s, at } of segs.filter((x) => !x.s.sentenceIds.length)) {
      rows.push({ start: s.start, end: s.end, at, decision: s.review ? `REVIEW ${s.confidence.toFixed(2)}` : `KEEP ${s.confidence.toFixed(2)}`, line: "(no speech)", reason: s.reason });
      if (s.review) reviews.push(`- ${clock(at ?? 0)} in the cut — ${cell(clip.relPath, 40)} (no speech): ${cell(s.reason, 120)}`);
    }

    const tagged = shots?.get(clip.id) ?? [];
    const head = `## ${clip.relPath}${tagged.length ? `\n\nShots: ${tagged.map((x) => cell(shotText(x), 120)).join("; ")}` : ""}`;
    const wholeDrop = wholeClip.get(clip.id);
    const whole = wholeDrop?.reason;
    if (!rows.length) {
      if (whole) {
        droppedClips++;
        const kind = kindOf(clip, null, wholeDrop);
        count(kind);
        sections.push(`${head}\n\nWhole clip dropped (${clock(clip.durationSec)} long), ${DROP_KINDS[kind].label}: ${cell(whole, 200)}`);
      } else if (!segs.length) sections.push(`${head}\n\nNot used, and not listed as dropped.`);
      continue;
    }
    if (whole && !segs.length) droppedClips++;
    rows.sort((a, b) => a.start - b.start);
    sections.push(
      [
        head,
        "",
        "| Source | In the cut | Decision | Line | Reason |",
        "|---|---|---|---|---|",
        ...rows.map((r) => `| ${clock(r.start)}–${clock(r.end)} | ${r.at === null ? "—" : clock(r.at)} | ${r.decision} | ${cell(r.line)} | ${cell(r.reason, 160)} |`),
      ].join("\n"),
    );
  }

  const cutSec = toNumber(framesToSeconds(timeline.duration, timeline.fps));
  lines.push(
    `# Decisions: ${timeline.name}`,
    "",
    `From \`${planName}\` (made ${plan.createdAt}, preset \`${plan.briefPresetId}\`). The cut is ${clock(cutSec)} long, from ${new Set(plan.segments.map((s) => s.clipId)).size} clips.`,
    `Dropped: ${droppedSentences} sentences (${droppedSpeech.toFixed(1)} s of speech) and ${droppedClips} whole clips.`,
    "",
    rejectsFiles === null
      ? "**Nothing was dropped**, so there is no rejects timeline."
      : rejectsFiles.length
        ? `**Nothing was deleted.** Everything dropped is on its own timeline, ${rejectsFiles.map((f) => `\`${f}\``).join(" / ")}, in shooting order, each piece with a "DROP: reason" marker. To bring something back, copy it from there into the cut.`
        : "**Nothing was deleted.** Everything dropped is listed below; export a timeline format to also get it as a rejects timeline.",
    "",
    "Confidence is a fixed value per kind of decision, not a probability; it has not been calibrated yet.",
    "",
    "## Dropped, by kind",
    "",
    "| Kind | Marker colour (OTIO) | Count |",
    "|---|---|---|",
    ...(Object.keys(DROP_KINDS) as DropKind[]).filter((k) => byKind.get(k)).map((k) => `| ${DROP_KINDS[k].label} | ${DROP_KINDS[k].color.toLowerCase()} | ${byKind.get(k)} |`),
    ...(byKind.size ? [] : ["| (nothing dropped) | | 0 |"]),
    "",
    ...cutCheckSection(cuts, ctx),
    ...brollSection(plan, ctx, positions, shots),
    ...chapterSection(plan, positions),
    ...cutawaySection(plan, ctx, positions),
    "## To review",
    "",
    ...(reviews.length ? reviews : ["Nothing is marked for review."]),
    "",
    ...sections.flatMap((s) => [s, ""]),
  );
  return lines.join("\n");
}

