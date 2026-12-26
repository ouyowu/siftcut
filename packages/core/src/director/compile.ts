import { REVIEW_BELOW, assemblePlan, newSegment, type Placed, type PlanWarning } from "../plan/assemble.ts";
import type { CutPlan, CutSegment, KeepPause } from "../plan/schema.ts";
import { paddedRange, sentenceRange, speechSpans, type Span } from "../plan/speech.ts";
import { validateCutPlan, type PlanContext } from "../plan/validate.ts";
import type { EditBrief } from "../presets/schema.ts";
import { songSection } from "../montage/index.ts";
import { audibleEnd, type Music } from "../music/index.ts";
import { DirectionSchema, type ClipSummary, type Direction } from "./schema.ts";

/** Something the director has to fix. */
export interface DirectionProblem {
  at: string;
  message: string;
}

export interface CompileInput extends PlanContext {
  brief: EditBrief;
  summaries: ReadonlyMap<string, ClipSummary>;
  /** A human's marks; they win over the director's. */
  humanMarks: KeepPause[];
  /** ISO timestamp; injectable so tests are deterministic. */
  createdAt?: string;
  /** The songs of music.json: the first loud under the teaser, then all of them in turn, low under the rest. */
  music?: readonly Music[] | null;
}

/** Null when `ids` are sentences of one clip, next to each other and in order; otherwise what is wrong. */
export function checkSentences(spans: Span[], ids: string[]): string | null {
  const all = [...new Set(spans.map((s) => s.id))];
  const unknown = ids.filter((id) => !all.includes(id));
  if (unknown.length) return `this clip has no sentence ${unknown.join(", ")}`;
  const first = all.indexOf(ids[0]!);
  return ids.every((id, n) => all[first + n] === id) ? null : `${ids.join(", ")} are not next to each other and in order: use one entry for each run`;
}

