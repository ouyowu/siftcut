import { rejectLinkedOutput } from "../paths.ts";
import { existsSync, readdirSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { clipShots } from "../director/index.ts";
import { musicRepeats } from "../director/compile.ts";
import { BALANCE_FILE, COLOR_PLAN_FILE, detectColor, isBeforeDjiMeta, readBalance, readColorPlan, type ColorPlan } from "../color/index.ts";
import { noopProgress, type ProgressHandler } from "../events.ts";
import type { Clip } from "../manifest/schema.ts";
import { probeMedia } from "../media/probe.ts";
import { CUT_PLAN_FILE, type CutPlan, type PlanProblem, type Song, type TitleSounds } from "../plan/index.ts";
import { captionsWithoutCut } from "../plan/words.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { framesToSeconds, fromSecondsFloat, mul, parseRational, secondsToFrames, toNumber } from "../time/rational.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { balanceCdl } from "./cdl.ts";
import { toFcpxml } from "./fcpxml.ts";
import { toOtio } from "./otio.ts";
import { toMarkersEdl } from "./markers-edl.ts";
import { toXmeml } from "./xmeml.ts";
import { renderPreview, type PreviewWarning } from "./preview.ts";
import { checkCuts, type CutCheck } from "./qc.ts";
import { TITLES_DIR, taiwanese, placeTitles, subtitleCues, timelineCaptions, titlePieces, titlesJson, toSrt, type PlacedTitle } from "./titles.ts";

/** Audio fade at a cut that falls in sound (QC's cuts_sound), instead of the frame or two of every cut. */
export const SOFT_FADE_SEC = 0.12;

/** A cut in sound (a word or breath) gets a longer fade, at most a quarter of its piece, so it does not stop dead (EP1-V2's sushi stretch). */
export function softenCutsInSound(timeline: Timeline, cuts: CutCheck[]): void {
  for (const c of cuts.filter((c) => c.problem === "cuts_sound")) {
    const at = secondsToFrames(fromSecondsFloat(c.at), timeline.fps);
    const p = timeline.pieces.find((p) => p.media.clipId === c.clipId && (c.side === "in" ? p.offset === at : p.offset + p.duration === at));
    const soft = p ? [secondsToFrames(fromSecondsFloat(SOFT_FADE_SEC), timeline.fps), p.duration / 4n].reduce((a, b) => (b < a ? b : a)) : 0n;
    if (p && soft > p.fade) {
      p.fade = soft;
      c.fadeSec = toNumber(framesToSeconds(soft, timeline.fps));
    }
  }
}
import { writeSeams, seamSection, SEAM_DIR } from "./seams.ts";
import { chapterLines, chapterMarkers, chaptersOf, clock, cutawayLead, cutawayMarkers, decisionLedger, rejectMarkers, rejectedSegments, type RejectedSegment } from "./review.ts";
import { END_FADE_SEC, buildTimeline, levelAt, parseFps, parseTimecode, type ExportMedia, type Timeline, type TimelineMusic, type TimelineSound } from "./timeline.ts";
import { AMBIENT_LUFS, AMBIENT_PEAK_DBTP, MUSIC_LUFS, PEAK_DBTP, PEAK_OVER_MUSIC_DBTP, SPEECH_LUFS, measureLoudness, speechGain } from "./loudness.ts";
import { beatOffsets, deliverySection, offBeatMs } from "./delivery.ts";
import { MUSIC_FILE, readPlaylist } from "../music/index.ts";
import { CONTENT_FILE, readContent } from "../content/index.ts";
import { invalidMessage, preflightCutPlan, preflightSection, writePreflight, type PreflightReport } from "./preflight.ts";
import { framingFinder, selfCheck, selfCheckSection } from "./selfcheck.ts";
import { writeResolveScripts, type ResolveFolders, type ResolveScripts } from "./resolve-scripts.ts";
import { VERIFY_FILE, layoutOf, verifyPreview, verifySection, type VerifyResult } from "./verify.ts";

export { buildTimeline, formatTimecode, parseFps, parseTimecode, zoomKeys } from "./timeline.ts";
export type { ExportMedia, Piece, Timeline, TimelineMarker } from "./timeline.ts";
export { toFcpxml, toEventFcpxml } from "./fcpxml.ts";
export { organizeFootage, recordingDay, ORGANIZE_FILE, type OrganizeOptions, type OrganizeResult } from "./organize.ts";
export { toOtio } from "./otio.ts";
export { toXmeml } from "./xmeml.ts";
export { renderPreview } from "./preview.ts";
export { readSeams, SEAM_DIR, SEAM_FRAMES, type Seam } from "./seams.ts";
export { rejectedSegments, decisionLedger, dropClassifier, rejectMarkers, DROP_KINDS } from "./review.ts";
export type { DropKind, RejectedSegment } from "./review.ts";
export { NOISY_AUDIO_BELOW, checkCuts, cutMargin } from "./qc.ts";
export { TITLES_DIR, TITLE_SEC, taiwanese, heardAt, placeTitles, splitNames, subtitleCues, subtitleLines, timelineCaptions, titlePieces, toSrt } from "./titles.ts";
export type { CutCheck } from "./qc.ts";
export type { PreviewWarning, RenderPreviewOptions } from "./preview.ts";
export { PREFLIGHT_FILE, LANDING_SEC, beatLandings, preflight, preflightCutPlan, writePreflight, PreflightSchema } from "./preflight.ts";
export type { PreflightItem, PreflightReport, PreflightResult } from "./preflight.ts";
export { LONG_HOLD_SEC, SAME_RUN, framingFinder, selfCheck, selfCheckSection, type SelfCheck } from "./selfcheck.ts";
export { VERIFY_FILE, VERIFY_NOTE, VERIFY_NOTE_ZH, layoutOf, verifyLines, verifyPreview, verifyTiles, type CutLayout, type VerifyResult, type VerifyTile } from "./verify.ts";

export { lutsLua, resolveFolders, type ResolveFolders, type ResolveScripts } from "./resolve-scripts.ts";

export const EXPORT_DIR = "export";
/** xml: Final Cut Pro 7 XML, for Premiere Pro. */
export type ExportFormat = "fcpxml" | "otio" | "xml";
const WRITERS: Record<ExportFormat, (t: Timeline) => string> = { fcpxml: toFcpxml, otio: toOtio, xml: toXmeml };

/** The plan on disk is not the one the export was asked for: another program wrote it meanwhile. Nothing was written. */
export class PlanChangedError extends Error {
  constructor() {
    super("The cut changed while the export was being started. Nothing was exported.");
    this.name = "PlanChangedError";
  }
}

export interface ExportOptions {
  /** Says whether the plan just read is the one the export is meant for. False: nothing is written, PlanChangedError. */
  sameAs?: (plan: CutPlan) => boolean;
  /** Another plan for the same footage, exported to its own folder (export/<file name>/). Default: cut_plan.json. */
  planPath?: string;
  /** Timeline frame rate, e.g. "29.97". Default: the rate of most of the cut. */
  fps?: string;
  /** Default: all of them. */
  formats?: ExportFormat[];
  /** Render preview.mp4. Default true. */
  preview?: boolean;
  /** After the preview: check that it decodes and write verify-stills.jpg, a sheet of stills from its key places. */
  verifyStills?: boolean;
  /** Subtitles and titles in Traditional Chinese with Taiwan's words (converted from simplified by OpenCC). */
  taiwan?: boolean;
  /** DaVinci Resolve's folders (`resolveFolders()`): also write the clips' LUTs there, and the scripts for its menu. */
  resolve?: ResolveFolders | null;
  tools?: Partial<ToolPaths>;
  onProgress?: ProgressHandler;
}

export interface ExportWarning {
  code: PlanProblem["code"] | PreviewWarning["code"] | "vfr" | "rejects" | "cut_check" | "off_beat" | "true_peak" | "titles" | "music_repeats" | "verify" | "resolve";
  message: string;
}

export interface ExportResult {
  timeline: Timeline;
  /** The dropped material, or null when nothing was dropped. */
  rejects: Timeline | null;
  /** Everything written, in order: preflight.json, timelines, rejects timelines, decisions.md, the colour balance as CDL (when balanced), then the preview. */
  files: string[];
  /** With `resolve`: the scripts in Resolve's menu. */
  resolveScripts?: ResolveScripts;
  warnings: ExportWarning[];
  /** The check before anything was written (preflight.json): pass, or a draft with its gaps. An invalid plan throws. */
  preflight: PreflightReport;
  targetDurationSec: number | null;
  /** With `verifyStills`, and a preview. */
  verify?: VerifyResult;
}

/**
 * Compiles a cut plan (default: the cut_plan.json next to the manifest) into export/: timeline.fcpxml/.otio, the
 * dropped material as rejects.fcpxml/.otio, decisions.md, and preview.mp4.
 */
export async function exportCutPlan(manifestPath: string, o: ExportOptions = {}): Promise<ExportResult> {
  const tools = resolveToolPaths(o.tools);
  const workDir = manifestDir(manifestPath);
  const emit = o.onProgress ?? noopProgress;
  const warnings: ExportWarning[] = [];
  const fps = o.fps === undefined ? undefined : parseFps(o.fps);

  // Before anything else is written: is every piece of the plan bound? The answer goes beside the timelines.
  const outDir = exportDir(manifestPath, o.planPath);
  const { report: bound, checked, writable } = await preflightCutPlan(manifestPath, o.planPath);
  if (!writable) throw new Error(bound.invalid[0]!.message);
  // The plan is read once, here. Whoever asked for the export of a cut they were looking at says which (`sameAs`):
  // if another program has written the file since, nothing is written, rather than a cut nobody saw exported as theirs.
  if (checked && o.sameAs && !o.sameAs(checked.plan)) throw new PlanChangedError();
  await mkdir(outDir, { recursive: true });
  const preflightFile = await writePreflight(outDir, bound);
  if (!checked || bound.status === "invalid") throw new Error(checked ? invalidMessage(bound) : bound.invalid[0]!.message);
  const { plan, problems, context } = checked;
  for (const p of problems) warnings.push({ code: p.code, message: `${p.at}: ${p.message}` });

  const manifest = await readManifest(manifestPath);
  const used = new Set([...plan.segments.map((s) => s.clipId), ...(plan.cutaways ?? []).map((c) => c.clipId)]);
  const media = new Map<string, ExportMedia>();
  for (const clip of manifest.clips.filter((c) => used.has(c.id))) {
    media.set(clip.id, await exportMedia(clip, workDir, tools));
    if (clip.flags.vfr && !clip.proxy)
      warnings.push({ code: "vfr", message: `${clip.relPath} has a variable frame rate, so its cuts may be off. Back up your edits and run siftcut scan <folder> --fix-vfr. ${plan.kind === "montage" ? "Rebuild the montage" : "Rerun transcribe and plan"} before exporting again.` });
  }
  // A montage plays the song, not the clips' own sound (wind, crowd, the camera operator).
  const montage = plan.kind === "montage" && plan.music?.length ? plan.music : null;
  // Speech at one level throughout: each clip's gain from the stretch of it the cut speaks from. A clip heard without
  // speech (a boat, the wind) is only lowered: as recorded it peaked at −0.1 dBTP in a cut held under −2.
  if (!montage)
    for (const [id, m] of media) {
      const heard = plan.segments.filter((s) => s.clipId === id && !s.muted);
      const spoken = heard.filter((s) => s.sentenceIds.length);
      const from = spoken.length ? spoken : heard;
      if (!m.audioChannels || !from.length) continue;
      const gain = await speechGain(m.path, Math.min(...from.map((s) => s.start)), Math.max(...from.map((s) => s.end)), tools, SPEECH_LUFS, plan.music?.length ? PEAK_OVER_MUSIC_DBTP : PEAK_DBTP);
      const gainDb = spoken.length ? gain : Math.min(0, gain);
      if (gainDb) m.gainDb = gainDb;
    }
  for (const [id, m] of media) {
    const ambient = plan.segments.filter((s) => s.clipId === id && s.ambient);
    if (!m.audioChannels || !ambient.length) continue;
    // Only lowered: a still place raised to a level is hiss.
    m.ambientDb = Math.min(0, await speechGain(m.path, Math.min(...ambient.map((s) => s.start)), Math.max(...ambient.map((s) => s.end)), tools, AMBIENT_LUFS, AMBIENT_PEAK_DBTP));
  }
  const pictures = montage ? new Map([...media].map(([id, m]) => [id, { ...m, audioChannels: 0 }])) : media;
  const timeline = buildTimeline(plan, pictures, { name: `${basename(manifest.footageDir)} ${montage ? "montage" : "rough cut"}`, fps, moreMarkers: bothMarkers(chapterMarkers(plan), cutawayMarkers(plan, { manifest })), onTotal: !!montage, cutawayLead: (c, line) => cutawayLead(c, line, context) });
  // A montage's songs, or the song under a talking cut's teaser.
  if (plan.music?.length) timeline.music = await musicTracks(plan.music, timeline, tools, !montage);
  const repeats = musicRepeats(plan.music ?? []);
  if (repeats) warnings.push(repeats);
  // Titles: where each goes, and those already rendered (titles/ in the work folder) on a third video track.
  const convert = o.taiwan ? await taiwanese() : undefined;
  const said = { ...plan, ...captionsWithoutCut(plan, context) };
  const titles = placeTitles(said, context.transcripts, timeline, convert);
  const rendered: Parameters<typeof titlePieces>[0] = [];
  for (const title of titles.filter((x) => existsSync(join(workDir, x.file))))
    try {
      rendered.push({ title, media: { ...(await mediaOf(join(workDir, title.file), title.file, tools)), audioChannels: 0 } });
    } catch (e) {
      warnings.push({ code: "titles", message: `${title.file} is left off: ${(e as Error).message}` });
    }
  if (rendered.length) timeline.titles = titlePieces(rendered, timeline);
  const cues = montage ? [] : subtitleCues(said, context.transcripts, timeline, convert);
  const unrendered = titles.filter((x) => !rendered.some((r) => r.title === x));
  const captions = timelineCaptions(unrendered, cues, plan.captionStyle, timeline);
  if (captions.length) timeline.captions = captions;
  if (unrendered.length)
    warnings.push({ code: "titles", message: `${unrendered.length} of ${titles.length} titles are in timeline.fcpxml as text your editor draws and you can change; preview.mp4, timeline.xml and timeline.otio do not have them. To use your own rendered ones, see titles.json (into ${TITLES_DIR}/, then export again).` });
  if (plan.titleSounds) {
    const sounds = await titleSounds(plan.titleSounds, titles, timeline, tools);
    if (sounds.length) timeline.sounds = sounds;
  }
  const cuts = await checkCuts(timeline, manifest, workDir);
  softenCutsInSound(timeline, cuts);
  const flagged = cuts.filter((c) => c.problem);
  if (flagged.length)
    warnings.push({ code: "cut_check", message: `${flagged.length} of ${cuts.length} cuts may clip speech (${flagged.filter((c) => c.problem === "cuts_sound").length} in sound, ${flagged.filter((c) => c.problem === "tight").length} closer than the fade). They are listed in decisions.md under "Cut check".` });

  // Dropped material: a missing or unreadable file must not stop the export of the cut itself.
  const rejectSegs: RejectedSegment[] = [];
  for (const r of rejectedSegments(plan, context)) {
    const seg = r.segment;
    if (!media.has(seg.clipId)) {
      const clip = manifest.clips.find((c) => c.id === seg.clipId)!;
      try {
        media.set(clip.id, await exportMedia(clip, workDir, tools));
      } catch (e) {
        warnings.push({ code: "rejects", message: `${clip.relPath} is left off the rejects timeline: ${(e as Error).message}` });
        continue;
      }
    }
    rejectSegs.push(r);
  }
  const rejects = rejectSegs.length
    ? buildTimeline({ segments: rejectSegs.map((r) => r.segment), params: plan.params }, media, { name: `${basename(manifest.footageDir)} rejects`, fps: timeline.fps, markerFor: rejectMarkers(rejectSegs) })
    : null;

  const files: string[] = [preflightFile];
  const formats = o.formats ?? (Object.keys(WRITERS) as ExportFormat[]);
  const write = async (name: string, t: Timeline) => {
    for (const format of formats) {
      const file = join(outDir, `${name}.${format}`);
      await writeFile(file, WRITERS[format](t));
      files.push(file);
    }
    // Resolve reads no FCPXML markers: they go beside it as an EDL it can add onto the imported timeline.
    const markers = formats.includes("fcpxml") && toMarkersEdl(t);
    if (markers) {
      const file = join(outDir, `${name}-markers.edl`);
      await writeFile(file, markers);
      files.push(file);
    }
  };
  await write("timeline", timeline);
  for (const [file, text] of [
    ["subtitles.srt", cues.length ? toSrt(cues) : null],
    ["titles.json", titles.length ? titlesJson(titles, timeline) : null],
    ["chapters.txt", chapterLines(chapterTimes(plan, timeline).map((c) => ({ ...c, title: convert ? convert(c.title) : c.title })), /[\u4e00-\u9fff]/.test(chaptersOf(plan)[0]?.title ?? "") ? (convert?.("开场") ?? "开场") : "Intro")],
  ] as const)
    if (text) {
      await writeFile(join(outDir, file), text);
      files.push(join(outDir, file));
    }
  if (rejects) await write("rejects", rejects);
  const ledger = join(outDir, "decisions.md");
  const rejectsFiles = rejects ? formats.map((f) => `rejects.${f}`) : null;
  const shots = await clipShots(context, workDir);
  await writeFile(ledger, decisionLedger({ plan, ctx: context, timeline, planName: basename(o.planPath ?? CUT_PLAN_FILE), rejectsFiles, cuts, shots }));
  files.push(ledger);
  const balance = existsSync(join(workDir, BALANCE_FILE)) ? await readBalance(join(workDir, BALANCE_FILE)) : null;
  const cdl = balance && balanceCdl(timeline, balance);
  if (cdl)
    for (const [ext, text] of [["ccc", cdl.ccc], ["edl", cdl.edl]] as const) {
      const file = join(outDir, `color-balance.${ext}`);
      await writeFile(file, text);
      files.push(file);
    }
  let color = (o.preview ?? true) ? await colorPlanFor(manifestPath, workDir, used, o) : null;
  let resolveScripts: ResolveScripts | undefined;
  if (o.resolve)
    try {
      color ??= await colorPlanFor(manifestPath, workDir, used, o);
      const fcpxml = files.find((f) => f === join(outDir, "timeline.fcpxml"));
      resolveScripts = await writeResolveScripts(o.resolve, { manifest, workDir, color, balance, timeline, fcpxml, planPath: o.planPath });
      files.push(...resolveScripts.files);
    } catch (e) {
      // An extra, outside the work folder: a locked disk there, or a lost clip the cut does not use, must not cost the export.
      warnings.push({ code: "resolve", message: `The scripts for DaVinci Resolve's menu were not written: ${(e as Error).message}` });
    }
  if (color && (o.preview ?? true)) {
    const file = join(outDir, "preview.mp4");
    const r = await renderPreview(timeline, { out: file, tmpDir: join(outDir, ".tmp"), tools, color, workDir, balance, onProgress: emit });
    warnings.push(...r.warnings);
    files.push(file);
  }
  // Pictures of every cut, as rendered, and the cuts the plan marks: for a look before handing over (get_seams).
  const seams = await writeSeams(o.preview ?? true ? join(outDir, "preview.mp4") : null, timeline, join(outDir, SEAM_DIR), tools);
  const name = (id: string) => manifest.clips.find((c) => c.id === id)?.relPath ?? id;
  await appendFile(ledger, seamSection(seams, name, clock).join("\n"));
  // Measured, not planned: cuts against the beats, and the preview's loudness.
  const musicPath = join(workDir, MUSIC_FILE);
  const playlist = plan.music?.length && existsSync(musicPath) ? await readPlaylist(musicPath) : [];
  const beats = beatOffsets(timeline, plan, (file) => playlist.find((m) => m.file === file)?.beats.map((b) => b.time));
  const loudness = o.preview ?? true ? await measureLoudness(join(outDir, "preview.mp4"), tools) : null;
  const off = beats.filter((b) => Math.abs(b.offsetMs) > offBeatMs(timeline));
  if (off.length) warnings.push({ code: "off_beat", message: `${off.length} of ${beats.length} cuts meant for the beat are off it; see "Delivery check" in decisions.md.` });
  if (loudness && loudness.truePeak > PEAK_DBTP) warnings.push({ code: "true_peak", message: `The preview peaks at ${loudness.truePeak.toFixed(1)} dBTP, over ${PEAK_DBTP}: it may clip.` });
  await appendFile(ledger, ["", ...deliverySection(timeline, beats, loudness, clock)].join("\n"));
  // Things to look at, counted on the timeline: nothing is changed because of them.
  const content = existsSync(join(workDir, CONTENT_FILE)) ? await readContent(join(workDir, CONTENT_FILE)) : null;
  const self = selfCheck(timeline, { framingOf: framingFinder(manifest.clips, shots, content), beats, seams });
  await appendFile(ledger, ["", ...selfCheckSection(self, name, clock), ...preflightSection(bound)].join("\n"));
  let verify: VerifyResult | undefined;
  if (o.verifyStills && (o.preview ?? true)) {
    verify = await verifyPreview(join(outDir, "preview.mp4"), layoutOf(timeline), join(outDir, VERIFY_FILE), tools, loudness);
    await appendFile(ledger, verifySection(verify, clock).join("\n"));
    if (verify.file) files.push(verify.file);
    if (!verify.ok) warnings.push({ code: "verify", message: `preview.mp4 did not check out (${verify.decodeErrors.length} decoding complaints, ${verify.frames} frames for the timeline's ${verify.expectedFrames}); see "Verify stills" in decisions.md.` });
  }
  emit({ type: "stage", stage: "done", message: outDir });
  return { timeline, rejects, files, warnings, targetDurationSec: plan.targetDurationSec, preflight: bound, ...(resolveScripts && { resolveScripts }), ...(verify && { verify }) };
}

/** Where a plan's export goes: export/, or export/<its file name>/ for a plan other than cut_plan.json. */
export function exportDir(manifestPath: string, planPath?: string): string {
  const root = join(manifestDir(manifestPath), EXPORT_DIR);
  const name = planPath && basename(planPath, extname(planPath));
  if (name !== undefined && (!name || [".", "..", SEAM_DIR, ".tmp", ".verify"].includes(name.toLowerCase())))
    throw new Error("This plan name conflicts with an export folder. Rename the plan before exporting.");
  const out = name ? join(root, name) : root;
  // Export and check both overwrite generated files. Never follow links into other projects or footage.
  for (const dir of new Set([root, out])) rejectLinkedOutput(dir);
  if (existsSync(out)) {
    for (const name of readdirSync(out)) rejectLinkedOutput(join(out, name));
  }
  return out;
}

/** Chapter markers first, then the B-roll suggestions, after a segment's own marker. */
const bothMarkers =
  <S, M>(a: (s: S) => M[], b: (s: S) => M[]) =>
  (s: S) => [...a(s), ...b(s)];

/**
 * The montage's songs as the timeline plays them: each from its `start`, at its `at`, for its `length` (or to the end
 * of the cut), never past its own end or the cut's. Song positions are rounded to frames from the plan's seconds, like
 * the pieces, so a song change stays on the cut it was planned on.
 */
/** `level`: bring each stretch of song to MUSIC_LUFS first (a talking cut), then its own `gainDb` (the bed). */
async function musicTracks(songs: Song[], t: Timeline, tools: ToolPaths, level: boolean): Promise<NonNullable<Timeline["music"]>> {
  const out: NonNullable<Timeline["music"]> = [];
  const of: Song[] = [];
  for (const s of songs) {
    if (!existsSync(s.file)) throw new Error(`The song ${s.file} is missing. No new timeline written. Restore the file or update its path in the cut plan before exporting.`);
    const info = await probeMedia(s.file, tools);
    if (!info.audio) throw new Error(`${s.file} has no audio track. No new timeline written. Choose a file with audio and update the cut plan.`);
    const frames = (sec: number) => secondsToFrames(fromSecondsFloat(sec), t.fps);
    const [available, start, at] = [frames(info.durationSec), frames(s.start), frames(s.at)];
    // Round shared boundaries once. Rounding the length separately can overlap the next song by one frame.
    const wanted = s.length === undefined ? t.duration - at : frames(s.at + s.length) - at;
    const duration = [available - start, wanted, t.duration - at].reduce((a, b) => (b < a ? b : a));
    if (at >= t.duration) continue;
    if (duration <= 0n) throw new Error(`No playable frames in ${s.file} starting at ${s.start} s. No new timeline written. Check the song's start and length in the cut plan before exporting again.`);
    // Every song at MUSIC_LUFS over the stretch played (a montage's too: REPORT-RESOLVE's was −10.3 LUFS, +0.6 dBTP as mastered).
    const norm = await speechGain(s.file, s.start, s.start + toNumber(framesToSeconds(duration, t.fps)), tools, MUSIC_LUFS);
    out.push({ path: s.file, at, available, start, duration, channels: Math.min(2, info.audio.channels), sampleRate: info.audio.sampleRate, gainDb: norm + (s.gainDb ?? 0) });
    of.push(s);
    if (s.rises) riseWhereQuiet(out.at(-1)!, norm, t);
  }
  if (level) bedFades(songs, of, out, t);
  else montageFades(out, t);
  // The cut ends on a fade, picture and sound, as the preview does; the song playing at the end fades with it.
  const sec = (x: number) => secondsToFrames(fromSecondsFloat(x), t.fps);
  for (const m of out) if (t.duration - (m.at + m.duration) <= 1n) m.fadeOut ??= [sec(END_FADE_SEC), m.duration / 2n].reduce((a, b) => (b < a ? b : a));
  return out;
}

/** Where each chapter's first shot begins on the timeline, in seconds: its chapter marker. */
function chapterTimes(plan: CutPlan, t: Timeline): { at: number; title: string }[] {
  const marks = t.pieces.flatMap((p) => p.markers.flatMap((m) => (m.title.startsWith("Chapter ") ? [toNumber(framesToSeconds(p.offset + m.at, t.fps))] : [])));
  return chaptersOf(plan).map((c, i) => ({ at: marks[i] ?? 0, title: c.title }));
}

/** The plan's sound for each caption's kind, as it appears; a missing file stops the export, as a song's does. */
async function titleSounds(sounds: TitleSounds, titles: readonly PlacedTitle[], t: Timeline, tools: ToolPaths): Promise<TimelineSound[]> {
  const frames = (sec: number) => secondsToFrames(fromSecondsFloat(sec), t.fps);
  const info = new Map<string, Omit<TimelineSound, "at">>();
  for (const path of new Set([sounds.place, sounds.emphasis, sounds.reaction])) {
    if (!path) continue;
    if (!existsSync(path)) throw new Error(`The title sound ${path} is missing.`);
    const { audio, durationSec } = await probeMedia(path, tools);
    if (!audio) throw new Error(`${path} has no sound.`);
    const whole = frames(durationSec);
    info.set(path, { path, duration: whole > 0n ? whole : 1n, channels: Math.min(2, audio.channels), sampleRate: audio.sampleRate, gainDb: sounds.gainDb });
  }
  return titles.flatMap((x) => {
    const sound = info.get(sounds[x.kind] ?? "");
    const at = frames(x.start);
    return sound && at < t.duration ? [{ ...sound, at, duration: sound.duration < t.duration - at ? sound.duration : t.duration - at }] : [];
  });
}

/** A montage's songs: a moment's fade where one starts inside the song or after another, and where one ends early. */
function montageFades(out: TimelineMusic[], t: Timeline): void {
  const moment = secondsToFrames(fromSecondsFloat(0.3), t.fps);
  out.forEach((m, k) => {
    if (k > 0 || m.start > 0n) m.fadeIn = [moment, m.duration / 4n].reduce((a, b) => (b < a ? b : a));
    if (t.duration - (m.at + m.duration) > 1n) m.fadeOut = [moment, m.duration / 4n].reduce((a, b) => (b < a ? b : a));
  });
}

/**
 * A bed is as low as it is for the speech over it. Where no clip is heard for this long the picture carries the film,
 * and music 15 dB down is only thin: an underwater film with four spoken lines had it under all of its eight minutes.
 * A few muted shots between two lines of a talking vlog (15 s at most in the films so far) stay on the low bed.
 */
export const RISE_SEC = 20;
/** The bed comes up after the last sound, and goes down before the next, over this long. */
const RISE_FADE_SEC = 1.5;

function riseWhereQuiet(m: TimelineMusic, fullDb: number, t: Timeline): void {
  const frames = (sec: number) => secondsToFrames(fromSecondsFloat(sec), t.fps);
  const runs: { at: bigint; end: bigint }[] = [];
  for (const p of t.pieces) {
    const last = runs.at(-1);
    if (p.media.audioChannels && !p.ambient) continue;
    if (last?.end === p.offset) last.end += p.duration;
    else runs.push({ at: p.offset, end: p.offset + p.duration });
  }
  const ramp = frames(RISE_FADE_SEC);
  // Seen from the song: a run reaching the cut's start or end (or the teaser, which is loud) has nothing to rise from.
  const points = runs.filter((r) => r.end - r.at >= frames(RISE_SEC)).flatMap((r) => [
    ...(r.at > 0n ? [{ at: r.at, db: m.gainDb }, { at: r.at + ramp, db: fullDb }] : [{ at: 0n, db: fullDb }]),
    ...(r.end < t.duration ? [{ at: r.end - ramp, db: fullDb }, { at: r.end, db: m.gainDb }] : [{ at: r.end, db: fullDb }]),
  ]);
  if (!points.length) return;
  const curve = { ...m, levels: points };
  const inside = points.filter((p) => p.at > m.at && p.at < m.at + m.duration);
  const levels = [m.at, ...inside.map((p) => p.at), m.at + m.duration].map((at) => ({ at: at - m.at, db: levelAt(curve, at) }));
  if (levels.some((l) => l.db !== m.gainDb)) m.levels = levels;
}

/** Fades of a talking cut's bed songs, in seconds. */
export const BED_FADE_SEC = 1;

/**
 * At each change of song the bed fades in (EP2 v4: a song from its top, loud from the first beat, right after the one
 * before faded out) and out, over BED_FADE_SEC (≤ half of it); also where it starts inside a song or stops before the
 * cut ends. Not where the next piece carries on in the same file (the teaser's song going on under the talk).
 */
function bedFades(songs: readonly Song[], of: readonly Song[], out: TimelineMusic[], t: Timeline): void {
  const goesOn = (a: Song | undefined, b: Song | undefined) => !!a && !!b && a.file === b.file && Math.abs(a.start + (a.length ?? 0) - b.start) < 0.01;
  out.forEach((m, k) => {
    const s = of[k]!;
    const i = songs.indexOf(s);
    if (s.gainDb === undefined) return;
    const fade = [secondsToFrames(fromSecondsFloat(BED_FADE_SEC), t.fps), m.duration / 2n].reduce((a, b) => (b < a ? b : a));
    if ((m.start > 0n || i > 0) && !goesOn(songs[i - 1], s)) m.fadeIn = fade;
    // The last one ends with the cut (a frame either way from rounding), under the cut's own fade.
    if (t.duration - (m.at + m.duration) > 1n && !goesOn(s, songs[i + 1])) m.fadeOut = fade;
  });
}

/** The saved colour plan, or a new one when it is missing or does not know all the clips (saved rules are kept). */
export async function colorPlanFor(manifestPath: string, workDir: string, used: ReadonlySet<string>, o: ExportOptions): Promise<ColorPlan> {
  const path = join(workDir, COLOR_PLAN_FILE);
  if (existsSync(path)) {
    const saved = await readColorPlan(path);
    if ([...used].every((id) => saved.clips.some((c) => c.clipId === id)) && !isBeforeDjiMeta(saved)) return saved;
  }
  return (await detectColor(manifestPath, { tools: o.tools, onProgress: o.onProgress })).plan;
}

/** The file a clip is played from: its constant-frame-rate proxy, else the original. */
export const mediaPath = (clip: Clip, workDir: string) => (clip.proxy ? join(workDir, clip.proxy.file) : clip.file);

export async function exportMedia(clip: Clip, workDir: string, tools: ToolPaths): Promise<ExportMedia> {
  const path = mediaPath(clip, workDir);
  if (!existsSync(path)) throw new Error(`${path} is missing. If the footage moved, run \`siftcut scan\` again.`);
  return mediaOf(path, clip.id, tools);
}

export async function mediaOf(path: string, clipId: string, tools: ToolPaths): Promise<ExportMedia> {
  // Read again rather than from the manifest: a proxy has its own length, timecode and audio.
  const info = await probeMedia(path, tools);
  if (!info.video) throw new Error(`${path} has no video.`);
  const fps = parseRational(info.video.nominalFps)!;
  const turned = Math.abs(info.video.rotation) % 180 === 90;
  // Container duration may include an audio tail with no picture.
  const total = mul(fromSecondsFloat(info.video.durationSec ?? info.durationSec), fps);
  const timecode = parseTimecode(info.video.timecode, fps);
  const frames = (2n * total.num + total.den) / (2n * total.den);
  return {
    clipId,
    path,
    fps,
    frames: frames > 0n ? frames : 1n,
    startFrame: timecode.frame,
    dropFrame: timecode.dropFrame,
    width: turned ? info.video.height : info.video.width,
    height: turned ? info.video.width : info.video.height,
    audioChannels: info.audio?.channels ?? 0,
    audioRate: info.audio?.sampleRate ?? 0,
    color: info.video.colorTransfer === "arib-std-b67" ? "hlg" : info.video.colorTransfer === "smpte2084" ? "pq" : "rec709",
  };
}
