import { checkLessonIds, lessonsFor } from "../lessons/index.ts";
import { readOutline } from "../series/index.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { savePlan } from "../plan/save.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clip, Manifest } from "../manifest/schema.ts";
import { CUT_PLAN_BACKUP_FILE, CUT_PLAN_FILE, loadContext, readCutPlan } from "../plan/index.ts";
import type { PlanWarning } from "../plan/assemble.ts";
import type { CutPlan } from "../plan/schema.ts";
import type { PlanContext } from "../plan/validate.ts";
import { round3, sentenceRange, speechSpans } from "../plan/speech.ts";
import { EDIT_BRIEF_FILE, readEditBrief } from "../presets/index.ts";
import type { EditBrief } from "../presets/schema.ts";
import { rejectLinkedOutput, reviewCopyPath } from "../paths.ts";
import { probeColor } from "../color/detect.ts";
import { TURNED_WHY, doubtedTurns } from "../montage/index.ts";
import { resolveToolPaths } from "../tools.ts";
import { CONTENT_FILE, readContent } from "../content/index.ts";
import { MUSIC_FILE, readPlaylist } from "../music/index.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { isFillerOnly } from "../plan/build.ts";
import { readTranscript } from "../transcribe/index.ts";
import { findKeeps, findRestarts } from "../transcribe/restarts.ts";
import type { Transcript } from "../transcribe/schema.ts";
import { checkSentences, compileDirection, type DirectionProblem } from "./compile.ts";
import { materialReport } from "./report.ts";
import { ClipSummarySchema, SummaryInputSchema, type ClipSummary, type Direction, type SummaryInput } from "./schema.ts";

export * from "./schema.ts";
export { compileDirection } from "./compile.ts";
export type { CompileInput, DirectionProblem } from "./compile.ts";
export { LOOK_MAX, LOOK_TILES, lookAt, type Stretch } from "./look.ts";
export { materialReport } from "./report.ts";
export { getCandidates, getMontage, replaceShots, MONTAGE_SHEET_DIR, type ShotChange } from "./montage.ts";

// What an AI director reads and writes. Nothing here calls a model or touches the footage.

export const SUMMARY_DIR = "summaries";
export const REPORT_FILE = "report.md";

async function transcriptOf(clip: Clip, workDir: string): Promise<Transcript | null> {
  return clip.status === "candidate" && clip.transcript ? readTranscript(join(workDir, clip.transcript)) : null;
}

/** Changes when the footage or its sentences do, because sentence ids may then mean something else. */
function basisOf(clip: Clip, t: Transcript | null): string {
  const sentences = t?.sentences.map((s) => [s.id, s.text, s.speechStart, s.speechEnd]) ?? null;
  return createHash("sha256").update(JSON.stringify([clip.mtimeMs, clip.durationSec, sentences])).digest("hex").slice(0, 16);
}

async function readSummary(clip: Clip, t: Transcript | null, workDir: string): Promise<ClipSummary | null> {
  const path = join(workDir, SUMMARY_DIR, `${clip.id}.json`);
  if (!existsSync(path)) return null;
  const r = ClipSummarySchema.safeParse(JSON.parse(await readFile(path, "utf8")));
  return r.success && r.data.basis === basisOf(clip, t) ? r.data : null;
}

async function readSummaries(manifest: Manifest, transcripts: ReadonlyMap<string, Transcript>, workDir: string): Promise<Map<string, ClipSummary>> {
  const out = new Map<string, ClipSummary>();
  for (const clip of manifest.clips) {
    const s = clip.status === "candidate" ? await readSummary(clip, transcripts.get(clip.id) ?? null, workDir) : null;
    if (s) out.set(clip.id, s);
  }
  return out;
}

/** The shots the director tagged, per clip, from up-to-date summaries. */
export async function clipShots(ctx: Pick<PlanContext, "manifest" | "transcripts">, workDir: string): Promise<Map<string, ClipSummary["shots"]>> {
  const summaries = await readSummaries(ctx.manifest, ctx.transcripts, workDir);
  return new Map([...summaries].flatMap(([id, s]) => (s.shots.length ? [[id, s.shots] as const] : [])));
}

async function readTranscripts(manifest: Manifest, workDir: string): Promise<Map<string, Transcript>> {
  const out = new Map<string, Transcript>();
  for (const clip of manifest.clips) {
    const t = await transcriptOf(clip, workDir);
    if (t) out.set(clip.id, t);
  }
  return out;
}

async function briefFor(workDir: string): Promise<EditBrief> {
  const path = join(workDir, EDIT_BRIEF_FILE);
  if (!existsSync(path)) throw new Error(`No ${EDIT_BRIEF_FILE} in ${workDir}: the user has to run \`siftcut brief\` first.`);
  return readEditBrief(path);
}

