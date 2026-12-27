import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";
import { noopProgress, type ProgressHandler } from "../events.ts";
import { localRecordingTime, resolveCreationTime } from "../media/creation-time.ts";
import { discoverMedia, makeClipIds } from "../media/discover.ts";
import { probeMedia } from "../media/probe.ts";
import { checkSiftcutHome, defaultWorkDir, rejectLinkedOutput } from "../paths.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";
import { defaultModel } from "../transcribe/index.ts";
import { ensureModel } from "../transcribe/models.ts";
import { loadVoice, MIN_VOICE_SEC, voiceSec } from "../transcribe/voice.ts";
import { readWavMono16 } from "../transcribe/wav.ts";
import { findRepetitionLoop, isLoopText } from "../transcribe/hallucination.ts";
import { groupSentences, dropKnownHallucinations, dropSoundTags, joinText, runWhisper } from "../transcribe/whisper.ts";
import { mapLimit, run } from "../util/exec.ts";
import { checkSeries, type SeriesProblem } from "./check.ts";
import { CatalogSchema, EpisodeSchema, SeriesInputSchema, SeriesPlanSchema, type Catalog, type CatalogClip, type Episode, type SeriesInput, type SeriesPlan } from "./schema.ts";

export * from "./schema.ts";
export { checkOutline, checkSeries, type SeriesProblem } from "./check.ts";

/*
 * Before the cut: what is all this footage, which films are in it, and what is each part of them about? A trip's folder
 * goes to a catalogue (three pictures and the first words of every clip, in recording order, minutes for hundreds of
 * clips), the director sorts it into episodes and sections, and each episode becomes a folder of its own with its outline.
 */

/** In the footage's work folder. */
export const SERIES_DIR = "series";
export const CATALOG_FILE = "catalog.json";
export const SERIES_PLAN_FILE = "series_plan.json";
/** In an episode's folder, beside the links to its clips: its part of the series plan. */
export const OUTLINE_FILE = "outline.json";

const [COLS, ROWS] = [3, 8];
const FRAMES = [0.15, 0.5, 0.85];
const LISTEN_SEC = 30;
/** Clips this long are also heard for as long from their middle on: on the first real trip a 154 s clip opened on the hotel and spent the rest on sandflies, and was sorted by its opening. */
const LONG_CLIP_SEC = 90;

export const seriesDir = (footageDir: string) => join(defaultWorkDir(footageDir), SERIES_DIR);

export interface CatalogOptions {
  /** The language spoken: each clip's first half minute is transcribed. Absent: not listened to. */
  language?: string;
  tools?: Partial<ToolPaths>;
  onProgress?: ProgressHandler;
}

