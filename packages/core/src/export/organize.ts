import { rejectLinkedOutput } from "../paths.ts";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { ALL_LABELS, CONTENT_FILE, FRAMING_LABELS, UNUSABLE_AT, readContent, type ClipContent } from "../content/index.ts";
import type { Clip } from "../manifest/schema.ts";
import { localRecordingTime } from "../media/creation-time.ts";
import { CUT_PLAN_FILE, readCutPlan } from "../plan/index.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { fromSecondsFloat, secondsToFrames } from "../time/rational.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { readTranscript } from "../transcribe/index.ts";
import { toEventFcpxml, type EventClip, type Mark } from "./fcpxml.ts";
import { mediaOf } from "./index.ts";

/**
 * `siftcut organize`: every clip of the footage folder in one Final Cut Pro event, as the analysis sees it, for someone
 * to find their way around the footage: keywords (what a scene shows, its shot size, where someone speaks, the day it
 * was shot) and ratings (rejected: unusable or nearly black stretches, clips scan rejected; favourite: what
 * the cut uses). Nothing is left out or changed; the clips point at the original files. FCPXML keyword and rating
 * ranges as Apple's FCPXML 1.10 DTD defines them.
 */
export const ORGANIZE_FILE = "organize.fcpxml";
/** Above this scene shake (% of the frame per 1/30 s, media/shake.ts) a scene gets the "very shaky" keyword. */
const VERY_SHAKY = 0.35;
/** Sentences closer than this become one "speech" keyword range. */
const SPEECH_GAP_SEC = 2;

export interface OrganizeOptions {
  lang?: "en" | "zh";
  tools?: Partial<ToolPaths>;
}

export interface OrganizeResult {
  file: string;
  clips: number;
  /** Seconds of footage under each keyword. */
  keywords: Record<string, number>;
  rejectedSec: number;
  favoriteSec: number;
  hasPlan: boolean;
  /** Clips left out because they have no picture. */
  skipped: string[];
}

interface Span {
  value: string;
  start: number;
  end: number;
  note?: string;
}

const WORDS = {
  en: { speech: "speech", rejected: "rejected by scan", dark: "nearly black", shaky: "very shaky", cut: "in the cut", misfire: "too short (misfire)", black: "black", no_video: "no picture" },
  zh: { speech: "对白", rejected: "扫描判为废片", dark: "几乎全黑", shaky: "晃动很大", cut: "成片用到", misfire: "太短（误触）", black: "全黑", no_video: "没有画面" },
} as const;

export async function organizeFootage(manifestPath: string, o: OrganizeOptions = {}): Promise<OrganizeResult> {
  const lang = o.lang ?? "en";
  const words = WORDS[lang];
  const name = (id: string) => [...ALL_LABELS, ...FRAMING_LABELS].find((l) => l.id === id)?.name[lang] ?? id;
  const tools = resolveToolPaths(o.tools);
  const manifest = await readManifest(manifestPath);
  const workDir = manifestDir(manifestPath);
  const content = existsSync(join(workDir, CONTENT_FILE)) ? await readContent(join(workDir, CONTENT_FILE)) : null;
  const plan = existsSync(join(workDir, CUT_PLAN_FILE)) ? await readCutPlan(join(workDir, CUT_PLAN_FILE)) : null;

  const clips: EventClip[] = [];
  const skipped: string[] = [];
  const keywords: Record<string, number> = {};
  let rejectedSec = 0;
  let favoriteSec = 0;
  for (const clip of manifest.clips) {
    if (!clip.video || !existsSync(clip.file)) {
      skipped.push(clip.relPath);
      continue;
    }
    const media = await mediaOf(clip.file, clip.id, tools);
    const tags = content?.clips.find((c) => c.clipId === clip.id);
    const kw = [...sceneKeywords(clip, tags, name), ...(await speechKeywords(clip, workDir, words.speech))];
    const day = recordingDay(clip);
    if (day) kw.push({ value: day, start: 0, end: clip.durationSec });
    // A keyword, not a rejection: shake is not checked against people's judgement yet, and Final Cut hides rejected clips.
    kw.push(...clip.scenes.filter((s) => (s.shake ?? 0) > VERY_SHAKY).map((s) => ({ value: words.shaky, start: s.start, end: s.end })));
    const rejects = merge(rejectSpans(clip, tags, words, name));
    const used = (plan?.segments ?? []).filter((s) => s.clipId === clip.id).map((s) => ({ value: "favorite", start: s.start, end: s.end, note: words.cut }));
    const favorites = merge(used.flatMap((f) => subtract(f, rejects)));
    for (const k of kw) keywords[k.value] = (keywords[k.value] ?? 0) + k.end - k.start;
    rejectedSec += rejects.reduce((a, r) => a + r.end - r.start, 0);
    favoriteSec += favorites.reduce((a, r) => a + r.end - r.start, 0);
    const frames = (sec: number) => {
      const f = secondsToFrames(fromSecondsFloat(Math.max(0, Math.min(sec, clip.durationSec))), media.fps);
      return f > media.frames ? media.frames : f;
    };
    const mark = (s: Span): Mark | null => {
      const [start, end] = [frames(s.start), frames(s.end)];
      return end > start ? { value: s.value, start, duration: end - start, note: s.note } : null;
    };
    clips.push({
      media,
      keywords: merge(kw).map(mark).filter((m): m is Mark => !!m),
      ratings: [...rejects, ...favorites].map(mark).filter((m): m is Mark => !!m),
    });
  }
  const file = join(workDir, ORGANIZE_FILE);
  rejectLinkedOutput(file);
  await writeFile(file, toEventFcpxml(basename(manifest.footageDir), clips));
  return { file, clips: clips.length, keywords, rejectedSec, favoriteSec, hasPlan: !!plan, skipped };
}

