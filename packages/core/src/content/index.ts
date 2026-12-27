import { rejectLinkedOutput } from "../paths.ts";
import type { DownloadEvent } from "../util/model.ts";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { CLIP_MODEL, loadClip, type ClipModel } from "./clip.ts";
import { loadUpright, type UprightModel } from "./upright.ts";
import { ALL_LABELS, CONTENT_LABELS, FRAMING_LABELS, UNUSABLE_LABELS } from "./labels.ts";

export { CLIP_MODEL, loadClip } from "./clip.ts";
export type { ClipModel, ClipResult } from "./clip.ts";
export { ALL_LABELS, CONTENT_LABELS, FRAMING_LABELS, UNUSABLE_LABELS } from "./labels.ts";
export type { ContentLabel } from "./labels.ts";
export { UPRIGHT_MODEL, loadUpright } from "./upright.ts";
export type { Turned, UprightModel } from "./upright.ts";

/**
 * `siftcut tag`: what each scene frame shows (local CLIP, no upload), and stretches nobody meant to shoot or that cannot
 * be used. A frame is unusable when the unusable labels together take this much of its probability. In the
 * real-footage test every frame of the two misfires scored 0.53–0.89 and the normal clips at
 * most 0.37, on labels written for any footage.
 */
export const UNUSABLE_AT = 0.5;
/** A frame counts as turned (on its side, upside down) when the model is at least this sure. */
export const TURNED_AT = 0.5;
/**
 * Turned frames in a row before a stretch is believed. On 2,219 frames of two shoots, stretches of two were mostly
 * wrong (under water, a beach from above); four clips really turned had stretches of 5, 12, 13 and 44.
 */
export const TURNED_RUN = 3;
/**
 * A frame CLIP is at least this sure is under water never counts as turned: there is no horizon down there, and the
 * orientation model is as sure of a turtle from above or a diver's selfie as of a camera lying on its side. In 63 clips
 * of a snorkelling trip it reported 41 stretches; the five really turned ones keep a run below this, 25 others go.
 */
export const UNDER_WATER_AT = 0.7;
export const CONTENT_FILE = "content.json";
const TOP_TAGS = 3;

const Score = z.number().min(0).max(1);
export const ContentFrameSchema = z.object({
  time: z.number(),
  /** The scan thumbnail it was measured on, relative to the work folder. */
  file: z.string(),
  /** Best content labels, best first. */
  tags: z.array(z.object({ id: z.string(), score: Score })),
  /** Sum of the unusable labels; `why` is the strongest of them. */
  unusable: Score,
  why: z.string(),
  /** Shot size: wide, medium or close (FRAMING_LABELS), with its probability. */
  framing: z.object({ id: z.string(), score: Score }),
  /** CLIP image vector, base64 Float32, unit length: for finding look-alike shots and searching by text. */
  embedding: z.string(),
  /** How sure the model is that the picture is not upright, and the degrees clockwise that would put it right. */
  turned: z.object({ score: Score, turn: z.union([z.literal(90), z.literal(180), z.literal(270)]) }).optional(),
});
export type ContentFrame = z.infer<typeof ContentFrameSchema>;

export const ContentSchema = z.object({
  schema: z.literal("siftcut.content"),
  version: z.literal(1),
  model: z.string(),
  /** Label ids in the order they were asked: a different list means the tags are out of date. */
  labels: z.array(z.string()),
  clips: z.array(
    z.object({
      clipId: z.string(),
      sourceMtimeMs: z.number().optional(),
      sourceSizeBytes: z.number().optional(),
      frames: z.array(ContentFrameSchema),
      /** Runs of unusable frames: from the first one to the next usable frame (or the clip's end). */
      unusable: z.array(z.object({ start: z.number(), end: z.number(), why: z.string() })),
      /** Stretches that lie on their side or upside down (`turnedStretches`). */
      turned: z.array(z.object({ start: z.number(), end: z.number(), turn: z.number() })).optional(),
    }),
  ),
});
export type Content = z.infer<typeof ContentSchema>;
export type ClipContent = Content["clips"][number];

const encode = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
export const decodeEmbedding = (s: string) => {
  const b = Buffer.from(s, "base64");
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};

