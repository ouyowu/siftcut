import { existsSync } from "node:fs";
import type { DownloadEvent } from "../util/model.ts";
import { rejectLinkedOutput } from "../paths.ts";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { manifestDir } from "../scan.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { run } from "../util/exec.ts";
import { BEAT_RATE, beatActivation, ensureBeatModel, trackBeats } from "./beats.ts";

export { ensureBeatModel };

/**
 * The song a montage is cut to: tempo, beat times and how loud each beat is (to find the build-up and the drop).
 * Beats come from Beat This! and librosa's beat tracker (`beats.ts`). The song is never changed and never copied; only
 * these numbers are stored.
 */
export const MUSIC_FILE = "music.json";
/** Loudness window. */
const WINDOW_SEC = 0.05;

export const MusicSchema = z.object({
  schema: z.literal("siftcut.music"),
  version: z.literal(1),
  /** As given; the file stays where it is. */
  file: z.string(),
  durationSec: z.number(),
  bpm: z.number(),
  /** Essentia's beat confidence, in music.json written before 2026-12-08. */
  confidence: z.number().optional(),
  beats: z.array(z.object({
    time: z.number(),
    /** Loudness of the beat until the next one, 0 (quietest 5 %) to 1 (loudest 5 %) of this song. */
    energy: z.number().min(0).max(1),
  })),
});
export type Music = z.infer<typeof MusicSchema>;

/** A beat quieter than this (0–1, the song's own scale) at the end is the song's fade-out. Not tuned on many songs. */
export const AUDIBLE_ENERGY = 0.15;

/**
 * Where a song stops being heard: a beat after its last beat at AUDIBLE_ENERGY or more, at most its length. Mixkit
 * songs under EP2 faded out over several seconds and then stayed silent to the file's end: laid end to end in full,
 * the picture ran 3–4 s in near silence at each change of song.
 */
export function audibleEnd(m: Pick<Music, "beats" | "durationSec">): number {
  const loud = m.beats.filter((b) => b.energy >= AUDIBLE_ENERGY);
  if (loud.length < 2) return m.durationSec;
  const gap = (loud.at(-1)!.time - loud[0]!.time) / (loud.length - 1);
  return Math.min(m.durationSec, Math.round((loud.at(-1)!.time + gap) * 1000) / 1000);
}

/** dB of each 50 ms window. */
export function loudness(samples: Float32Array, rate = BEAT_RATE): Float32Array {
  const hop = Math.round(rate * WINDOW_SEC);
  const n = Math.floor(samples.length / hop);
  const db = new Float32Array(n);
  for (let w = 0; w < n; w++) {
    let sum = 0;
    for (let i = w * hop; i < (w + 1) * hop; i++) sum += samples[i]! * samples[i]!;
    db[w] = 10 * Math.log10(sum / hop + 1e-12);
  }
  return db;
}

/** Each beat's mean loudness until the next beat, scaled between the song's 5th and 95th percentile beats. */
export function beatEnergy(beats: number[], db: Float32Array, durationSec: number): number[] {
  const raw = beats.map((t, i) => {
    const [a, b] = [Math.floor(t / WINDOW_SEC), Math.max(Math.floor(t / WINDOW_SEC) + 1, Math.floor((beats[i + 1] ?? durationSec) / WINDOW_SEC))];
    const part = db.subarray(a, Math.min(b, db.length));
    return part.length ? part.reduce((s, x) => s + x, 0) / part.length : -120;
  });
  const sorted = [...raw].sort((a, b) => a - b);
  const [lo, hi] = [sorted[Math.floor(sorted.length * 0.05)] ?? 0, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0];
  return raw.map((x) => (hi > lo ? Math.round(Math.min(1, Math.max(0, (x - lo) / (hi - lo))) * 1000) / 1000 : 0.5));
}

/**
 * The tempo the beats keep: 60 / their mean spacing, or `estimate` with fewer than three beats. (Beats lie on 20 ms
 * frames: the median spacing of 128 BPM beats is 0.46 s, 130.4 BPM.)
 */
export function tempoOf(beats: number[], estimate: number): number {
  return beats.length >= 3 && beats.at(-1)! > beats[0]! ? (60 * (beats.length - 1)) / (beats.at(-1)! - beats[0]!) : estimate;
}

