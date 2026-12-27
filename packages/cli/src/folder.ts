import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { resolveManifestPath } from "@siftcut/core";

/** `--lang zh` on the command line. Read here because an argument is checked before commander has the options. */
const zhAsked = (argv: string[] = process.argv): boolean => argv.includes("--lang=zh") || argv[argv.indexOf("--lang") + 1] === "zh";

/** What a command says when the folder (or manifest) it was given is not there. One wording for every command. */
export function noSuchFolder(path: string, zh = zhAsked()): string {
  if (path.endsWith(".json")) return zh ? `没有这个文件：${path}。请检查拼写。没有写入任何文件。` : `There is no file ${path}. Check the spelling. Nothing was written.`;
  return zh ? `没有这个文件夹：${path}。请检查拼写，以及它所在的硬盘有没有接上。没有写入任何文件。` : `There is no folder ${path}. Check the spelling, and that its drive is connected. Nothing was written.`;
}

/** What is there is the wrong kind: a file given as the footage folder, or a folder where manifest.json should be. */
function wrongKind(path: string, wanted: "folder" | "file", zh = zhAsked()): string {
  if (wanted === "folder") return zh ? `${path} 是一个文件，不是文件夹。这里要给素材所在的文件夹。没有写入任何文件。` : `${path} is a file, not a folder. Give the folder the footage is in. Nothing was written.`;
  return zh ? `${path} 是一个文件夹，不是文件。它应该是扫描生成的清单文件；请把这个文件夹移走或改名，再运行 siftcut scan。没有写入任何文件。` : `${path} is a folder, not a file. It should be the manifest a scan writes: move or rename that folder, then run siftcut scan. Nothing was written.`;
}

/** A footage folder that has to be there. */
export function existingFolder(arg: string): string {
  const path = resolve(arg);
  if (!existsSync(path)) throw new Error(noSuchFolder(path));
  if (!statSync(path).isDirectory()) throw new Error(wrongKind(path, "folder"));
  return arg;
}

/** The manifest of a footage folder that has to be there and scanned: for the commands that work on a scan. */
export function scannedManifest(arg: string): string {
  const path = resolve(arg);
  if (!existsSync(path)) throw new Error(noSuchFolder(path));
  // A file that is not a manifest, given where the footage folder is meant.
  if (!statSync(path).isDirectory() && !path.endsWith(".json")) throw new Error(wrongKind(path, "folder"));
  const manifest = resolveManifestPath(arg);
  if (existsSync(manifest) && statSync(manifest).isDirectory()) throw new Error(wrongKind(manifest, "file"));
  if (!existsSync(manifest))
    throw new Error(zhAsked()
      ? `这个文件夹还没有扫描过：${path}（找不到 ${manifest}）。请先运行 siftcut scan ${JSON.stringify(path)} --lang zh。没有写入任何文件。`
      : `${path} has not been scanned: there is no ${manifest}. Run siftcut scan ${JSON.stringify(path)} first. Nothing was written.`);
  return manifest;
}