/** Looks at every video under `footageDir` (folders inside it too) without scanning it; the footage is only read. */
export async function makeCatalog(footageDir: string, o: CatalogOptions = {}): Promise<{ catalog: Catalog; path: string }> {
  checkSiftcutHome();
  const dir = resolve(footageDir);
  const tools = resolveToolPaths(o.tools);
  const emit = o.onProgress ?? noopProgress;
  const found = await discoverMedia(dir, { recursive: true });
  if (!found.length) throw new Error(`No video files in ${dir}. Choose the folder containing the original video files.`);
  const ids = makeClipIds(found.map((f) => f.relPath));
  const now = Date.now();
  const probed = (
    await mapLimit(found, 6, async (f, i) => {
      const info = await probeMedia(f.path, tools).catch(() => null);
      if (!info?.video || !(info.durationSec > 0)) return null;
      return { id: ids[i]!, f, info, created: resolveCreationTime(info.formatTags, [info.video.tags, info.audio?.tags], { now, mtimeMs: f.mtimeMs }) };
    })
  ).filter((x) => x !== null);
  if (!probed.length) throw new Error(`No readable video in ${dir}. Check the files and run siftcut doctor.`);
  // Cameras write UTC; file names often hold the local time. Their usual difference puts every clip on the place's clock.
  const named = (x: (typeof probed)[number]) => (/(?:^|\D)20\d{6}_?\d{6}/.test(basename(x.f.path)) ? localRecordingTime(x.f.path, { valid: false, value: null } as never) : null);
  const ms = (local: string) => Date.parse(`${local.replace(" ", "T")}:00Z`);
  const offsets = probed.flatMap((x) => (x.created.valid && x.created.value && named(x) ? [Math.round((ms(named(x)!) - Date.parse(x.created.value)) / 900_000) * 900_000] : [])).sort((a, b) => a - b);
  const offset = offsets[Math.floor(offsets.length / 2)] ?? 0;
  const when = (x: (typeof probed)[number]): number | null => (x.created.valid && x.created.value ? Date.parse(x.created.value) + offset : named(x) ? ms(named(x)!) : null);
  const inOrder = probed.map((x) => ({ ...x, at: when(x) })).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.id.localeCompare(b.id));

  const out = seriesDir(dir);
  const sheetsDir = join(out, "sheets");
  for (const target of [out, sheetsDir, join(out, CATALOG_FILE)]) rejectLinkedOutput(target);
  await mkdir(sheetsDir, { recursive: true });
  for (const entry of await readdir(sheetsDir, { withFileTypes: true })) {
    if (entry.isFile() && /^sheet-\d+\.jpg$/.test(entry.name)) await rm(join(sheetsDir, entry.name));
  }
  const tmp = await mkdtemp(join(tmpdir(), "siftcut-catalog-"));
  try {
    const copies = new Map<string, string>();
    const clips: CatalogClip[] = inOrder.map((x, i) => {
      const same = `${x.f.sizeBytes}/${x.info.durationSec}`;
      const copyOf = copies.get(same);
      if (!copyOf) copies.set(same, x.id);
      return {
        id: x.id, file: x.f.path, relPath: x.f.relPath, durationSec: x.info.durationSec,
        recordedAt: x.at === null ? null : new Date(x.at).toISOString().slice(0, 16).replace("T", " "),
        hasAudio: !!x.info.audio, sheet: Math.floor(i / (COLS * ROWS)) + 1, tile: (i % (COLS * ROWS)) + 1, opening: null, ...(copyOf && { copyOf }),
      };
    });
    let done = 0;
    await mapLimit(clips, 4, async (c, i) => {
      const strip = join(tmp, `${String(i % (COLS * ROWS)).padStart(2, "0")}-${c.sheet}.png`);
      const size = "scale=212:120:force_original_aspect_ratio=decrease,pad=212:120:-1:-1:color=0x202020,setsar=1";
      const inputs = FRAMES.flatMap((p) => ["-ss", Math.max(0, Math.min(c.durationSec - 0.2, c.durationSec * p)).toFixed(2), "-i", c.file]);
      await run(tools.ffmpeg, ["-nostdin", "-v", "error", "-y", ...inputs, "-filter_complex", `${FRAMES.map((_, k) => `[${k}:v:0]${size}[v${k}]`).join(";")};${FRAMES.map((_, k) => `[v${k}]`).join("")}hstack=${FRAMES.length},pad=iw+12:ih+10:6:5:color=0x000000`, "-frames:v", "1", strip]).catch(() =>
        run(tools.ffmpeg, ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "color=0x401010:s=648x130", "-frames:v", "1", strip]),
      );
      emit({ type: "progress", stage: "pictures", done: ++done, total: clips.length, item: c.relPath });
    });
    const sheets: string[] = [];
    for (let s = 1; s <= (clips.at(-1)?.sheet ?? 0); s++) {
      const n = clips.filter((c) => c.sheet === s).length;
      const file = `sheets/sheet-${String(s).padStart(2, "0")}.jpg`;
      rejectLinkedOutput(join(out, file));
      // Numbered as ffmpeg's image reader wants them, from 00.
      await run(tools.ffmpeg, ["-nostdin", "-v", "error", "-y", "-start_number", "0", "-i", join(tmp.replaceAll("%", "%%"), `%02d-${s}.png`), "-vf", `tile=${COLS}x${Math.ceil(n / COLS)}`, "-frames:v", "1", "-q:v", "4", join(out, file)]);
      sheets.push(file);
    }
    if (o.language) {
      const log = (message: string) => emit({ type: "log", level: "info", message });
      const modelPath = await ensureModel(defaultModel(o.language), { log });
      const voice = await loadVoice({ log });
      const heard = clips.filter((c) => c.hasAudio && !c.copyOf && c.durationSec >= 2);
      let listened = 0;
      await mapLimit(heard, 2, async (c) => {
        const hear = async (from: number) => {
          const wav = join(tmp, `${c.id}.wav`);
          await run(tools.ffmpeg, ["-nostdin", "-v", "error", "-y", "-ss", from.toFixed(2), "-t", String(LISTEN_SEC), "-i", c.file, "-vn", "-ac", "1", "-ar", "16000", wav]);
          const said = voiceSec(await voice((await readWavMono16(wav)).samples)) >= MIN_VOICE_SEC;
          const words = said ? dropKnownHallucinations(dropSoundTags(await runWhisper(wav, tools, { modelPath, language: o.language! }))) : [];
          await rm(wav, { force: true });
          const text = words.reduce((t, w) => joinText(t, w.text), "").trim();
          if (isLoopText(text) || findRepetitionLoop(groupSentences(words).map((g) => g.text))) return null;
          return text ? (text.length > 160 ? `${text.slice(0, 160)}…` : text) : null;
        };
        c.opening = await hear(0);
        const later = c.durationSec >= LONG_CLIP_SEC ? await hear(c.durationSec / 2) : null;
        if (later) c.later = later;
        emit({ type: "progress", stage: "listening", done: ++listened, total: heard.length, item: c.relPath });
      });
    }
    dropInvented(clips);
    const catalog = CatalogSchema.parse({ schema: "siftcut.catalog", version: 1, footageDir: dir, sheets, clips });
    const path = join(out, CATALOG_FILE);
    await writeFile(path, `${JSON.stringify(catalog, null, 2)}\n`);
    return { catalog, path };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Over water, wind or music whisper writes the same line into clip after clip ("我可以看到你了" was all it heard in 10 of
 * 238). The same words and nothing else in three clips or more are taken out; a bare "OK" said that often sorts nothing.
 */
