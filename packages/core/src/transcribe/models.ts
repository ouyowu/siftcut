import { existsSync, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";
import { download } from "../util/download.ts";
import { reportDownload, type EnsureModelOptions } from "../util/model.ts";

export const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export { defaultModelsDir };

/**
 * Resolve a model name ("base.en", "large-v3-turbo-q5_0") or a path to a ggml
 * .bin file. Downloads named models into `modelsDir` on first use (via curl,
 * which honours the system proxy settings).
 */
/** The default models as downloaded, measured: for the progress. Another model's size is not known before it is there. */
const WHISPER_BYTES: Record<string, number> = { "base.en": 147_964_211, "large-v3-turbo-q5_0": 574_041_195 };

export async function ensureModel(nameOrPath: string, opts: EnsureModelOptions = {}): Promise<string> {
  if (nameOrPath.endsWith(".bin") || nameOrPath.includes("/")) {
    if (!existsSync(nameOrPath)) throw new Error(`Model file not found: ${nameOrPath}`);
    return nameOrPath;
  }
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(nameOrPath)) throw new Error(`Invalid model name: ${nameOrPath}`);
  if (!opts.modelsDir && !process.env.SIFTCUT_MODELS_DIR?.trim()) checkSiftcutHome();
  const dir = opts.modelsDir ?? defaultModelsDir();
  const file = join(dir, `ggml-${nameOrPath}.bin`);
  if (existsSync(file)) return file;
  if (opts.download === false) throw new Error(`Model ${nameOrPath} not found in ${dir}`);
  await mkdir(dir, { recursive: true });
  // Its own name: two runs downloading at once (two terminals, parallel tests) must not share one partial file.
  const tmp = `${file}.${process.pid}.part`;
  const bytes = WHISPER_BYTES[nameOrPath];
  const report = reportDownload({ id: "whisper", name: `speech model ${nameOrPath}`, size: bytes ? `${Math.round(bytes / 1e6)} MB` : "size not known", bytes }, dir, opts);
  report.begin();
  try {
    await download(`${MODEL_BASE_URL}/ggml-${nameOrPath}.bin`, tmp, { onBytes: opts.onDownload && report.at, everyMs: opts.everyMs });
    await rename(tmp, file);
    report.end(statSync(file).size);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new Error(`Could not download model ${nameOrPath}: ${(e as Error).message}`);
  }
  return file;
}