/** Unusable stretches from frames in time order. A stretch ends where the next usable frame was taken. */
export function unusableStretches(frames: Pick<ContentFrame, "time" | "unusable" | "why">[], durationSec: number): ClipContent["unusable"] {
  const out: ClipContent["unusable"] = [];
  for (let i = 0; i < frames.length; i++) {
    if (frames[i]!.unusable < UNUSABLE_AT) continue;
    const first = i;
    while (i + 1 < frames.length && frames[i + 1]!.unusable >= UNUSABLE_AT) i++;
    const run = frames.slice(first, i + 1);
    const why = run.reduce((a, b) => (b.unusable > a.unusable ? b : a)).why;
    out.push({ start: first === 0 ? 0 : frames[first]!.time, end: frames[i + 1]?.time ?? durationSec, why });
  }
  return out;
}

/**
 * Stretches whose picture lies on its side or upside down, from frames in time order: at least TURNED_RUN in a row. They
 * reach to the upright frames around them, as nobody knows when in between the camera turned.
 */
export function turnedStretches(frames: Pick<ContentFrame, "time" | "turned" | "tags">[], durationSec: number): NonNullable<ClipContent["turned"]> {
  const out: NonNullable<ClipContent["turned"]> = [];
  const is = (i: number) => (frames[i]?.turned?.score ?? 0) >= TURNED_AT && (frames[i]!.tags.find((t) => t.id === "underwater")?.score ?? 0) < UNDER_WATER_AT;
  for (let i = 0; i < frames.length; i++) {
    if (!is(i)) continue;
    const first = i;
    while (is(i + 1)) i++;
    const run = frames.slice(first, i + 1);
    if (run.length < TURNED_RUN) continue;
    const count = (t: number) => run.filter((f) => f.turned!.turn === t).length;
    out.push({ start: frames[first - 1]?.time ?? 0, end: frames[i + 1]?.time ?? durationSec, turn: [90, 180, 270].reduce((a, b) => (count(b) > count(a) ? b : a)) });
  }
  return out;
}

export async function readContent(path: string): Promise<Content> {
  return ContentSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

export interface TagOptions {
  modelsDir?: string;
  onProgress?: ProgressHandler;
  /** For tests: a stand-in for CLIP. */
  model?: ClipModel;
  /** For tests: a stand-in for the orientation model. With a stand-in for CLIP and none here, every frame is upright. */
  upright?: UprightModel;
}

/** Tags every scene frame of every clip; clips whose frames are unchanged are reused from the last run. */
export async function tagContent(manifestPath: string, o: TagOptions = {}): Promise<{ content: Content; path: string }> {
  const emit = o.onProgress ?? noopProgress;
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);
  const path = join(workDir, CONTENT_FILE);
  rejectLinkedOutput(path);
  const labels = [...ALL_LABELS, ...FRAMING_LABELS].map((l) => l.id);
  const previous = existsSync(path) ? await readContent(path).catch(() => null) : null;
  const usable = previous?.model === CLIP_MODEL ? previous : null;
  const sameLabels = usable?.labels.join() === labels.join();
  const content: Content = { schema: "siftcut.content", version: 1, model: CLIP_MODEL, labels, clips: [] };
  const bad = new Set(UNUSABLE_LABELS.map((l) => l.id));
  const clips = manifest.clips.filter((c) => c.scenes.some((s) => s.frames.length));
  let model = o.model;
  let upright = o.upright ?? (o.model && { look: async (paths: string[]) => paths.map(() => ({ score: 0, turn: 90 as const })) });
  const onDownload = (e: DownloadEvent) => emit({ type: "download", ...e });
  emit({ type: "stage", stage: "tag", message: `${clips.length} clips` });
  for (const [n, clip] of clips.entries()) {
    const frames = clip.scenes.flatMap((s) => s.frames).sort((a, b) => a.time - b.time);
    const old = usable?.clips.find((c) => c.clipId === clip.id);
    const round = (x: number) => Math.round(x * 1000) / 1000;
    const paths = frames.map((f) => join(workDir, f.file));
    const withTurns = async (c: ClipContent): Promise<ClipContent> => {
      const turns = await (upright ??= await loadUpright({ modelsDir: o.modelsDir, onDownload })).look(paths);
      const seen = c.frames.map((f, i) => ({ ...f, turned: { score: round(turns[i]!.score), turn: turns[i]!.turn } }));
      return { ...c, frames: seen, turned: turnedStretches(seen, clip.durationSec) };
    };
    const same = old && old.sourceMtimeMs === clip.mtimeMs && old.sourceSizeBytes === clip.sizeBytes && old.frames.map((f) => `${f.time} ${f.file}`).join() === frames.map((f) => `${f.time} ${f.file}`).join() ? old : null;
    if (same && sameLabels) {
      // Tagged before the orientation check: only that is added. Else its stretches follow from the frames, by today's rule.
      content.clips.push(same.turned ? { ...same, turned: turnedStretches(same.frames, clip.durationSec) } : await withTurns(same));
    } else {
      model ??= await loadClip([ALL_LABELS.map((l) => l.prompt), FRAMING_LABELS.map((l) => l.prompt)], { modelsDir: o.modelsDir, onDownload });
      const { probs } = model;
      const results = same ? same.frames.map((f) => decodeEmbedding(f.embedding)).map((embedding) => ({ embedding, probs: probs(embedding) })) : await model.classify(paths);
      const tagged = frames.map((f, i): ContentFrame => {
        const [p, size] = results[i]!.probs as [Float32Array, Float32Array];
        const framing = FRAMING_LABELS.map((l, k) => ({ id: l.id, score: size[k]! })).reduce((a, b) => (b.score > a.score ? b : a));
        const scored = ALL_LABELS.map((l, k) => ({ id: l.id, score: p[k]! }));
        const unusable = scored.filter((s) => bad.has(s.id));
        return {
          time: f.time,
          file: f.file,
          tags: scored.filter((s) => !bad.has(s.id)).sort((a, b) => b.score - a.score).slice(0, TOP_TAGS).map((s) => ({ id: s.id, score: round(s.score) })),
          unusable: round(Math.min(1, unusable.reduce((s, x) => s + x.score, 0))),
          why: unusable.reduce((a, b) => (b.score > a.score ? b : a)).id,
          framing: { id: framing.id, score: round(framing.score) },
          embedding: encode(results[i]!.embedding),
          ...(same?.turned && { turned: same.frames[i]!.turned }),
        };
      });
      const now = { clipId: clip.id, sourceMtimeMs: clip.mtimeMs, sourceSizeBytes: clip.sizeBytes, frames: tagged, unusable: unusableStretches(tagged, clip.durationSec), ...(same?.turned && { turned: turnedStretches(tagged, clip.durationSec) }) };
      content.clips.push(now.turned ? now : await withTurns(now));
    }
    emit({ type: "progress", stage: "tag", done: n + 1, total: clips.length, item: clip.relPath });
  }
  await writeFile(path, `${JSON.stringify(ContentSchema.parse(content))}\n`);
  return { content, path };
}

