import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { analyzeMedia, type Interval } from "../media/analyze.ts";
import { analyzeLevels } from "../media/levels.ts";
import { probeMedia } from "../media/probe.ts";
import { analyzeMusic } from "../music/index.ts";
import { DEFAULT_SCAN_SETTINGS } from "../scan.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { readWavMono16 } from "../transcribe/wav.ts";
import { measureRhythm, pictureChanges, quantile } from "./rhythm.ts";
import type { FilmPacing, Pacing } from "./schema.ts";

/**
 * `brief --like <finished film>`: the pacing of a film the user already cut, measured, so the rough cut keeps their
 * rhythm instead of a preset's. Only measurement, on this computer; nothing is sent anywhere.
 *
 * Pauses: in a finished film every silence between two lines is a pause the editor chose to keep, so the longest of
 * them (90th percentile, ignoring the odd held beat) is what `maxPauseSec` should be. Silences are found as in `scan`
 * (noise floor + margin, levels.ts), but down to 0.1 s. Under music they cannot be heard; then too few are found and
 * nothing is set.
 * Shots: every change of picture (rhythm.ts). The director is told; a montage takes its shot lengths from them
 * (`beatSlots`). A jump cut within the same framing hardly changes the picture and is missed.
 */

const MIN_PAUSE_SEC = 0.1;
/** Longer silences are not pauses between lines (intros, B-roll, a held beat), so they would only skew the measure. */
const MAX_PAUSE_SEC = 2;
const MIN_PAUSES = 8;
const MIN_SHOTS = 4;

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Pauses between lines: silences after the first sound and before the last, 0.1–2 s long. */
export function measurePauses(silences: Interval[], durationSec: number): FilmPacing["pauses"] {
  const gaps = silences.filter((s) => s.start > 0 && s.end < durationSec).map((s) => s.end - s.start).filter((d) => d >= MIN_PAUSE_SEC && d <= MAX_PAUSE_SEC);
  if (gaps.length < MIN_PAUSES) return null;
  return { count: gaps.length, medianSec: round2(quantile(gaps, 0.5)), p90Sec: round2(quantile(gaps, 0.9)) };
}

export function measureShots(scenes: Interval[]): FilmPacing["shots"] {
  if (scenes.length < MIN_SHOTS) return null;
  return { count: scenes.length, medianSec: round2(quantile(scenes.map((s) => s.end - s.start), 0.5)) };
}

export async function measureFilmPacing(file: string, o: { tmpDir: string; tools?: Partial<ToolPaths>; modelsDir?: string; log?: (s: string) => void }): Promise<FilmPacing> {
  const tools = resolveToolPaths(o.tools);
  const s = DEFAULT_SCAN_SETTINGS;
  const info = await probeMedia(file, tools);
  const durationSec = Number.isFinite(info.durationSec) ? info.durationSec : 0;
  const dir = await mkdtemp(join(o.tmpDir, "like-"));
  try {
    const wavPath = join(dir, "audio.wav");
    await analyzeMedia(file, tools, {
      wavPath: info.audio ? wavPath : undefined,
      hasAudio: !!info.audio,
      hasVideo: false,
      durationSec,
      blackPixelThreshold: s.blackPixelThreshold,
      minBlackSec: 0.5,
      sampleFps: s.videoSampleFps,
      analysisSize: s.analysisSize,
      thumbSize: s.thumbSize,
    });
    const notes: string[] = [];
    let pauses: FilmPacing["pauses"] = null;
    if (info.audio) {
      const wav = await readWavMono16(wavPath);
      pauses = measurePauses(analyzeLevels(wav.samples, wav.sampleRate, durationSec, { ...s, minSilenceSec: MIN_PAUSE_SEC }).silences, durationSec);
      if (!pauses) notes.push("Too few pauses to measure (music under the voice, or little talking): pacing comes from the preset.");
    } else notes.push("No audio: pacing comes from the preset.");
    const changes = info.video ? await pictureChanges(file, dir, tools) : { cuts: [], dissolves: [] };
    const bounds = [0, ...[...changes.cuts, ...changes.dissolves].sort((a, b) => a - b), durationSec];
    const shots = measureShots(bounds.slice(1).map((end, i) => ({ start: bounds[i]!, end })));
    if (!shots) notes.push("Too few picture changes to measure shot length.");
    let rhythm = measureRhythm(changes, durationSec, null);
    if (rhythm && info.audio) {
      // Only told, never needed: without the beat model (offline) the shot lengths still count.
      try {
        rhythm = measureRhythm(changes, durationSec, await analyzeMusic(file, { tmpDir: dir, tools: o.tools, modelsDir: o.modelsDir, log: o.log }));
      } catch (e) {
        notes.push(`The film's beats were not measured (${(e as Error).message.split("\n")[0]}); its shot lengths were.`);
      }
    }
    return { file, durationSec: round2(durationSec), pauses, shots, rhythm, notes };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The pause limit taken from the film, and the preset pacing closest to it (for the handles and the label). */
export function pacingFromFilm(film: FilmPacing, table: Record<Pacing, { maxPauseSec: number }>): { pacing: Pacing; maxPauseSec: number } | null {
  if (!film.pauses) return null;
  const maxPauseSec = Math.min(1.5, Math.max(0.15, Math.round(film.pauses.p90Sec * 20) / 20));
  const pacing = (Object.keys(table) as Pacing[]).reduce((a, b) => (Math.abs(Math.log(table[b].maxPauseSec / maxPauseSec)) < Math.abs(Math.log(table[a].maxPauseSec / maxPauseSec)) ? b : a));
  return { pacing, maxPauseSec };
}
