import { run } from "./util/exec.ts";

/** Paths to external binaries. Overridable via config or SIFTCUT_* env vars. */
export interface ToolPaths {
  ffmpeg: string;
  ffprobe: string;
  whisper: string; // whisper.cpp CLI (whisper-cli)
}

export function resolveToolPaths(overrides: Partial<ToolPaths> = {}, env: NodeJS.ProcessEnv = process.env): ToolPaths {
  return {
    ffmpeg: overrides.ffmpeg ?? env.SIFTCUT_FFMPEG ?? "ffmpeg",
    ffprobe: overrides.ffprobe ?? env.SIFTCUT_FFPROBE ?? "ffprobe",
    whisper: overrides.whisper ?? env.SIFTCUT_WHISPER ?? "whisper-cli",
  };
}

const hardware = new Map<string, Promise<string[]>>();

/**
 * Options before `-i` that decode on a Mac's media engine: 4K HEVC 3.4 times as fast (M5 Pro). H.264 and HEVC come out
 * the same to the bit (2026-12-25: the 11 kinds of file of a real trip, 8 and 10 bit, HLG, and the test footage; a scan
 * gave the same manifest), ProRes within 4 of 1023 (83 dB). What the engine cannot decode ffmpeg decodes itself.
 */
export function hardwareDecode(tools: Pick<ToolPaths, "ffmpeg">): Promise<string[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  let found = hardware.get(tools.ffmpeg);
  if (!found) {
    found = run(tools.ffmpeg, ["-v", "error", "-hwaccels"], { check: false }).then((r) => (/^videotoolbox$/m.test(r.stdout) ? ["-hwaccel", "videotoolbox"] : []), () => []);
    hardware.set(tools.ffmpeg, found);
  }
  return found;
}

export interface ToolStatus {
  name: keyof ToolPaths;
  path: string;
  ok: boolean;
  version?: string;
  error?: string;
}

async function probe(name: keyof ToolPaths, path: string, args: string[], pick: (out: string) => string): Promise<ToolStatus> {
  try {
    const r = await run(path, args, { check: false });
    const text = `${r.stdout}\n${r.stderr}`;
    // A tool that fails to start (a missing library: dyld exits 134 with a message) is not there, whatever it printed.
    // whisper.cpp's --help is accepted on its usage text, as some versions exit non-zero after printing it.
    const usage = name === "whisper" && /usage:/i.test(text);
    if (r.code !== 0 && !usage) return { name, path, ok: false, error: text.trim().split("\n")[0] || `exit code ${r.code}` };
    return { name, path, ok: true, version: pick(text) };
  } catch (e) {
    return { name, path, ok: false, error: (e as Error).message };
  }
}

/** Check which external tools are available (used by `siftcut doctor`). */
export async function checkTools(paths: ToolPaths = resolveToolPaths()): Promise<ToolStatus[]> {
  const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";
  return Promise.all([
    probe("ffmpeg", paths.ffmpeg, ["-version"], firstLine),
    probe("ffprobe", paths.ffprobe, ["-version"], firstLine),
    probe("whisper", paths.whisper, ["--help"], () => "whisper.cpp"),
  ]);
}