/** Turns the director's choices into a full cut plan. The plan is null until every problem is fixed. */
export function compileDirection(raw: Direction, input: CompileInput): { plan: CutPlan | null; problems: DirectionProblem[]; warnings: PlanWarning[] } {
  const direction = DirectionSchema.parse(raw);
  const { manifest, transcripts, brief, summaries } = input;
  const { padSec, dropRetakes } = brief.params;
  const problems: DirectionProblem[] = [];
  const clips = new Map(manifest.clips.map((c) => [c.id, c]));
  // An episode of a series: only its clips count.
  const scope = direction.clips ? new Set(direction.clips) : null;
  for (const id of direction.clips ?? []) if (!clips.has(id)) problems.push({ at: "clips", message: `no clip "${id}"` });
  const outside = (clipId: string) => scope !== null && !scope.has(clipId);
  const spans = new Map(Array.from(transcripts, ([id, t]) => [id, speechSpans(t)]));
  const key = (clipId: string, sentenceId: string) => JSON.stringify([clipId, sentenceId]);
  // Sentences left out (by the director or a summary: noise, whisper's inventions) never hold up a range.
  const leftOut = new Set([
    ...direction.dropped.flatMap((d) => d.sentenceIds.map((id) => key(d.clipId, id))),
    ...[...summaries].flatMap(([clipId, s]) => s.dropped.flatMap((d) => d.sentenceIds.map((id) => key(clipId, id)))),
  ]);
  // A range keeps the sentences inside it; one that only cuts into a sentence is caught below. A muted shot (B-roll, a
  // teaser shot) keeps none.
  const quiet = (k: { teaser?: boolean; muted?: boolean }) => k.teaser || k.muted;
  const placeOf = (k: { section?: string; hook?: boolean; lessons?: string[] }) => ({ ...(k.lessons?.length && { lessons: k.lessons }), ...(k.section && { section: k.section }), ...(k.hook && { hook: true as const }) });
  const idsOf = direction.keep.map((k) =>
    k.sentenceIds.length || k.start === undefined || k.end === undefined
      ? k.sentenceIds
      : quiet(k)
        ? []
        : [...new Set((spans.get(k.clipId) ?? []).filter((s) => s.end > k.start! && s.start < k.end! && !leftOut.has(key(k.clipId, s.id))).map((s) => s.id))],
  );
  const kept = new Set(direction.keep.flatMap((k, i) => idsOf[i]!.map((id) => key(k.clipId, id))));
  const takes = new Map(input.takes.flatMap((g) => [g.best, ...g.alternatives].map((t) => [key(t.clipId, t.sentenceId), { t, g }] as const)));

  const placed: Placed[] = [];
  direction.keep.forEach((k, i) => {
    const at = `keep[${i}]`;
    const clip = clips.get(k.clipId);
    if (!clip) return problems.push({ at, message: `no clip "${k.clipId}"` });
    if (outside(k.clipId)) return problems.push({ at, message: `${k.clipId} is not in this episode's clips: add it there or use another clip` });
    if (clip.status === "rejected") return problems.push({ at, message: `${k.clipId} was rejected by scan (${clip.rejectReasons.join(", ")})` });
    const review = k.review || k.confidence < REVIEW_BELOW;
    if (k.ambient && !quiet(k)) return problems.push({ at, message: "ambient is for a muted or teaser shot; any other keeps its own sound anyway" });
    if (quiet(k) && (k.sentenceIds.length || k.start === undefined)) return problems.push({ at, message: "a muted or teaser shot is a start–end range of picture, without sentenceIds" });
    if (k.teaser && direction.keep.slice(0, i).some((x) => !x.teaser)) return problems.push({ at, message: "teaser shots come first, before the first line" });

    const own = spans.get(clip.id) ?? [];
    const ids = idsOf[i]!;
    const range = !k.sentenceIds.length;
    if (range) {
      if (k.start === undefined || k.end === undefined) return problems.push({ at, message: "needs sentenceIds, or start and end" });
      if (k.end <= k.start || k.end > clip.durationSec + 0.0015) return problems.push({ at, message: `${k.start}–${k.end} is not a range within the clip (0–${clip.durationSec})` });
      // Parts of a sentence lie between its measured pauses: a range may start or end in a pause, not in a part.
      const cut = own.find((s) => ids.includes(s.id) && s.end > k.start! && s.start < k.end! && (s.start < k.start! || s.end > k.end!));
      if (cut) return problems.push({ at, message: `${k.start}–${k.end} cuts into ${cut.id}, spoken at ${cut.start}–${cut.end}: start and end the range outside it or in one of its pauses, or leave it out` });
    } else {
      if (k.start !== undefined || k.end !== undefined) return problems.push({ at, message: "has sentenceIds, so leave out start and end: SiftCut works them out" });
      const wrong = checkSentences(own, ids);
      if (wrong) return problems.push({ at, message: wrong });
    }

    const alternatives: CutPlan["segments"][number]["alternatives"] = [];
    const offer = (clipId: string, ids: string[]) => {
      const there = spans.get(clipId) ?? [];
      const bad = clips.has(clipId) ? checkSentences(there, ids) : `no clip "${clipId}"`;
      if (bad) return problems.push({ at: `${at}.alternatives`, message: bad });
      const { durationSec } = clips.get(clipId)!;
      const [first, last] = [sentenceRange(there, ids[0]!, padSec, durationSec), sentenceRange(there, ids.at(-1)!, padSec, durationSec)];
      return alternatives.push({ clipId, sentenceIds: ids, start: first.start, end: last.end, score: ids.length === 1 ? (takes.get(key(clipId, ids[0]!))?.t.total ?? null) : null });
    };
    for (const a of k.alternatives) offer(a.clipId, a.sentenceIds);
    const groups = dropRetakes ? new Set(ids.flatMap((id) => takes.get(key(clip.id, id))?.g ?? [])) : [];
    for (const g of groups)
      for (const t of [g.best, ...g.alternatives])
        if (!kept.has(key(t.clipId, t.sentenceId)) && !alternatives.some((a) => a.clipId === t.clipId && a.sentenceIds.includes(t.sentenceId))) offer(t.clipId, [t.sentenceId]);

    const takeRank = ids.length === 1 ? (takes.get(key(clip.id, ids[0]!))?.t.rank ?? null) : null;
    // Only what the summary dropped (engine noise whisper wrote as words) is under it: nothing said is cut into. A usable
    // line the director left out still may not be.
    const under = own.filter((s) => range && s.end > k.start! && s.start < k.end!);
    const onlyNoise = under.length > 0 && under.every((s) => summaries.get(clip.id)?.dropped.some((d) => d.sentenceIds.includes(s.id)));
    // A range plays as one piece, its pauses as they are: the director kept that picture.
    if (range) return placed.push({ index: -1, segment: { ...newSegment(clip.id, ids, k.start!, k.end!, k.reason, k.confidence), review, takeRank, alternatives, ...((ids.length || onlyNoise) && { asShot: true as const }), ...(quiet(k) && { muted: true as const }), ...(k.teaser && { teaser: true as const }), ...(quiet(k) && k.ambient && { ambient: true as const }), ...placeOf(k) } });
    let first = true;
    own.forEach((span, index) => {
      if (!k.sentenceIds.includes(span.id)) return;
      const { start, end } = paddedRange(own, index, padSec, clip.durationSec);
      const segment = newSegment(clip.id, [span.id], start, end, first ? k.reason : `${k.reason} (Continued.)`, k.confidence);
      placed.push({ index, segment: { ...segment, review, takeRank, alternatives: first ? alternatives : [], ...placeOf(k) } });
      first = false;
    });
    return;
  });

  // Everything else needs a reason: the director's, or else the one in the clip's summary.
  const dropped: CutPlan["dropped"] = [...direction.dropped];
  const explained = new Set(dropped.flatMap((d) => (d.sentenceIds.length ? d.sentenceIds : (spans.get(d.clipId) ?? []).map((s) => s.id)).map((id) => key(d.clipId, id))));
  const usedClips = new Set([...direction.keep.map((k) => k.clipId), ...dropped.filter((d) => !d.sentenceIds.length).map((d) => d.clipId)]);
  direction.cutaways.forEach((c, i) => {
    if (outside(c.clipId)) problems.push({ at: `cutaways[${i}]`, message: `${c.clipId} is not in this episode's clips: add it there or use another clip` });
  });
  for (const [name, list] of [["titles", direction.titles.map((t) => t.over)], ["subtitles", direction.subtitles]] as const)
    list.forEach((l, i) => {
      if (!("at" in l) && !kept.has(key(l.clipId, l.sentenceId))) problems.push({ at: `${name}[${i}]`, message: `${l.clipId} ${l.sentenceId} is not a line the cut keeps` });
    });
  for (const clip of manifest.clips) {
    if (outside(clip.id)) continue;
    if (clip.status === "rejected") {
      if (!usedClips.has(clip.id)) dropped.push({ clipId: clip.id, sentenceIds: [], reason: `Rejected by scan: ${clip.rejectReasons.join(", ")}.` });
      continue;
    }
    const s = summaries.get(clip.id);
    if (!s) {
      problems.push({ at: clip.id, message: "has no up-to-date summary: read the clip and save one first" });
      continue;
    }
    for (const d of s.dropped) {
      const ids = d.sentenceIds.filter((id) => !kept.has(key(clip.id, id)) && !explained.has(key(clip.id, id)));
      for (const id of ids) explained.add(key(clip.id, id));
      if (ids.length) dropped.push({ clipId: clip.id, sentenceIds: ids, reason: d.reason, ...(d.badFootage && { badFootage: true }) });
    }
    // Lines inside a muted shot that are not kept elsewhere: only their picture plays there.
    const muted = direction.keep.filter((k) => quiet(k) && k.clipId === clip.id);
    const silent = (spans.get(clip.id) ?? []).filter((x) => muted.some((k) => x.end > k.start! && x.start < k.end!) && !kept.has(key(clip.id, x.id)) && !explained.has(key(clip.id, x.id)));
    if (silent.length) dropped.push({ clipId: clip.id, sentenceIds: [...new Set(silent.map((x) => x.id))], reason: "Only its picture is used, muted." });
    if (!spans.get(clip.id)?.length && !usedClips.has(clip.id) && !s.usable.length) dropped.push({ clipId: clip.id, sentenceIds: [], reason: s.dropped.map((d) => d.reason).join(" "), ...(s.dropped.length && s.dropped.every((d) => d.badFootage) && { badFootage: true }) });
  }
  if (problems.length) return { plan: null, problems, warnings: [] };

  // What the summaries call usable and nobody mentioned is left out, and said: refused, 79 clips meant several hundred
  // problems and a list written by a script, which looked at nothing. The best of it is named, in case it was forgotten.
  const missed: { clipId: string; ids: string[]; score: number; text: string }[] = [];
  for (const clip of manifest.clips) {
    const s = summaries.get(clip.id);
    if (outside(clip.id) || clip.status === "rejected" || !s) continue;
    const all = [...new Set((spans.get(clip.id) ?? []).map((x) => x.id))];
    const ids = all.filter((id) => !kept.has(key(clip.id, id)) && !explained.has(key(clip.id, id)) && !dropped.some((d) => d.clipId === clip.id && (!d.sentenceIds.length || d.sentenceIds.includes(id))));
    if (all.length ? !ids.length : usedClips.has(clip.id) || direction.cutaways.some((c) => c.clipId === clip.id) || dropped.some((d) => d.clipId === clip.id)) continue;
    dropped.push({ clipId: clip.id, sentenceIds: ids, reason: "Usable, not chosen for this cut." });
    const best = s.usable.filter((u) => !u.sentenceIds.length || u.sentenceIds.some((id) => ids.includes(id))).sort((a, b) => b.score - a.score)[0];
    missed.push({ clipId: clip.id, ids, score: best?.score ?? 0, text: best?.reason ?? s.summary });
  }

  const keepPauses = [...direction.keepPauses.map((k): KeepPause => ({ ...k, by: "director" })), ...input.humanMarks];
  const warnings: PlanWarning[] = [];
  if (missed.length) {
    // A clip without lines counts as one shot.
    const lines = missed.reduce((n, m) => n + Math.max(1, m.ids.length), 0);
    const top = missed.sort((a, b) => b.score - a.score).slice(0, MISSED_SHOWN).map((m) => `${m.clipId}${m.ids.length ? ` ${m.ids.join(", ")}` : ""} (${m.score}): ${m.text.length > 80 ? `${m.text.slice(0, 80)}…` : m.text}`);
    warnings.push({ code: "not_chosen", message: `${lines} usable lines and shots in ${missed.length} clips are neither kept nor in dropped, so they are left out as "not chosen". Look through the best of them for something forgotten:\n${top.join("\n")}` });
  }
  const assembled = assemblePlan({ placed, spans, brief, dropped, keepPauses, createdAt: input.createdAt, warnings });
  const plan: CutPlan = { ...assembled, ...(direction.cutaways.length && { cutaways: direction.cutaways }), ...(direction.titles.length && { titles: direction.titles }), ...(direction.subtitles.length && { subtitles: direction.subtitles }), ...(direction.zooms.length && { zooms: direction.zooms }), ...(direction.captionStyle && { captionStyle: direction.captionStyle }), ...(direction.titleSounds && { titleSounds: direction.titleSounds }), ...(direction.clips && { clips: direction.clips }) };
  musicUnder(plan, input.music ?? [], warnings, clips);
  movement(plan, clips);
  const target = brief.params.targetDurationSec;
  if (target !== null && plan.totalDurationSec > target) warnings.push({ code: "over_target", message: `The cut is ${plan.totalDurationSec.toFixed(1)}s, ${(plan.totalDurationSec - target).toFixed(1)}s over the target.` });
  const invalid = validateCutPlan(plan, input);
  return { plan: invalid.length ? null : plan, problems: invalid.map(({ at, message }) => ({ at: named(plan, at), message })), warnings };
}

