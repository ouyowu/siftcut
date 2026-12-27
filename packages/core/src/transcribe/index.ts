import { rejectLinkedOutput } from "../paths.ts";
import type { DownloadEvent } from "../util/model.ts";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { basename, join, relative } from "node:path";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { ManifestSchema, type Clip, type Manifest } from "../manifest/schema.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { findFillers } from "../takes/score.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { alignSpans, assignPauses, energyEnvelope, findPauses, speechBounds, type Pause } from "./align.ts";
import { ensureModel } from "./models.ts";
import { findRepetitionLoop } from "./hallucination.ts";
import { restoreRepeats } from "./repeats.ts";
import { isRestartCue } from "./restarts.ts";
import { detectRetakes, normalizeText } from "./retakes.ts";
import { TranscriptSchema, type Transcript } from "./schema.ts";
import { loadVoice, MIN_VOICE_SEC, voiceSec, wordsAtVoice, type Voice } from "./voice.ts";
import { readWavMono16 } from "./wav.ts";
import { dropKnownHallucinations, groupSentences, hearParts, joinWords, runWhisper, UNSPACED_LANGUAGES, type Word } from "./whisper.ts";

/** Raise it when the steps after whisper change, so cached transcripts are made again. */
const TRANSCRIPT_REVISION = 12;
/** Transcripts made since this revision hold the words as whisper's part still gives them: only the rest is made again. */
const WORDS_REVISION = 12;

/** Whisper's times for an invented or a short line are off by this much and more, so the voice is looked for around it too. */
const VOICE_REACH_SEC = 0.5;

/** A repeat inside a sentence starts with this many words of it, after a pause at least this long. */
const REPEAT_WORDS = 3;
const REPEAT_PAUSE_SEC = 0.25;
const REPEAT_REACH_SEC = 0.5;

type Fragment = ReturnType<typeof groupSentences>[number];

/**
 * Whisper can write several attempts at a line as one sentence ("mount the camera, mount the camera on the
 * tripod"). Adds the pause before each new attempt to `pauseAt`, so the sentence is split there.
 */
function splitRepeats(words: Word[], groups: Fragment[], pauseAt: Map<number, Pause>, pauses: Pause[]) {
  const free = pauses.filter((p) => ![...pauseAt.values()].some((x) => x.start < p.end && p.start < x.end));
  let first = 0;
  for (const g of groups) {
    const text = g.words.map((w) => normalizeText(w.text).join(" "));
    for (let k = REPEAT_WORDS; k + REPEAT_WORDS <= text.length; k++) {
      if (!text.slice(0, REPEAT_WORDS).every((t, n) => t && t === text[k + n])) continue;
      const boundary = (g.words[k - 1]!.end + g.words[k]!.start) / 2;
      const distance = (p: Pause) => Math.max(0, p.start - boundary, boundary - p.end);
      const nearest = free.filter((p) => distance(p) <= REPEAT_REACH_SEC).sort((a, b) => distance(a) - distance(b))[0];
      if (!nearest) continue;
      free.splice(free.indexOf(nearest), 1);
      pauseAt.set(first + k - 1, nearest);
    }
    first += g.words.length;
  }
}

/**
 * True when a pause only interrupts a sentence: `a` just stops, without any punctuation, and `b` goes on without a
 * capital letter and without going back to words of `a`. Anything less clear stays split.
 */
function continues(a: Fragment, b: Fragment): boolean {
  if (!/[\p{L}\p{N}]$/u.test(a.text) || !/^(?:\p{Ll}|\p{N}|I\b)/u.test(b.text) || b.words[0]!.restart) return false;
  if (isRestartCue(a.text) || isRestartCue(b.text)) return false;
  const [said, next] = [normalizeText(a.text), normalizeText(b.text)];
  if ([said, next].some((t) => findFillers(t).length === t.length)) return false;
  const start = next.slice(0, 2);
  return !said.some((_, i) => start.every((t, n) => t === said[i + n]));
}

export interface BuildTranscriptOptions {
  clipId: string;
  model: string;
  language: string;
  vocabulary?: string | null;
  sourceMtimeMs: number;
  padSec?: number;
  maxGapSec?: number;
  /** Shortest audio pause between words that ends a sentence (default 0.45s). */
  minPauseSec?: number;
}