/** The label's name in a language; unknown ids are shown as they are. */
export const labelName = (id: string, lang: "en" | "zh" = "en") => [...CONTENT_LABELS, ...UNUSABLE_LABELS, ...FRAMING_LABELS].find((l) => l.id === id)?.name[lang] ?? id;

export interface FoundShot {
  clipId: string;
  time: number;
  /** Cosine similarity between the frame and the description; only comparable within one search. */
  score: number;
  file: string;
}

/**
 * Shots that look like a description ("sunset over the sea"), best first, at most one frame per scene-second. CLIP
 * reads English only: a Chinese word that names a label (海边, 美食…) is replaced by that label's English text,
 * other Chinese text is refused with a message rather than searched badly.
 */
export async function findShots(manifestPath: string, query: string, o: { limit?: number; modelsDir?: string; model?: ClipModel } = {}): Promise<FoundShot[]> {
  const path = join(manifestDir(manifestPath), CONTENT_FILE);
  if (!existsSync(path)) throw new Error(`No content.json yet. Files unchanged. Run siftcut tag ${JSON.stringify(manifestPath)} before searching.`);
  const content = await readContent(path);
  const label = [...CONTENT_LABELS, ...FRAMING_LABELS].find((l) => l.name.zh === query.trim() || l.name.en === query.trim());
  const text = label ? label.prompt : query.trim();
  if (/[\u3400-\u9fff]/.test(text)) throw new Error(`The image model reads English only. Search in English, or with one of: ${CONTENT_LABELS.map((l) => l.name.zh).join("、")}.`);
  const model = o.model ?? (await loadClip([], { modelsDir: o.modelsDir }));
  const [q] = await model.embedText([`a photo of ${text}`]);
  const shots = content.clips.flatMap((c) =>
    c.frames.map((f) => {
      const v = decodeEmbedding(f.embedding);
      return { clipId: c.clipId, time: f.time, file: f.file, score: Math.round(v.reduce((s, x, k) => s + x * q![k]!, 0) * 1000) / 1000 };
    }),
  );
  return shots.sort((a, b) => b.score - a.score).slice(0, o.limit ?? 10);
}
export * from "./reframe.ts";
