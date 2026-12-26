import { createHash } from "node:crypto";
import { existsSync, lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

/**
 * Where SiftCut keeps what it generates. Set SIFTCUT_HOME (e.g. a folder on an external drive) to keep
 * whisper models and every footage folder's analysis off the system disk:
 *   $SIFTCUT_HOME/models/                      whisper models
 *   $SIFTCUT_HOME/projects/<folder>-<hash>/    manifest, audio, thumbnails, transcripts, LUTs, previews
 * Unset, models go to ~/.cache/siftcut/models and analysis next to the footage in <folder>/.siftcut.
 */
export const siftcutHome = (env: NodeJS.ProcessEnv = process.env): string | null => env.SIFTCUT_HOME?.trim() || null;

/**
 * Throws when SIFTCUT_HOME is set but missing — usually an external drive that is not plugged in.
 * Without this, mkdir would quietly recreate the path on the system disk.
 */
export function checkSiftcutHome(env: NodeJS.ProcessEnv = process.env): void {
  const home = siftcutHome(env);
  if (home && !existsSync(home) && lstatSync(resolve(home), { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`SIFTCUT_HOME is a broken link at ${home}. Connect the drive or repair the link.`);
  if (home && !existsSync(home))
    throw new Error(`SIFTCUT_HOME is ${home}, but that folder does not exist. If it is on an external drive, connect the drive; otherwise create the folder first.`);
  if (home && !statSync(home).isDirectory()) throw new Error(`SIFTCUT_HOME must be a directory. Choose a folder instead of the file ${home}.`);
}

/** Generated files may be overwritten. A link could instead overwrite an original. */
export function rejectLinkedOutput(file: string): void {
  const info = lstatSync(resolve(file), { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) throw new Error(`Refusing to overwrite linked path ${file}: it is a symbolic link, so writing there would change the file it points to. Choose a separate output folder or move the link aside.`);
  // A hard link shows no arrow in a listing: backups made with rsync --link-dest or cp -al are full of them.
  if (info?.isFile() && info.nlink > 1) throw new Error(`Refusing to overwrite linked path ${file}: it is a hard link (the same file has ${info.nlink} names, as in a backup made with hard links), so writing here would change the other copies too. Choose a separate output folder or move this file aside.`);
}

/** Work folder for a footage folder. The hash keeps two folders with the same name apart. */
export function defaultWorkDir(footageDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const abs = resolve(footageDir);
  const home = siftcutHome(env);
  return home ? join(resolve(home), "projects", projectName(abs)) : join(abs, ".siftcut");
}

/** A footage folder's name with a hash of its path. */
export function projectName(footageDir: string): string {
  const abs = resolve(footageDir);
  return `${basename(abs) || "footage"}-${createHash("sha256").update(abs).digest("hex").slice(0, 8)}`;
}

export function defaultModelsDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SIFTCUT_MODELS_DIR?.trim()) return resolve(env.SIFTCUT_MODELS_DIR.trim());
  const home = siftcutHome(env);
  return home ? join(resolve(home), "models") : join(homedir(), ".cache", "siftcut", "models");
}

/** The lessons the user agreed to (lessons/index.ts): one file for all footage folders, never in a repository. */
export const lessonsPath = (env: NodeJS.ProcessEnv = process.env): string => join(resolve(siftcutHome(env) ?? join(homedir(), ".cache", "siftcut")), "lessons.json");

/** Accepts a manifest.json, a work folder, or the footage folder itself, and returns the manifest path. */
export function resolveManifestPath(arg: string, env: NodeJS.ProcessEnv = process.env): string {
  const p = resolve(arg);
  if (!existsSync(p) || !statSync(p).isDirectory()) return p;
  if (existsSync(join(p, "manifest.json"))) return join(p, "manifest.json");
  return join(defaultWorkDir(p, env), "manifest.json");
}

/** The review page's small H.264 copy of a clip (`siftcut review` makes it), in the work folder. */
export const REVIEW_DIR = "review";
export const reviewCopyPath = (workDir: string, clipId: string): string => join(workDir, REVIEW_DIR, `${encodeURIComponent(clipId)}.mp4`);