/** How many left-out clips a warning names, the best first. */
const MISSED_SHOWN = 12;

/** "segments[41]" counts the plan's pieces, not the director's keeps: with the clip and times it can be found. */
function named(plan: CutPlan, at: string): string {
  const s = plan.segments[Number(/^segments\[(\d+)\]/.exec(at)?.[1] ?? -1)];
  return s ? `${at} (${s.clipId} ${s.start}–${s.end})` : at;
}

/** The teaser shots the cut opens with. A plan made before segments said so: its leading muted shots. */
function teaserOf(plan: CutPlan): CutSegment[] {
  const marked = plan.segments.some((s) => s.teaser);
  const first = plan.segments.findIndex((s) => (marked ? !s.teaser : !s.muted));
  return plan.segments.slice(0, first < 0 ? plan.segments.length : first);
}

/** Longest dissolve between teaser shots, in seconds (a finished film's teaser used 0.6 s effects). */
export const TEASER_DISSOLVE_SEC = 0.5;

/**
 * The teaser moves: each shot a slow push in or pull out, in turn, and a dissolve (at most TEASER_DISSOLVE_SEC and a
 * third of either shot, where both files have half of it beyond the cut) into each next shot and into the first line.
 * A teaser shot without that half beyond it is moved within its clip, as long as it is (so its cut stays on the beat):
 * shots picked from a clip's first or last moment left 6 of 8 cuts hard (REPORT-4 §d). The same dissolve where an
 * episode's next section begins, picture to picture: with no line to open it, nothing else says that it does.
 */
