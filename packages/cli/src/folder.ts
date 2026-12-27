import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { resolveManifestPath } from "@siftcut/core";

/** `--lang zh` on the command line. Read here because an argument is checked before commander has the options. */
const zhAsked = (argv: string[] = process.argv): boolean => argv.includes("--lang=zh") || argv[argv.indexOf("--lang") + 1] === "zh";

/** What a command says when the folder (or manifest) it was given is not there. One wording for every command. */
export function noSuchFolder(path: string, zh = zhAsked()): string {
  if (path.endsWith(".json")) return zh ? `没有这个文件：${path}。请检查拼写。没有写入任何文件。` : `There is no file ${path}. Check the spelling. Nothing was written.`;
  return zh ? `没有这个文件夹：${path}。请检查拼写，以及它所在的硬盘有没有接上。没有写入任何文件。` : `There is no folder ${path}. Check the spelling, and that its drive is connected. Nothing was written.`;
}

/** A footage folder that has to be there. */
export function existingFolder(arg: string): string {
  if (!existsSync(resolve(arg))) throw new Error(noSuchFolder(resolve(arg)));
  return arg;
}

/** The manifest of a footage folder that has to be there and scanned: for the commands that work on a scan. */
export function scannedManifest(arg: string): string {
  const path = resolve(arg);
  if (!existsSync(path)) throw new Error(noSuchFolder(path));
  const manifest = resolveManifestPath(arg);
  if (!existsSync(manifest))
    throw new Error(zhAsked()
      ? `这个文件夹还没有扫描过：${path}（找不到 ${manifest}）。请先运行 siftcut scan ${JSON.stringify(path)} --lang zh。没有写入任何文件。`
      : `${path} has not been scanned: there is no ${manifest}. Run siftcut scan ${JSON.stringify(path)} first. Nothing was written.`);
  return manifest;
}