async function currentPlan(workDir: string): Promise<CutPlan | null> {
  const path = join(workDir, CUT_PLAN_FILE);
  return existsSync(path) ? readCutPlan(path) : null;
}

const flagsOf = (clip: Clip) => Object.entries(clip.flags).flatMap(([name, on]) => (on ? [name] : []));

/** The brief and a short entry per clip: what the director starts with. */
export async function getProject(manifestPath: string) {
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);
  const transcripts = await readTranscripts(manifest, workDir);
  const summaries = await readSummaries(manifest, transcripts, workDir);
  const outline = await readOutline(manifest.footageDir);
  const brief = await briefFor(workDir);
  return {
    brief,
    /** What the user agreed to after earlier films of this kind (`siftcut lessons`). */
    lessons: await lessonsFor(brief.presetId),
    cutPlanExists: existsSync(join(workDir, CUT_PLAN_FILE)),
    ...(outline && { outline }),
    clips: manifest.clips.map((c) => ({
      id: c.id,
      file: c.relPath,
      durationSec: c.durationSec,
      recordedAt: c.creationTime.valid ? c.creationTime.value : null,
      flags: flagsOf(c),
      ...(c.status === "rejected"
        ? { rejected: c.rejectReasons }
        : { sentences: transcripts.get(c.id)?.sentences.length ?? (c.flags.mostlySilent || c.flags.noAudio ? 0 : "not transcribed"), summary: summaries.has(c.id) ? "saved" : "missing" }),
    })),
  };
}

async function findClip(manifestPath: string, clipId: string) {
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);
  const clip = manifest.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error(`No clip "${clipId}" in the manifest.`);
  if (clip.status === "rejected") throw new Error(`${clipId} was rejected by scan (${clip.rejectReasons.join(", ")}), so it needs no summary.`);
  return { workDir, manifest, clip, transcript: await transcriptOf(clip, workDir) };
}

/** Everything about one clip. `contactSheet.path` is a JPEG whose tiles show `times`, left to right, top to bottom. */
export async function getClip(manifestPath: string, clipId: string) {
  const { workDir, clip, transcript } = await findClip(manifestPath, clipId);
  // What the speaker said about a take while shooting (restart phrases, "cut that", "keep that").
  const sentences = transcript?.sentences ?? [];
  const onSet = new Map<string, string>();
  for (const [id, r] of findRestarts(sentences, isFillerOnly))
    onSet.set(id, r.kind === "cue" ? "a restart phrase or shooting command, not content" : r.kind === "cut" ? `marked to cut ("${r.cue}")` : `unfinished, abandoned at "${r.cue}"`);
  for (const [id, cue] of findKeeps(sentences, isFillerOnly)) onSet.set(id, `marked to keep ("${cue}"): use this take`);
  // For clients that can watch video: the review page's small copy, same times as the clip, once `siftcut review` made it.
  const video = reviewCopyPath(workDir, clip.id);
  const turned = (await doubtedTurns([clip], async (file) => (await probeColor(file, resolveToolPaths())).camera)).size > 0;
  // The local model's first pass (`siftcut tag`), without the image vectors.
  const tagged = existsSync(join(workDir, CONTENT_FILE)) ? (await readContent(join(workDir, CONTENT_FILE))).clips.find((c) => c.clipId === clip.id) : undefined;
  return {
    id: clip.id,
    file: clip.relPath,
    durationSec: clip.durationSec,
    flags: flagsOf(clip),
    quality: clip.quality,
    ...(turned && { rotation: `May lie on its side or upside down (${TURNED_WHY}). If the contact sheet shows it so, do not use its picture.` }),
    // Shake: % of the frame per 1/30 s; under 0.1 steady, over 0.35 very shaky (prefer steadier B-roll).
    scenes: clip.scenes.map(({ start, end, shake }, scene) => ({ scene, start, end, ...(shake !== null && { shake }) })),
    ...((clip.measures.video?.shake.length ?? 0) > 0 && { shakePerSecond: clip.measures.video!.shake }),
    ...(transcript?.discarded && { transcriptDiscarded: `${transcript.discarded.reason}; treat this clip as footage without speech` }),
    sentences: sentences.map((s) => ({
      id: s.id,
      text: s.text,
      start: s.speechStart,
      end: s.speechEnd,
      ...(s.pauses.length && { pauses: s.pauses }),
      ...(s.ng && { ng: `${s.ngReason}, said again in ${s.retakeOf}` }),
      ...(onSet.has(s.id) && { onSet: onSet.get(s.id) }),
    })),
    ...(existsSync(video) && { video }),
    ...(tagged && {
      localTags: tagged.frames.map((f) => ({ time: f.time, shows: f.tags.map((t) => `${t.id} ${t.score.toFixed(2)}`), framing: f.framing.id, unusable: f.unusable })),
      unusableStretches: tagged.unusable,
      ...(tagged.turned?.length && { notUpright: tagged.turned.map((t) => ({ start: t.start, end: t.end, turnClockwise: t.turn })) }),
    }),
    contactSheet: clip.contactSheet && { path: join(workDir, clip.contactSheet.file), columns: clip.contactSheet.columns, times: clip.contactSheet.times },
  };
}