function movement(plan: CutPlan, clips: ReadonlyMap<string, { durationSec: number }>) {
  const count = plan.segments.filter((s) => s.teaser).length;
  for (let k = 0; k < plan.segments.length; k++) {
    const s = plan.segments[k]!;
    const before = plan.segments[k - 1];
    const newSection = s.muted && before?.muted && s.section !== undefined && s.section !== before.section;
    if (k > count && !newSection) continue;
    if (k < count) {
      s.motion = k % 2 ? "out" : "in";
      s.reason += k % 2 ? " Slow pull out." : " Slow push in.";
    }
    const prev = plan.segments[k - 1];
    if (!prev) continue;
    const sec = Math.floor(Math.min(TEASER_DISSOLVE_SEC, (prev.end - prev.start) / 3, (s.end - s.start) / 3) * 1000) / 1000;
    const ms = (x: number) => Math.round(x * 1000) / 1000;
    const move = (x: CutSegment, by: number) => {
      [x.start, x.end] = [ms(x.start + by), ms(x.end + by)];
      x.reason += ` Moved ${Math.abs(by).toFixed(2)}s ${by > 0 ? "later" : "earlier"} in its clip for the dissolve.`;
    };
    // The shot before may move earlier only as far as its own dissolve in allows.
    const early = prev.end + sec / 2 - clips.get(prev.clipId)!.durationSec;
    if (early > 0 && k - 1 < count && prev.start - early >= (prev.transition?.sec ?? 0) / 2) move(prev, -early);
    const late = sec / 2 - s.start;
    if (late > 0 && k < count && s.end + late <= clips.get(s.clipId)!.durationSec) move(s, late);
    if (prev.end + sec / 2 <= clips.get(prev.clipId)!.durationSec && s.start - sec / 2 >= 0) {
      s.transition = { type: "dissolve", sec };
      s.reason += " Dissolves in.";
    }
  }
}

