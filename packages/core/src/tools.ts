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
