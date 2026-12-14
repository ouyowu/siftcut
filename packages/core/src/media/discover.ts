import { readdir, stat } from "node:fs/promises";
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

/** List video files in `dir` (optionally recursive), skipping hidden entries. Natural-sorted by relative path. */
export async function discoverMedia(dir: string, opts: { recursive?: boolean } = {}): Promise<DiscoveredFile[]> {
  const out: DiscoveredFile[] = [];
  async function walk(d: string) {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const p = join(d, entry.name);
      if (entry.isDirectory()) {
        if (opts.recursive) await walk(p);
      } else if (entry.isFile() && VIDEO_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        const s = await stat(p);
        out.push({ path: p, relPath: relative(dir, p), sizeBytes: s.size, mtimeMs: Math.round(s.mtimeMs) });
      }
    }
  }
  await walk(dir);
  return out.sort((a, b) => naturalCompare(a.relPath, b.relPath));
}

/** Stable, filesystem-safe clip ids derived from relative paths. */
export function makeClipIds(relPaths: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return relPaths.map((rp) => {
    const base =
      rp
        .replace(/\.[^./\\]+$/, "")
        .replace(/[\\/]+/g, "__")
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "clip";
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  });
}