/** Saves one clip's summary and updates report.md. With problems, nothing is saved. */
export async function saveClipSummary(manifestPath: string, raw: SummaryInput): Promise<{ problems: DirectionProblem[]; summaryPath: string | null; reportPath: string | null }> {
  const input = SummaryInputSchema.parse(raw);
  const { workDir, manifest, clip, transcript } = await findClip(manifestPath, input.clipId);
  const spans = transcript ? speechSpans(transcript) : [];
  const problems: DirectionProblem[] = [];
  const seen = new Map<string, string>();

  const resolve = <T extends SummaryInput["dropped"][number]>(part: T, at: string) => {
    const ids = part.sentenceIds ?? [];
    if (!ids.length) {
      const { start, end } = part;
      if (start === undefined || end === undefined) problems.push({ at, message: "needs sentenceIds, or start and end" });
      else if (end <= start || end > clip.durationSec + 0.0015) problems.push({ at, message: `${start}–${end} is not a range within the clip (0–${clip.durationSec})` });
      return { ...part, sentenceIds: ids, start: start ?? 0, end: end ?? 0 };
    }
    if (part.start !== undefined || part.end !== undefined) problems.push({ at, message: "has sentenceIds, so leave out start and end" });
    const wrong = checkSentences(spans, ids);
    if (wrong) {
      problems.push({ at, message: wrong });
      return { ...part, sentenceIds: ids, start: 0, end: 0 };
    }
    for (const id of ids) {
      if (seen.has(id)) problems.push({ at, message: `${id} is also in ${seen.get(id)}` });
      seen.set(id, at);
    }
    return { ...part, sentenceIds: ids, start: sentenceRange(spans, ids[0]!, 0, clip.durationSec).start, end: sentenceRange(spans, ids.at(-1)!, 0, clip.durationSec).end };
  };
  const usable = input.usable.map((p, i) => resolve(p, `usable[${i}]`));
  const dropped = input.dropped.map((p, i) => resolve(p, `dropped[${i}]`));
  const left = [...new Set(spans.map((s) => s.id))].filter((id) => !seen.has(id));
  if (left.length && !problems.length) problems.push({ at: clip.id, message: `neither usable nor dropped: ${left.join(", ")}` });
  if (!usable.length && !dropped.length) problems.push({ at: clip.id, message: "list what is usable, or say in dropped why nothing is" });
  // Every scene tagged once, like every sentence: B-roll suggestions will rely on it.
  const tagged = input.shots.map((s) => s.scene);
  for (const [i, n] of tagged.entries()) {
    if (n >= clip.scenes.length) problems.push({ at: `shots[${i}]`, message: `the clip has ${clip.scenes.length} scenes (0–${clip.scenes.length - 1})` });
    else if (tagged.indexOf(n) !== i) problems.push({ at: `shots[${i}]`, message: `scene ${n} is tagged twice` });
  }
  const untagged = clip.scenes.flatMap((_, i) => (tagged.includes(i) ? [] : [i]));
  if (untagged.length) problems.push({ at: clip.id, message: `tag every scene in shots; missing: ${untagged.join(", ")}` });
  const shots = [...input.shots].sort((a, b) => a.scene - b.scene).flatMap(({ scene, ...tags }) => (clip.scenes[scene] ? [{ start: clip.scenes[scene]!.start, end: clip.scenes[scene]!.end, ...tags }] : []));

  const summaryPath = join(workDir, SUMMARY_DIR, `${clip.id}.json`);
  const reportPath = join(workDir, REPORT_FILE);
  if (problems.length) return { problems, summaryPath: null, reportPath: null };

  const summary = ClipSummarySchema.parse({ schema: "siftcut.summary", version: 1, clipId: clip.id, basis: basisOf(clip, transcript), summary: input.summary, usable, dropped, shots } satisfies ClipSummary);
  for (const path of [join(workDir, SUMMARY_DIR), summaryPath, reportPath]) rejectLinkedOutput(path);
  await mkdir(join(workDir, SUMMARY_DIR), { recursive: true });
  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  const transcripts = await readTranscripts(manifest, workDir);
  await writeFile(reportPath, materialReport(manifest, transcripts, await readSummaries(manifest, transcripts, workDir)));
  return { problems, summaryPath, reportPath };
}