/** Pure post-processing: words + audio -> sentences with snapped cut points and NG verdicts. */
export function buildTranscript(heard: Word[], audio: { samples: Float32Array; sampleRate: number; voice?: Voice }, o: BuildTranscriptOptions): Transcript {
  const durationSec = audio.samples.length / audio.sampleRate;
  const words = audio.voice && UNSPACED_LANGUAGES.has(o.language) ? wordsAtVoice(heard, audio.voice) : heard;
  const env = energyEnvelope(audio.samples, audio.sampleRate);
  // Abandoned takes rarely end with punctuation, so also split where the audio shows a real pause.
  const pauseAt = assignPauses(words, findPauses(env, o.minPauseSec));
  const split = () => groupSentences(words, { maxGapSec: o.maxGapSec, splitAfter: (i) => pauseAt.has(i) });
  splitRepeats(words, split(), pauseAt, findPauses(env, REPEAT_PAUSE_SEC));
  const groups: Fragment[] = [];
  for (const g of split()) {
    const prev = groups.at(-1);
    if (prev && continues(prev, g)) groups[groups.length - 1] = { text: joinWords([...prev.words, ...g.words]), start: prev.start, end: g.end, words: [...prev.words, ...g.words] };
    else groups.push(g);
  }
  // Whisper timings drift across pauses; where a split has a measured pause (or the clip has
  // leading/trailing silence) use the audio edge as the snapping hint instead of the word time.
  const bounds = speechBounds(env);
  let lastWord = -1;
  const hints = groups.map((g, k) => {
    const before = pauseAt.get(lastWord);
    lastWord += g.words.length;
    const after = pauseAt.get(lastWord);
    let start = before ? before.end : g.start;
    let end = after ? after.start : g.end;
    // whisper may put whole words into that silence, so compare with the sentence, not with its first or last word.
    if (k === 0 && bounds && start < bounds.start && bounds.start < end) start = bounds.start;
    if (k === groups.length - 1 && bounds && end > bounds.end && bounds.end > start) end = bounds.end;
    return { start, end };
  });
  // A repetition loop means whisper derailed: none of its sentences in this clip can be trusted.
  const loop = findRepetitionLoop(groups.map((g) => g.text));
  const discarded = loop
    ? { reason: `whisper wrote "${loop.text}" ${loop.repeats} times in a row, which it does on music or speech in another language`, sentences: groups.map((g) => g.text) }
    : null;
  if (loop) groups.length = 0;
  const spans = alignSpans(env, hints, { durationSec, padSec: o.padSec });
  // Lines with nobody's voice under them (voice.ts).
  const said = groups.map((g, i) => {
    const { speechStart, speechEnd } = spans[i]!;
    return !audio.voice || voiceSec(audio.voice, Math.min(g.start, speechStart) - VOICE_REACH_SEC, Math.max(g.end, speechEnd) + VOICE_REACH_SEC) >= MIN_VOICE_SEC;
  });
  const unheard = groups.filter((_, i) => !said[i]).map((g) => g.text);
  const aligned = spans.filter((_, i) => said[i]);
  groups.splice(0, groups.length, ...groups.filter((_, i) => said[i]));
  const ids = groups.map((_, i) => `s${i + 1}`);
  const verdicts = detectRetakes(groups.map((g, i) => ({ id: ids[i]!, text: g.text })));
  return TranscriptSchema.parse({
    schema: "siftcut.transcript",
    version: 1,
    revision: TRANSCRIPT_REVISION,
    clipId: o.clipId,
    model: o.model,
    language: o.language,
    vocabulary: o.vocabulary?.trim() || null,
    sourceMtimeMs: o.sourceMtimeMs,
    durationSec: Math.round(durationSec * 1000) / 1000,
    words,
    sentences: groups.map((g, i) => ({
      id: ids[i]!,
      text: g.text,
      start: g.start,
      end: g.end,
      ...aligned[i]!,
      pauses: findPauses(env, o.minPauseSec).filter((p) => p.start > aligned[i]!.speechStart && p.end < aligned[i]!.speechEnd),
      ng: verdicts[i]!.ng,
      ngReason: verdicts[i]!.reason as "false_start" | "repeated_line" | null,
      retakeOf: verdicts[i]!.retakeOf,
      similarity: verdicts[i]!.similarity,
    })),
    discarded,
    unheard,
  });
}

export interface TranscribeOptions {
  /** Name or path; default "base.en" for English, else "large-v3-turbo-q5_0" (small models get much Chinese wrong). */
  model?: string;
  language?: string; // default "en"
  threads?: number;
  modelsDir?: string;
  force?: boolean;
  padSec?: number;
  /**
   * Names, brands and jargon in the footage (e.g. "DaVinci Resolve, Osmo Pocket 3, Mia"); improves their spelling.
   * It is whisper's prompt, which also steers its style: it can make whisper leave out "sorry", "um" and restarts.
   */
  vocabulary?: string;
  tools?: Partial<ToolPaths>;
  onProgress?: ProgressHandler;
}

/**
 * English: base.en, as before. Any other language: large-v3-turbo (q5_0, 574 MB). On 34 s of spontaneous Mandarin
 * (MInDS-14 zh-CN) "small" heard 账户余额 as 账户娱乐 every time; turbo got every line right, fillers included.
 */
export const defaultModel = (language: string) => (language === "en" ? "base.en" : "large-v3-turbo-q5_0");