/** The day a clip was shot, where it was shot (`localRecordingTime`). */
export function recordingDay(clip: Pick<Clip, "file" | "creationTime">): string | null {
  return localRecordingTime(clip.file, clip.creationTime)?.slice(0, 10) ?? null;
}

/** Per scene, the content tag and the shot size most of its usable frames show (more than half of them, else none). */
function sceneKeywords(clip: Clip, tags: ClipContent | undefined, name: (id: string) => string): Span[] {
  if (!tags) return [];
  const out: Span[] = [];
  for (const scene of clip.scenes) {
    const frames = tags.frames.filter((f) => f.time >= scene.start && f.time < scene.end && f.unusable < UNUSABLE_AT);
    for (const pick of [(f: (typeof frames)[number]) => f.tags[0], (f: (typeof frames)[number]) => f.framing]) {
      const votes = new Map<string, number>();
      for (const f of frames) {
        const t = pick(f);
        if (t) votes.set(t.id, (votes.get(t.id) ?? 0) + 1);
      }
      // A majority, not the most votes: CLIP's top tag on one frame of two was "dancing" for people walking in a hall.
      const best = [...votes].find(([, n]) => n * 2 > frames.length);
      if (best) out.push({ value: name(best[0]), start: scene.start, end: scene.end });
    }
  }
  return out;
}

/** Where someone speaks, from the transcript's sentences (none when whisper's output was discarded). */
async function speechKeywords(clip: Clip, workDir: string, value: string): Promise<Span[]> {
  if (!clip.transcript || !existsSync(join(workDir, clip.transcript))) return [];
  const { sentences } = await readTranscript(join(workDir, clip.transcript));
  const out: Span[] = [];
  for (const s of sentences) {
    const last = out.at(-1);
    if (last && s.start - last.end < SPEECH_GAP_SEC) last.end = Math.max(last.end, s.end);
    else out.push({ value, start: s.start, end: s.end });
  }
  return out;
}

function rejectSpans(clip: Clip, tags: ClipContent | undefined, words: (typeof WORDS)[keyof typeof WORDS], name: (id: string) => string): Span[] {
  if (clip.status === "rejected") return [{ value: "reject", start: 0, end: clip.durationSec, note: `${words.rejected}: ${clip.rejectReasons.map((r) => words[r]).join(", ")}` }];
  return [
    ...(tags?.unusable ?? []).map((u) => ({ value: "reject", start: u.start, end: u.end, note: name(u.why) })),
    ...(clip.measures.video?.dark ?? []).map((d) => ({ value: "reject", start: d.start, end: d.end, note: words.dark })),
  ].sort((a, b) => a.start - b.start);
}

/** Overlapping or touching spans of the same value as one, with all their notes. */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.value.localeCompare(b.value) || a.start - b.start)) {
    const last = out.at(-1);
    if (last && last.value === s.value && s.start <= last.end + 0.001) {
      last.end = Math.max(last.end, s.end);
      if (s.note && !last.note?.split("; ").includes(s.note)) last.note = last.note ? `${last.note}; ${s.note}` : s.note;
    } else out.push({ ...s });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** `s` without the parts any of `cuts` covers. */
function subtract(s: Span, cuts: Span[]): Span[] {
  let parts = [s];
  for (const c of cuts) parts = parts.flatMap((p) => (c.end <= p.start || c.start >= p.end ? [p] : [{ ...p, end: c.start }, { ...p, start: c.end }].filter((q) => q.end - q.start > 0.04)));
  return parts;
}
