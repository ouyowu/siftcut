import { lstat, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Only return a regular generated file directly in the expected project subfolder.
 * Manifest, catalogue and seam metadata are editable and may contain stale links. */
export async function generatedFile(work: string, folder: string, file: string, suffix: string) {
  const invalid = new Error("Invalid generated media path. Regenerate the media in the project folder.");
  if (!file.endsWith(suffix)) throw invalid;
  const dir = resolve(await realpath(work), folder);
  const info = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") throw invalid;
    throw e;
  });
  if (info.nlink > 1) throw new Error("Cannot serve a hard link. Regenerate the media as a separate file.");
  if (!info.isFile() || await realpath(dirname(file)) !== dir || await realpath(dir) !== dir) throw invalid;
  return file;
}