/** Decodes a song (any format ffmpeg reads) and finds its beats. */
export async function analyzeMusic(file: string, o: { tmpDir: string; tools?: Partial<ToolPaths>; modelsDir?: string; log?: (s: string) => void; onDownload?: (e: DownloadEvent) => void }): Promise<Music> {
  const tools = resolveToolPaths(o.tools);
  const model = await ensureBeatModel({ modelsDir: o.modelsDir, log: o.log, onDownload: o.onDownload });
  const dir = await mkdtemp(join(o.tmpDir, "music-"));
  try {
    // The mean of the channels, as Beat This! was trained (ffmpeg's own downmix keeps the power, √2 louder).
    const channels = Number((await run(tools.ffprobe, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels", "-of", "csv=p=0", file])).stdout.trim()) || 1;
    const pcm = join(dir, "song.f32");
    await run(tools.ffmpeg, ["-nostdin", "-v", "error", "-i", file, "-map", "0:a:0", "-ar", String(BEAT_RATE), "-f", "f32le", pcm]);
    const buf = await readFile(pcm);
    const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    const samples = new Float32Array(Math.floor(all.length / channels));
    for (let i = 0; i < samples.length; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += all[i * channels + c]!;
      samples[i] = sum / channels;
    }
    const durationSec = samples.length / BEAT_RATE;
    const r = trackBeats(await beatActivation(samples, model));
    const times = r.times.map((t) => Math.round(t * 1000) / 1000);
    const energy = beatEnergy(times, loudness(samples), durationSec);
    return MusicSchema.parse({
      schema: "siftcut.music", version: 1, file, durationSec: Math.round(durationSec * 1000) / 1000,
      bpm: Math.round(tempoOf(times, r.bpm) * 100) / 100,
      beats: times.map((time, i) => ({ time, energy: energy[i]! })),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** music.json: the songs a montage is cut to, played in this order (a long video needs several). */
export const PlaylistSchema = z.object({ schema: z.literal("siftcut.playlist"), version: z.literal(1), songs: z.array(MusicSchema).min(1) });
export type Playlist = z.infer<typeof PlaylistSchema>;

/** Analyses the songs, in the order given, for a footage folder and saves music.json in its work folder. */
export async function setMusic(manifestPath: string, files: string | string[], o: { tools?: Partial<ToolPaths>; modelsDir?: string; log?: (s: string) => void; onDownload?: (e: DownloadEvent) => void; onSong?: (done: number, total: number, file: string) => void } = {}): Promise<{ music: Music; songs: Music[]; path: string }> {
  const workDir = manifestDir(manifestPath);
  const path = join(workDir, MUSIC_FILE);
  rejectLinkedOutput(path);
  // A song played more than once is analysed once.
  const known = new Map<string, Music>();
  const list = [files].flat().map((f) => resolve(f));
  // Before the beat model is fetched or anything is written: is there a scan to add music to, and is every song there?
  if (!existsSync(workDir)) throw new Error(`No ${workDir}: this footage has not been scanned. Nothing was written. Run siftcut scan <footage-folder> first.`);
  for (const file of list) if (!existsSync(file)) throw new Error(`There is no song ${file}. Check the spelling. Nothing was written.`);
  const each = [...new Set(list)];
  for (const [n, file] of each.entries()) {
    o.onSong?.(n, each.length, file);
    known.set(file, await analyzeMusic(file, { tmpDir: workDir, tools: o.tools, modelsDir: o.modelsDir, log: o.log, onDownload: o.onDownload }));
  }
  o.onSong?.(each.length, each.length, "");
  const songs = list.map((f) => known.get(f)!);
  await writeFile(path, `${JSON.stringify(PlaylistSchema.parse({ schema: "siftcut.playlist", version: 1, songs }))}\n`);
  return { music: songs[0]!, songs, path };
}

/** The songs in music.json; one written before playlists (a single song) reads as a playlist of one. */
export async function readPlaylist(path: string): Promise<Music[]> {
  const text = await readFile(path, "utf8");
  try {
    const raw = JSON.parse(text) as { schema?: string } | null;
    return raw?.schema === "siftcut.music" ? [MusicSchema.parse(raw)] : PlaylistSchema.parse(raw).songs;
  } catch (cause) {
    throw new Error(`Invalid playlist in ${path}. File unchanged. Restore it or run siftcut music <footage-folder> <song> to rebuild it.`, { cause });
  }
}

export const songName = (m: Pick<Music, "file">) => basename(m.file);
