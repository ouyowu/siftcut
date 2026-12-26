import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";
import { download } from "./download.ts";

export interface ModelFile {
  /** What messages call it: "beat model". */
  name: string;
  size: string;
  file: string;
  url: string;
  sha256: string;
}

export interface EnsureModelOptions {
  modelsDir?: string;
  download?: boolean;
  log?: (s: string) => void;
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
  o.log?.(`Downloading the ${m.name} (${m.size}) to ${dir} ...`);
  try {
    await download(m.url, tmp);
    const sum = createHash("sha256").update(await readFile(tmp)).digest("hex");
    if (sum !== m.sha256) throw new Error(`checksum ${sum}, expected ${m.sha256}`);
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new Error(`Could not download the ${m.name}: ${(e as Error).message}`);
  }
  return file;
}
