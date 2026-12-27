import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";
import { download } from "./download.ts";

/** A model being downloaded on first use: reported, never printed here (events.ts has it as a ProgressEvent too). */
export interface DownloadEvent {
  /** Which model, for whoever words the message in another language: "clip", "upright", "beat", "detector", "voice", "whisper". */
  id: string;
  /** What English messages call it: "beat model". */
  name: string;
  state: "start" | "progress" | "done";
  doneBytes: number;
  /** As measured on a downloaded copy; null when not known (a whisper model chosen by name). */
  totalBytes: number | null;
  dir: string;
}

export interface ModelFile {
  id?: string;
  /** What messages call it: "beat model". */
  name: string;
  size: string;
  /** Its size as downloaded, for the progress. */
  bytes?: number;
  file: string;
  url: string;
  sha256: string;
}

export interface EnsureModelOptions {
  modelsDir?: string;
  download?: boolean;
  /** Lines of text, where no one takes `onDownload`. */
  log?: (s: string) => void;
  /** What is downloaded, how far it is, and that it is done. */
  onDownload?: (e: DownloadEvent) => void;
  /** How often the progress is looked at, in ms (tests). */
  everyMs?: number;
}

/**
 * Tells of one model's download: `begin()` when it starts, `at(bytes)` as it goes, `end()` when the model is in place.
 * One wording for every model, here in English for `log`; `onDownload` gets the facts.
 */
export function reportDownload(m: Pick<ModelFile, "id" | "name" | "size" | "bytes">, dir: string, o: Pick<EnsureModelOptions, "log" | "onDownload">) {
  const totalBytes = m.bytes ?? null;
  let most = 0;
  const say = (state: DownloadEvent["state"], doneBytes: number) => o.onDownload?.({ id: m.id ?? m.name, name: m.name, state, doneBytes, totalBytes, dir });
  return {
    begin: () => (o.onDownload ? say("start", 0) : o.log?.(`Downloading the ${m.name} (${m.size}, only this once) to ${dir}`)),
    at: (bytes: number) => {
      if (bytes > most) say("progress", (most = bytes));
    },
    end: (bytes = totalBytes ?? most) => (o.onDownload ? say("done", bytes) : o.log?.(`Downloaded the ${m.name}.`)),
  };
}

/**
 * The same for a model the transformers library downloads itself (several files at once): `progress_callback` goes to
 * its `from_pretrained`. Nothing is said when the model is already there.
 */
export function reportHubDownload(m: Pick<ModelFile, "id" | "name" | "size" | "bytes">, dir: string, missing: boolean, o: Pick<EnsureModelOptions, "log" | "onDownload" | "everyMs">) {
  const report = reportDownload(m, dir, o);
  const files = new Map<string, number>();
  let said = 0;
  if (missing) report.begin();
  return {
    progress_callback: (p: { status?: string; file?: string; loaded?: number }) => {
      if (!missing || p.status !== "progress" || !p.file || typeof p.loaded !== "number") return;
      files.set(p.file, p.loaded);
      if (Date.now() - said < (o.everyMs ?? 500)) return;
      said = Date.now();
      report.at([...files.values()].reduce((a, b) => a + b, 0));
    },
    end: () => {
      if (missing) report.end(m.bytes ?? [...files.values()].reduce((a, b) => a + b, 0));
    },
  };
}

/** A single-file model's path in the models folder; downloaded (and checked) on first use. */
export async function ensureModel(m: ModelFile, o: EnsureModelOptions = {}): Promise<string> {
  if (!o.modelsDir && !process.env.SIFTCUT_MODELS_DIR?.trim()) checkSiftcutHome();
  const dir = o.modelsDir ?? defaultModelsDir();
  const file = join(dir, m.file);
  if (existsSync(file)) return file;
  if (o.download === false) throw new Error(`${m.name[0]!.toUpperCase()}${m.name.slice(1)} not found in ${dir}`);
  await mkdir(dir, { recursive: true });
  // Its own name: two runs downloading at once (two terminals, parallel tests) must not share one partial file.
  const tmp = `${file}.${process.pid}.part`;
  const report = reportDownload(m, dir, o);
  report.begin();
  try {
    await download(m.url, tmp, { onBytes: o.onDownload && report.at, everyMs: o.everyMs });
    const got = await readFile(tmp);
    const sum = createHash("sha256").update(got).digest("hex");
    if (sum !== m.sha256) throw new Error(`checksum ${sum}, expected ${m.sha256}`);
    await rename(tmp, file);
    report.end(got.length);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new Error(`Could not download the ${m.name}: ${(e as Error).message}`);
  }
  return file;
}
