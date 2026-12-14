import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkSiftcutHome, defaultModelsDir } from "../paths.ts";
import { run } from "../util/exec.ts";

export const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export { defaultModelsDir };

/**
 * Resolve a model name ("base.en", "large-v3-turbo-q5_0") or a path to a ggml
 * .bin file. Downloads named models into `modelsDir` on first use (via curl,
 * which honours the system proxy settings).
 */
export async function ensureModel(nameOrPath: string, opts: { modelsDir?: string; download?: boolean; log?: (s: string) => void } = {}): Promise<string> {
  if (nameOrPath.endsWith(".bin") || nameOrPath.includes("/")) {
    if (!existsSync(nameOrPath)) throw new Error(`Model file not found: ${nameOrPath}`);
    return nameOrPath;
  }
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(nameOrPath)) throw new Error(`Invalid model name: ${nameOrPath}`);
  if (!opts.modelsDir && !process.env.SIFTCUT_MODELS_DIR) checkSiftcutHome();
  const dir = opts.modelsDir ?? defaultModelsDir();
  const file = join(dir, `ggml-${nameOrPath}.bin`);
  if (existsSync(file)) return file;
  if (opts.download === false) throw new Error(`Model ${nameOrPath} not found in ${dir}`);
  await mkdir(dir, { recursive: true });
  // Its own name: two runs downloading at once (two terminals, parallel tests) must not share one partial file.
  const tmp = `${file}.${process.pid}.part`;
  opts.log?.(`Downloading whisper model ${nameOrPath} to ${dir} ...`);
  try {
    await run("curl", ["-fL", "--retry", "3", "--silent", "--show-error", "-o", tmp, `${MODEL_BASE_URL}/ggml-${nameOrPath}.bin`]);
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new Error(`Could not download model ${nameOrPath}: ${(e as Error).message}`);
  }
  return file;
}
