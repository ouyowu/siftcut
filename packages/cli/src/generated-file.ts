import { lstat, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Only return a regular generated file directly in the expected project subfolder.
 * Manifest, catalogue and seam metadata are editable and may contain stale links. */
export async function generatedFile(work: string, folder: string, file: string, suffix: string) {
  const invalid = new Error("Invalid generated media path. Regenerate the media in the project folder.");
  if (!file.endsWith(suffix)) throw invalid;
  // A folder that is not there yet (or was cleared) is the same answer as a file that is not there.
  const real = (p: string) => realpath(p).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") throw invalid;
    throw e;
  });
  const dir = resolve(await real(work), folder);
  const info = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") throw invalid;
    throw e;
  });
  if (info.nlink > 1) throw new Error("Cannot serve a hard link. Regenerate the media as a separate file.");
  if (!info.isFile() || await real(dirname(file)) !== dir || await real(dir) !== dir) throw invalid;
  return file;
}
