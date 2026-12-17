import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { XMLParser } from "fast-xml-parser";
import { parseRational, toNumber } from "../time/rational.ts";

/**
 * Reads a finished timeline back from FCPXML, as Final Cut Pro (asset-clip) and DaVinci Resolve (clip with a video
 * inside) export it. Not OTIO: Resolve's own has files of another frame rate up to 36 s off (REPORT-RESOLVE-3).
 * Seconds as floats: they are only compared, never written to a timeline.
 */

/** A stretch of a file, played at `at` seconds of the timeline for `duration` seconds. */
export interface FinishedClip {
  path: string;
  /** Seconds from the file's beginning (not from its timecode). Not `duration` apart when the speed was changed. */
  start: number;
  end: number;
  at: number;
  duration: number;
  /** 0 = the main storyline (V1); higher lies over it. */
  lane: number;
  /** Its own sound is off or all the way down. */
  silent?: boolean;
}

export interface FinishedTimeline {
  name: string;
  clips: FinishedClip[];
  /** Compound, multicam and synced clips: their insides are not read. */
  unread: { name: string; duration: number }[];
}

type Node = { [tag: string]: Node[] | Record<string, string> };
interface El {
  tag: string;
  attr: Record<string, string>;
  children: El[];
}
const toEl = (n: Node): El[] =>
  Object.entries(n).flatMap(([tag, v]) => (Array.isArray(v) ? [{ tag, attr: (n[":@"] ?? {}) as Record<string, string>, children: v.flatMap(toEl) }] : []));
const all = (e: El, tag: string): El[] => e.children.flatMap((c) => [...(c.tag === tag ? [c] : []), ...all(c, tag)]);

const seconds = (s: string | undefined, absent = 0) => {
  if (s === undefined) return absent;
  const r = parseRational(s.replace(/s$/, "")) ?? null;
  const n = r ? toNumber(r) : Number(s.replace(/s$/, ""));
  if (!Number.isFinite(n)) throw new Error(`"${s}" is not a time`);
  return n;
};

/** The clip's own time at a time of its (sped up or slowed down) playback: straight lines between the timeMap's points. */
function retimed(clip: El, at: number): number {
  const points = (clip.children.find((c) => c.tag === "timeMap")?.children ?? []).filter((c) => c.tag === "timept").map((p) => [seconds(p.attr.time), seconds(p.attr.value)] as const);
  if (points.length < 2) return at;
  const i = Math.max(1, points.findIndex(([t]) => t >= at) === -1 ? points.length - 1 : points.findIndex(([t]) => t >= at));
  const [[t0, v0], [t1, v1]] = [points[i - 1]!, points[i]!];
  return t1 === t0 ? v0 : v0 + ((at - t0) * (v1 - v0)) / (t1 - t0);
}

/** `file`: an .fcpxml, or the .fcpxmld bundle Final Cut Pro writes. */
export async function readFinishedTimeline(file: string): Promise<FinishedTimeline> {
  if (!existsSync(file)) throw new Error(`${file} does not exist.`);
  const path = statSync(file).isDirectory() ? join(file, "Info.fcpxml") : file;
  if (extname(path).toLowerCase() !== ".fcpxml" || !existsSync(path))
    throw new Error(`${file} is not FCPXML. Final Cut Pro: File > Export XML. DaVinci Resolve: File > Export > Timeline, type FCPXML.`);
  const nodes = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", parseAttributeValue: false }).parse(await readFile(path, "utf8")) as Node[];
  const root: El = { tag: "", attr: {}, children: nodes.flatMap(toEl) };

  const projects = all(root, "project");
  if (projects.length !== 1) throw new Error(`${file} holds ${projects.length} timelines${projects.length ? ` (${projects.map((p) => p.attr.name).join(", ")})` : ""}; export just the finished one.`);
  const spine = all(projects[0]!, "spine")[0];
  if (!spine) throw new Error(`${file} has an empty timeline.`);

  const assets = new Map(
    all(root, "asset").map((a) => {
      // Before FCPXML 1.9 the path was on the asset itself.
      const src = a.children.find((c) => c.tag === "media-rep")?.attr.src ?? a.attr.src ?? "";
      return [a.attr.id!, { path: src.startsWith("file:") ? fileURLToPath(src) : src, start: seconds(a.attr.start), picture: a.attr.hasVideo === "1" }];
    }),
  );
  const clips: FinishedClip[] = [];
  const unread: FinishedTimeline["unread"] = [];

  /** `origin`: where the parent's time 0 lies on the timeline. */
  const walk = (e: El, origin: number, parentLane: number) => {
    if (e.attr.enabled === "0") return;
    const lane = parentLane + Number(e.attr.lane ?? 0);
    const asset = assets.get(e.attr.ref ?? "");
    const at = origin + seconds(e.attr.offset);
    const duration = seconds(e.attr.duration);
    if (e.tag === "spine") return e.children.forEach((c) => walk(c, at, lane));
    if (e.tag === "audition") return e.children.slice(0, 1).forEach((c) => walk(c, origin, lane)); // The pick comes first.
    if (!["asset-clip", "clip", "video", "gap", "title", "ref-clip", "mc-clip", "sync-clip"].includes(e.tag)) return;
    const start = seconds(e.attr.start, asset?.start ?? 0);
    if (["ref-clip", "mc-clip", "sync-clip"].includes(e.tag)) unread.push({ name: e.attr.name ?? e.tag, duration });
    // What is in the file: the clip itself, or the video a <clip> holds, placed in the clip's time.
    const inner = e.tag === "clip" ? e.children.find((c) => c.tag === "video" && !c.attr.lane) : undefined;
    const media = inner ? assets.get(inner.attr.ref ?? "") : e.tag === "clip" ? undefined : asset;
    if (media?.picture && e.attr.srcEnable !== "audio") {
      const inFile = (t: number) => retimed(e, t) - (inner ? seconds(inner.attr.offset) - seconds(inner.attr.start, media.start) : 0) - media.start;
      const [a, b] = [inFile(start), inFile(start + duration)];
      // Played backwards: the same stretch of the file.
      const volume = parseFloat(e.children.find((c) => c.tag === "adjust-volume")?.attr.amount ?? "0");
      clips.push({ path: media.path, start: Math.min(a, b), end: Math.max(a, b), at, duration, lane, ...((e.attr.srcEnable === "video" || volume <= -96) && { silent: true }) });
    }
    // Connected clips are placed in their parent's time, which is `start` where the parent begins.
    if (e.tag !== "sync-clip") for (const c of e.children) if (c.attr.lane) walk(c, at - start, lane);
  };
  spine.children.forEach((c) => walk(c, 0, 0));
  return { name: projects[0]!.attr.name ?? basename(file, extname(file)), clips: clips.sort((a, b) => a.at - b.at || a.lane - b.lane), unread };
}