export interface TranscribeResult {
  manifest: Manifest;
  transcripts: Map<string, Transcript>;
  transcribed: number;
  reused: number;
  skipped: Array<{ clip: string; reason: string }>;
  /** What was given to whisper; null for nothing. */
  vocabulary: string | null;
}

const shouldTranscribe = (c: Clip): string | null =>
  c.status === "rejected" ? "rejected" : !c.audioWav ? "no audio" : c.flags.mostlySilent ? "mostly silent (B-roll)" : null;

/** Transcribe every candidate clip in a manifest; writes transcripts/<id>.json and updates the manifest. */
export async function transcribeManifest(manifestPath: string, o: TranscribeOptions = {}): Promise<TranscribeResult> {
  const emit = o.onProgress ?? noopProgress;
  const tools = resolveToolPaths(o.tools);
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);
  const language = o.language ?? "en";
  const model = o.model ?? defaultModel(language);
  if (language !== "en" && /\.en(?:[-_.]|$)/.test(model)) throw new Error(`The model ${model} only knows English; for ${language}, leave out --model (${defaultModel(language)}) or use a multilingual one.`);
  const modelLabel = model.endsWith(".bin") ? basename(model) : model;
  const vocabulary = o.vocabulary?.trim() || null;
  rejectLinkedOutput(manifestPath);
  rejectLinkedOutput(join(workDir, "transcripts"));
  await mkdir(join(workDir, "transcripts"), { recursive: true });

  const todo = manifest.clips.filter((c) => !shouldTranscribe(c));
  const skipped = manifest.clips.filter((c) => shouldTranscribe(c)).map((c) => ({ clip: c.relPath, reason: shouldTranscribe(c)! }));
  const log = (message: string) => emit({ type: "log", level: "info", message });
  const onDownload = (e: DownloadEvent) => emit({ type: "download", ...e });
  let modelPath: string | null = null;
  let voice: ReturnType<typeof loadVoice> | null = null;
  const transcripts = new Map<string, Transcript>();
  let transcribed = 0;
  let reused = 0;

  emit({ type: "stage", stage: "transcribe", message: `${todo.length} clips` });
  for (const [i, clip] of todo.entries()) {
    const outAbs = join(workDir, "transcripts", `${clip.id}.json`);
    rejectLinkedOutput(outAbs);
    const old = !o.force && existsSync(outAbs) ? await loadIfSame(outAbs, clip, modelLabel, language, vocabulary) : null;
    let t: Transcript;
    if (old?.revision === TRANSCRIPT_REVISION) {
      t = old;
      reused++;
    } else {
      const wavAbs = join(workDir, clip.audioWav!);
      const wav = await readWavMono16(wavAbs);
      const audio = { ...wav, voice: await (await (voice ??= loadVoice({ modelsDir: o.modelsDir, onDownload })))(wav.samples) };
      const hear = async () => {
        modelPath ??= await ensureModel(model, { modelsDir: o.modelsDir, onDownload });
        const options = { modelPath, language, vocabulary: vocabulary ?? undefined, threads: o.threads, defaultThreads: Math.max(1, cpus().length) };
        return restoreRepeats(await runWhisper(wavAbs, tools, options), energyEnvelope(audio.samples, audio.sampleRate), (parts) => hearParts(audio, parts, tools, options));
      };
      // Without a voice in the whole clip there is nothing to listen to, only lines for whisper to invent.
      const words = old && old.revision >= WORDS_REVISION ? dropKnownHallucinations(old.words) : voiceSec(audio.voice) < MIN_VOICE_SEC ? [] : await hear();
      t = buildTranscript(words, audio, { clipId: clip.id, model: modelLabel, language, vocabulary, sourceMtimeMs: clip.mtimeMs, padSec: o.padSec });
      await writeFile(outAbs, `${JSON.stringify(t, null, 2)}\n`);
      transcribed++;
    }
    transcripts.set(clip.id, t);
    clip.transcript = relative(workDir, outAbs);
    emit({ type: "progress", stage: "transcribe", done: i + 1, total: todo.length, item: clip.relPath });
  }

  const updated = ManifestSchema.parse(manifest);
  await writeFile(manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
  emit({ type: "stage", stage: "done", message: manifestPath });
  return { manifest: updated, transcripts, transcribed, reused, skipped, vocabulary };
}

/** The transcript on disk, when it was made from the same file with the same settings (perhaps by an older SiftCut). */
async function loadIfSame(path: string, clip: Clip, model: string, language: string, vocabulary: string | null): Promise<Transcript | null> {
  try {
    const t = TranscriptSchema.parse(JSON.parse(await readFile(path, "utf8")));
    return t.model === model && t.language === language && t.vocabulary === vocabulary && t.sourceMtimeMs === clip.mtimeMs ? t : null;
  } catch {
    return null;
  }
}

export async function readTranscript(path: string): Promise<Transcript> {
  return TranscriptSchema.parse(JSON.parse(await readFile(path, "utf8")));
}
