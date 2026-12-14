export type CreationTimeIssue = "missing" | "unparseable" | "implausible";

export interface CreationTimeResult {
  value: string | null; // ISO string as found (normalized), null when missing/unparseable
  valid: boolean;
  source: string | null; // which metadata tag it came from
  issue?: CreationTimeIssue;
}

/** Tags in priority order. Apple's tag carries the local timezone offset, so prefer it. */
const TAG_PRIORITY = ["com.apple.quicktime.creationdate", "creation_time", "date"];

// Cameras with an unset clock write these; 2000 is a safe floor for real footage.
const MIN_PLAUSIBLE = Date.parse("2000-01-01T00:00:00Z");
const ONE_DAY = 86_400_000;

export function resolveCreationTime(
  formatTags: Record<string, string> | undefined,
  streamTags: Array<Record<string, string> | undefined> = [],
  opts: { now?: number; mtimeMs?: number } = {},
): CreationTimeResult {
  const now = opts.now ?? Date.now();
  const lower = (t?: Record<string, string>) => Object.fromEntries(Object.entries(t ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const sources = [lower(formatTags), ...streamTags.map(lower)];

  for (const tag of TAG_PRIORITY) {
    for (const tags of sources) {
      const raw = tags[tag];
      if (!raw) continue;
      const ms = Date.parse(raw);
      if (Number.isNaN(ms)) return { value: null, valid: false, source: tag, issue: "unparseable" };
      const value = new Date(ms).toISOString();
      const tooEarly = ms < MIN_PLAUSIBLE;
      const future = ms > now + ONE_DAY;
      // A copy can only make mtime later than the recording, never earlier.
      const afterMtime = opts.mtimeMs !== undefined && ms > opts.mtimeMs + ONE_DAY;
      if (tooEarly || future || afterMtime) return { value, valid: false, source: tag, issue: "implausible" };
      return { value, valid: true, source: tag };
    }
  }
  return { value: null, valid: false, source: null, issue: "missing" };
}

/**
 * When a clip was shot, in the place's own time, "YYYY-MM-DD HH:MM" (or "YYYY-MM-DD"): from its file name where it
 * holds the date (DJI, phones: YYYYMMDD[_]HHMMSS, local time), else creation_time, which is UTC (Japan clips shot
 * 00:01–06:08 read as the day before; REPORT-FCP, REPORT-RESOLVE).
 */
export function localRecordingTime(file: string, creationTime: CreationTimeResult): string | null {
  const name = file.split(/[\\/]/).at(-1) ?? file;
  const m = /(?:^|\D)(20\d\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:_?([01]\d|2[0-3])([0-5]\d)[0-5]\d)?/.exec(name);
  if (m) return `${m[1]}-${m[2]}-${m[3]}${m[4] ? ` ${m[4]}:${m[5]}` : ""}`;
  return creationTime.valid && creationTime.value ? creationTime.value.slice(0, 16).replace("T", " ") : null;
}