/** What the director needs to plan the whole cut: the summaries instead of every transcript. */
export async function getPlanMaterial(manifestPath: string) {
  const workDir = manifestDir(manifestPath);
  const ctx = await loadContext(manifestPath);
  const brief = await briefFor(workDir);
  const summaries = await readSummaries(ctx.manifest, ctx.transcripts, workDir);
  const candidates = ctx.manifest.clips.filter((c) => c.status === "candidate");
  // One sentence a line with its id and times, to name it or cut a range by it without fetching the clip again.
  const textOf = (clipId: string, ids: string[]) => (ctx.transcripts.get(clipId)?.sentences ?? []).filter((s) => ids.includes(s.id)).map((s) => `${s.id} ${round3(s.start)}–${round3(s.end)}: ${s.text}`).join("\n");
  return {
    brief,
    lessons: await lessonsFor(brief.presetId),
    missingSummaries: candidates.filter((c) => !summaries.has(c.id)).map((c) => c.id),
    clips: candidates.flatMap((c) => {
      const s = summaries.get(c.id);
      if (!s) return [];
      const spans = ctx.transcripts.has(c.id) ? speechSpans(ctx.transcripts.get(c.id)!) : [];
      const pauses = spans.slice(1).flatMap((span, i) => {
        const before = spans[i]!;
        return span.start - before.end > brief.params.maxPauseSec ? [`${round3(before.end)}–${round3(span.start)} ${before.id === span.id ? "in" : "after"} ${before.id}`] : [];
      });
      return [{
        id: c.id,
        recordedAt: c.creationTime.valid ? c.creationTime.value : null,
        summary: s.summary,
        usable: s.usable.map((u) => (u.sentenceIds.length ? { ...u, text: textOf(c.id, u.sentenceIds) } : u)),
        dropped: s.dropped,
        shots: s.shots,
        longPauses: pauses,
      }];
    }),
    repeatedLines: ctx.takes.map((g) => ({
      line: g.line,
      review: g.reviewReason,
      takes: [g.best, ...g.alternatives].map((t) => ({ clipId: t.clipId, sentenceId: t.sentenceId, text: t.text, score: t.total, reason: t.reason })),
    })),
    humanMarks: (await currentPlan(workDir))?.keepPauses.filter((k) => !k.by) ?? [],
  };
}

export interface SaveDirectionOptions {
  /** Only report problems. */
  checkOnly?: boolean;
  /** Replace an existing cut_plan.json (saved as cut_plan.backup.json first; a human's marked pauses are kept). */
  replace?: boolean;
}

export interface SaveDirectionResult {
  plan: CutPlan | null;
  problems: DirectionProblem[];
  warnings: PlanWarning[];
  /** null when nothing was written. */
  planPath: string | null;
  backupPath: string | null;
}

/** Turns the director's choices into cut_plan.json. With problems, nothing is written. */
export async function saveDirection(manifestPath: string, direction: Direction, o: SaveDirectionOptions = {}): Promise<SaveDirectionResult> {
  const workDir = manifestDir(manifestPath);
  const path = join(workDir, CUT_PLAN_FILE);
  const exists = existsSync(path);
  if (exists && !o.checkOnly && !o.replace) throw new Error(`${CUT_PLAN_FILE} already exists and may have been edited by hand. Ask the user before replacing it.`);
  const old = await currentPlan(workDir);
  const ctx = await loadContext(manifestPath);
  const brief = await briefFor(workDir);
  const unknown = await checkLessonIds(brief.presetId, direction.keep.map((k, i) => ({ at: `keep[${i}].lessons`, ids: k.lessons ?? [] })));
  if (unknown.length) return { plan: null, problems: unknown, warnings: [], planPath: null, backupPath: null };
  const result = compileDirection(direction, {
    ...ctx,
    brief,
    summaries: await readSummaries(ctx.manifest, ctx.transcripts, workDir),
    humanMarks: old?.keepPauses.filter((k) => !k.by) ?? [],
    music: existsSync(join(workDir, MUSIC_FILE)) ? await readPlaylist(join(workDir, MUSIC_FILE)) : [],
  });
  if (!result.plan || o.checkOnly) return { ...result, planPath: null, backupPath: null };
  const backupPath = exists ? join(workDir, CUT_PLAN_BACKUP_FILE) : null;
  await savePlan(path, result.plan, { backup: backupPath });
  return { ...result, planPath: path, backupPath };
}
