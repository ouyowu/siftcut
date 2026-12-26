import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/** Only return a regular generated file directly in the expected project subfolder.
 * Manifest, catalogue and seam metadata are editable and may contain stale links. */
export async function generatedFile(work: string, folder: string, file: string, suffix: string) {
  const dir = resolve(work, folder);
  const invalid = new Error("Invalid generated media path.");
  if (dirname(resolve(file)) !== dir || !file.endsWith(suffix)) throw invalid;
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || await realpath(dir) !== join(await realpath(work), folder)) throw invalid;
  return file;
}