export function dropInvented(clips: Pick<CatalogClip, "id" | "opening" | "later">[]): void {
  const said = new Map<string, Set<string>>();
  for (const c of clips) for (const t of [c.opening, c.later]) if (t) said.set(t, (said.get(t) ?? new Set()).add(c.id));
  for (const c of clips) {
    if (c.opening && said.get(c.opening)!.size >= 3) c.opening = null;
    if (c.later && said.get(c.later)!.size >= 3) delete c.later;
  }
}

export async function readCatalog(footageDir: string): Promise<Catalog> {
  const path = join(seriesDir(footageDir), CATALOG_FILE);
  if (!existsSync(path)) throw new Error(`No catalogue of ${resolve(footageDir)} yet: run \`siftcut catalog <footage folder>\` first.`);
  return CatalogSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

export interface SavedEpisode {
  id: string;
  title: string;
  /** A folder of links to its clips: scan, tag and cut this one like any footage folder. */
  folder: string;
  clips: number;
  minutes: number;
}

/**
 * Checks the series plan and, when every clip has its place, writes series_plan.json, series.md and one folder per
 * episode: links to its clips (nothing is copied or moved) and its outline, which the cut is checked against.
 */
export async function saveSeries(footageDir: string, raw: SeriesInput, o: { checkOnly?: boolean } = {}): Promise<{ problems: SeriesProblem[]; warnings: string[]; plan: SeriesPlan | null; episodes: SavedEpisode[] }> {
  const catalog = await readCatalog(footageDir);
  const plan = SeriesPlanSchema.parse({ schema: "siftcut.series_plan", version: 1, ...SeriesInputSchema.parse(raw) });
  const { problems, warnings } = checkSeries(plan, catalog);
  const clips = new Map(catalog.clips.map((c) => [c.id, c]));
  // Deleted or moved since the catalogue: the link would lead nowhere, and the outline could not name the clip.
  plan.episodes.forEach((e, i) => {
    const gone = e.sections.flatMap((s) => s.clips).flatMap((id) => clips.get(id) ?? []).filter((c) => !existsSync(c.file));
    if (gone.length) problems.push({ at: `episodes[${i}]`, message: `${gone.length} clips of ${e.id} are no longer where the catalogue found them: ${gone.map((c) => c.file).join(", ")}. Put them back, or run \`siftcut catalog\` again and leave them out.` });
  });
  if (problems.length || o.checkOnly) return { problems, warnings, plan: null, episodes: [] };
  const out = seriesDir(footageDir);
  for (const file of [out, join(out, "episodes"), join(out, SERIES_PLAN_FILE), join(out, "series.md")]) rejectLinkedOutput(file);
  const episodes: SavedEpisode[] = [];
  const lock = join(out, ".series-save");
  try {
    await mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(`Series save already in progress. Retry later. After an interruption, check the backups at ${lock} before moving it aside.`);
  }
  const undo: (() => Promise<void>)[] = [];
  try {
    await writeEpisodes(footageDir, catalog, plan, episodes, lock, undo);
  } catch (error) {
    const failures: unknown[] = [];
    for (const rollback of undo.reverse()) {
      try { await rollback(); } catch (failure) { failures.push(failure); }
    }
    // One message with all of it: a command line and an AI client show the message, not the errors inside.
    const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
    if (failures.length)
      throw new AggregateError([error, ...failures], `Series save failed: ${said(error)} Putting the old files back failed too: ${failures.map(said).join("; ")}. The old files that are not back are in ${lock}, each under a number and its own name. Move them back before retrying.`);
    // Only a completed rollback can retire the lock. A slow save or stranded backups must never age out.
    const retired = `${lock}.${randomUUID()}.rolled-back`;
    let remaining = lock;
    try {
      await rename(lock, retired);
      remaining = retired;
      await rm(retired, { recursive: true, force: true });
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], `Series save failed: ${said(error)} The old files are back, but ${remaining} could not be removed (${said(cleanup)}). Check and remove that folder.`);
    }
    throw error;
  }
  // Everything is written: a lock that cannot be removed is a warning, not a failed save.
  await rm(lock, { recursive: true, force: true }).catch((e: Error) => warnings.push(`Saved. ${lock} could not be removed (${e.message}); remove that folder before the next save.`));
  return { problems, warnings, plan, episodes };
}