/** The song under the speech and B-roll after the teaser, in dB: a bed, as in a finished film (REPORT-CONCAT-COMPARE: −17 LUFS under the teaser, −32 under the rest). */
export const BED_GAIN_DB = -15;
/** The least of a song the bed plays: the song before gives up its end for it. */
export const MIN_BED_SONG_SEC = 15;

/**
 * The songs of music.json under the cut. Under the teaser (the muted shots it opens with): the first song from the beat
 * that begins its loudest stretch, each shot's end moved to the nearest beat (each at least 1 s and inside its clip), so
 * the cuts fall on the music. Then, BED_GAIN_DB lower, on to the end of the cut: the rest of that song, then each next
 * song from its top, starting the list again when it runs out (one 2-minute song looped 4.4 times under EP1, Japan).
 */
function musicUnder(plan: CutPlan, playlist: readonly Music[], warnings: PlanWarning[], clips: ReadonlyMap<string, { durationSec: number }>) {
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const music = playlist.filter((m) => m.durationSec > 1);
  if (!music.length) {
    if (plan.segments.some((s) => s.muted)) warnings.push({ code: "no_music", message: "The muted shots have no music: run `siftcut music <folder> <song>` and save the cut again, or add music in the editor." });
    return;
  }
  const teaser = plan.segments.filter((s) => s.teaser);
  const songs: NonNullable<CutPlan["music"]> = [];
  // The bed plays each song to where it is still heard, not into its fade-out and the silence after it.
  const songOf = (m: Music) => ({ file: m.file, durationSec: audibleEnd(m), bpm: m.bpm });
  let at = 0;
  let from = 0;
  if (teaser.length) {
    const start = songSection(music[0]!, teaser.reduce((a, s) => a + s.end - s.start, 0));
    const beats = music[0]!.beats.map((b) => b.time - start).filter((t) => t > 0);
    for (const s of teaser) {
      const want = at + s.end - s.start;
      const beat = beats.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a), Infinity);
      const end = ms(s.start + beat - at);
      if (Number.isFinite(beat) && end - s.start >= 1 && end <= clips.get(s.clipId)!.durationSec) s.end = end;
      at += s.end - s.start;
    }
    songs.push({ ...songOf(music[0]!), start, at: 0, length: ms(at) });
    from = start + at;
  }
  plan.totalDurationSec = ms(plan.segments.reduce((a, s) => a + s.end - s.start, 0));
  songs.push(...bedUnder(music.map(songOf), plan.totalDurationSec, at, from, true));
  const repeats = musicRepeats(songs);
  if (repeats) warnings.push(repeats);
  if (songs.length) plan.music = songs;
}

