import { readdir, realpath, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";

export const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".mkv", ".mts", ".m2ts", ".avi", ".mxf", ".webm"]);

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Natural sort: clip2 < clip10. */
export const naturalCompare = (a: string, b: string) => collator.compare(a, b);

export interface DiscoveredFile {
  path: string;
  relPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

/**
 * List video files in `dir` (optionally recursive), skipping hidden entries. Natural-sorted by relative path.
 * Symbolic links are followed (a folder of links to footage is common); a broken link is skipped, and a linked folder
 * is entered only once.
 */
export async function discoverMedia(dir: string, opts: { recursive?: boolean } = {}): Promise<DiscoveredFile[]> {
  const out: DiscoveredFile[] = [];
  const entered = new Set<string>();
  async function walk(d: string) {
    const real = await realpath(d);
    if (entered.has(real)) return;
    entered.add(real);
    for (const entry of await readdir(d, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const p = join(d, entry.name);
      const s = entry.isSymbolicLink() ? await stat(p).catch(() => undefined) : undefined;
      if (entry.isDirectory() || s?.isDirectory()) {
        if (opts.recursive) await walk(p);
      } else if ((entry.isFile() || s?.isFile()) && VIDEO_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        const f = s ?? (await stat(p));
        out.push({ path: p, relPath: relative(dir, p), sizeBytes: f.size, mtimeMs: Math.round(f.mtimeMs) });
      }
    }
  }
  await walk(dir);
  return out.sort((a, b) => naturalCompare(a.relPath, b.relPath));
}

/** Stable, filesystem-safe clip ids derived from relative paths. */
export function makeClipIds(relPaths: readonly string[]): string[] {
  const seen = new Map<string, number>();
  const used = new Set<string>();
  return relPaths.map((rp) => {
    const base =
      rp
        .replace(/\.[^./\\]+$/, "")
        .replace(/[\\/]+/g, "__")
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "clip";
    // A generated suffix can itself be another filename, and the cache may be case-insensitive.
    const key = base.toLowerCase();
    let n = (seen.get(key) ?? 0) + 1;
    let id = n === 1 ? base : `${base}-${n}`;
    while (used.has(id.toLowerCase())) id = `${base}-${++n}`;
    seen.set(key, n);
    used.add(id.toLowerCase());
    return id;
  });
}