// Keep the old directory entries on the same volume until the last write succeeds.
async function writeEpisodes(footageDir: string, catalog: Catalog, plan: SeriesPlan, episodes: SavedEpisode[], lock: string, undo: (() => Promise<void>)[]) {
  const out = seriesDir(footageDir);
  const clips = new Map(catalog.clips.map((c) => [c.id, c]));
  const originals = new Set(catalog.clips.map((c) => c.file));
  const preserve = async (path: string) => {
    // Under a number (two episodes hold an outline.json) and its own name, so a person can tell what it is.
    const backup = join(lock, `${undo.length}-${basename(path)}`);
    await rename(path, backup);
    undo.push(() => rename(backup, path));
  };
  const write = async (path: string, text: string) => {
    if (existsSync(path)) {
      if (!(await lstat(path)).isFile()) throw new Error(`Expected a file at ${path}. Move the conflicting entry aside and retry.`);
      await preserve(path);
    }
    const file = await open(path, "wx");
    undo.push(() => rm(path, { force: true })); // already gone is undone
    try { await file.writeFile(text); } finally { await file.close(); }
  };
  const ensureFolder = async (path: string) => {
    if (existsSync(path)) return;
    await mkdir(path);
    undo.push(() => rmdir(path));
  };
  await ensureFolder(join(out, "episodes"));
  for (const e of plan.episodes) {
    const folder = join(out, "episodes", e.id);
    rejectLinkedOutput(folder);
    await ensureFolder(folder);
    const mine = e.sections.flatMap((s) => s.clips.map((id) => clips.get(id)!));
    // Links are named as the files are, so the recording time in a name is still read; two of one name get their id.
    const names = mine.map((c) => basename(c.file).toLowerCase());
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    const taken = new Set(names);
    const links = mine.map((c, i) => {
      if (counts.get(names[i]!) === 1) return basename(c.file);
      const ext = extname(c.file);
      let name = c.id + ext;
      // A root clip may already own its original basename.
      for (let n = 2; name.toLowerCase() !== names[i] && taken.has(name.toLowerCase()); n++) name = c.id + "-" + n + ext;
      taken.add(name.toLowerCase());
      return name;
    });
    const wanted = new Set(links.map((name) => name.toLowerCase()));
    if (wanted.size !== links.length || links.some((name) => basename(name) !== name)) throw new Error(`Conflicting clip names in ${folder}`);
    rejectLinkedOutput(join(folder, OUTLINE_FILE));
    const existing = await readdir(folder, { withFileTypes: true });
    // Check the whole folder before removing links. Leave unrelated files and links in place.
    const oldLinks: string[] = [];
    for (const f of existing) {
      const path = join(folder, f.name);
      const target = f.isSymbolicLink() ? await readlink(path) : null;
      const wantedHere = wanted.has(f.name.toLowerCase());
      // A new catalogue no longer lists the old location of a moved clip.
      const moved = target && wantedHere && basename(target) === f.name && target.startsWith(resolve(footageDir) + sep)
        && existsSync(join(folder, OUTLINE_FILE)) && !existsSync(target);
      if (target && (originals.has(target) || moved)) oldLinks.push(path);
      else if (wantedHere) throw new Error(`Refusing to replace ${path} with a clip link. Move the conflicting file or link aside and retry.`);
    }
    for (const path of oldLinks) await preserve(path);
    for (const [i, c] of mine.entries()) {
      const path = join(folder, links[i]!);
      await symlink(c.file, path);
      undo.push(() => rm(path, { force: true })); // already gone is undone
    }
    // The ids scan will give them: it lists the folder in natural order.
    const listed = (await discoverMedia(folder)).map((f) => f.relPath);
    const scanned = makeClipIds(listed);
    const idOf = new Map(mine.map((c, i) => {
      const id = scanned[listed.indexOf(links[i]!)];
      if (!id) throw new Error(`${c.file} disappeared while saving ${e.id}. Restore it and retry.`);
      return [c.id, id];
    }));
    const outline = EpisodeSchema.parse({ ...e, sections: e.sections.map((s) => ({ ...s, clips: s.clips.map((id) => idOf.get(id)) })) });
    await write(join(folder, OUTLINE_FILE), `${JSON.stringify(outline, null, 2)}\n`);
    episodes.push({ id: e.id, title: e.title, folder, clips: mine.length, minutes: Math.round(mine.reduce((s, c) => s + c.durationSec, 0) / 6) / 10 });
  }
  await write(join(out, SERIES_PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`);
  await write(join(out, "series.md"), seriesText(plan, catalog));
}

/** The outline beside an episode's clips, when the folder is one of a series. */
export async function readOutline(footageDir: string): Promise<Episode | null> {
  const path = join(footageDir, OUTLINE_FILE);
  return existsSync(path) ? EpisodeSchema.parse(JSON.parse(await readFile(path, "utf8"))) : null;
}

/** series.md: the whole plan on one page, for the user to read and correct before anything is cut. */
export function seriesText(plan: SeriesPlan, catalog: Catalog): string {
  const clips = new Map(catalog.clips.map((c) => [c.id, c]));
  const min = (ids: string[]) => (ids.reduce((s, id) => s + (clips.get(id)?.durationSec ?? 0), 0) / 60).toFixed(1);
  const lines = [`# ${basename(catalog.footageDir)}: ${plan.episodes.length} episodes from ${catalog.clips.length} clips`, ""];
  for (const e of plan.episodes) {
    lines.push(`## ${e.id}: ${e.title}`, "", `${e.kind} · ${min(e.sections.flatMap((s) => s.clips))} min of footage`, "", `Promise: ${e.promise}`, "", `Opens with: ${e.hook}`, "", "| | Section | What it gives | Clips | Footage |", "|---|---|---|---|---|");
    e.sections.forEach((s, i) => lines.push(`| ${i + 1} | ${s.title} | ${s.point} | ${s.clips.length} | ${min(s.clips)} min |`));
    lines.push("");
  }
  if (plan.unused.length) lines.push("## Not used", "", ...plan.unused.map((u) => `- ${u.clips.length} clips, ${min(u.clips)} min: ${u.reason}`), "");
  return `${lines.join("\n")}\n`;
}