/**
 * A song that comes back after another one, or loops (EP2 v4: the first song again for 15 s near the end, without a
 * warning). Saving the cut and exporting it both say so.
 */
export function musicRepeats(songs: Song[]): { code: "music_repeats"; message: string } | null {
  const goesOn = (a: Song, b: Song) => a.file === b.file && Math.abs(a.start + (a.length ?? 0) - b.start) < 0.01;
  const again = songs.reduce((sum, s, i) => (i > 0 && !goesOn(songs[i - 1]!, s) && songs.slice(0, i).some((p) => p.file === s.file) ? sum + (s.length ?? 0) : sum), 0);
  return again >= 1 ? { code: "music_repeats", message: `The music under the cut repeats: songs come back for ${again.toFixed(0)} s. Add songs to music.json (\`siftcut music <folder> <songs...>\`) and save the cut again.` } : null;
}

type Song = NonNullable<CutPlan["music"]>[number];

/**
 * The bed from `at` seconds into the cut to its end: the songs in turn, the first from `from` seconds into it. With two
 * songs or more the last ends the cut, playing to its own end as the cut ends (an outro; EP1-V2 §3 had it in the middle).
 */
function bedUnder(playlist: readonly Pick<Song, "file" | "durationSec" | "bpm">[], total: number, at: number, from: number, rises: boolean): Song[] {
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const songs: Song[] = [];
  const list = playlist.filter((m) => m.durationSec >= 1);
  if (!list.length) return songs;
  const last = list.length > 1 ? list.at(-1)! : null;
  const fill = last ? list.slice(0, -1) : list;
  const lay = (m: (typeof list)[number], start: number, length: number) => {
    songs.push({ file: m.file, durationSec: m.durationSec, bpm: m.bpm, start: ms(start), at: ms(at), length: ms(length), gainDb: BED_GAIN_DB, ...(rises && { rises }) });
    at += length;
  };
  const endAt = last ? Math.max(at, total - last.durationSec) : total;
  for (let n = 0; endAt - at > 0.05; n++) {
    const m = fill[n % fill.length]!;
    if (m.durationSec - from < 1) {
      from = 0;
      continue;
    }
    let length = Math.min(m.durationSec - from, endAt - at);
    // A few seconds of a song would only flash by (EP2 v3: 5.5 s of one from its top, before the last song): the one
    // before ends earlier, under its fade-out, so this one plays MIN_BED_SONG_SEC.
    const prev = songs.at(-1);
    const short = Math.min(MIN_BED_SONG_SEC, m.durationSec - from) - length;
    if (short > 0 && prev && prev.length! - short >= MIN_BED_SONG_SEC) {
      prev.length = ms(prev.length! - short);
      at -= short;
      length += short;
    }
    lay(m, from, length);
    from = 0;
  }
  if (last && total - at > 0.05) lay(last, Math.max(0, last.durationSec - (total - at)), total - at);
  return songs;
}

/**
 * The music of a talking cut laid again after an edit changed its length (an edit knows no beats, and does not move
 * the teaser): the teaser's song as it was, then the bed over the new length, the songs in the order they came.
 */
export function relayMusic(plan: CutPlan): void {
  if (!plan.music || plan.kind === "montage") return;
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const teaserSec = ms(teaserOf(plan).reduce((a, s) => a + s.end - s.start, 0));
  const loud = plan.music[0]!.gainDb === undefined && teaserSec > 0 ? { ...plan.music[0]!, length: teaserSec } : null;
  const playlist = [...new Map(plan.music.map((m) => [m.file, { file: m.file, durationSec: m.durationSec, bpm: m.bpm }])).values()];
  const songs = [...(loud ? [loud] : []), ...bedUnder(playlist, plan.totalDurationSec, loud ? teaserSec : 0, loud ? loud.start + teaserSec : 0, plan.music.some((m) => m.rises))];
  if (songs.length) plan.music = songs;
  else delete plan.music;
}
