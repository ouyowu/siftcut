/**
 * The check before a cut is written out as a timeline: is every picked piece bound to something real — a file that is
 * there, a valid range, a reason someone wrote, a beat or a pause its cut lands on, its place in the episode's outline?
 * Three answers, the same as the exit code of `siftcut export` / `check` / `plan --check` / `montage`:
 *
 *   0  pass     every piece is bound; the timeline is the cut.
 *   2  draft    it can be written, but the listed gaps are still open. Nothing is made up to close them.
 *   1  invalid  the plan cannot be laid out: nothing is written but this report.
 *
 * The validator (plan/validate.ts) already knows most of it; this sorts its findings into the three answers and adds
 * what needs the disk and the song's beats. The habit of a gate with a machine-readable report before rendering is from
 * code-driven edit pipelines (lemo-opuscar's checks by script, video-use's render → look → fix loop); the rules are
 * SiftCut's own.
 */
import { existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { Clip } from "../manifest/schema.ts";
import { MUSIC_FILE, readPlaylist } from "../music/index.ts";
import { CUT_PLAN_FILE, checkCutPlan, type CutPlan, type PlanContext, type PlanProblem } from "../plan/index.ts";
import { manifestDir } from "../scan.ts";

export const PREFLIGHT_FILE = "preflight.json";

/** Worth a warning, but the timeline still plays what the plan says: bookkeeping, and half sentences (cut at a pause). */
export const WARN_ONLY: ReadonlySet<PlanProblem["code"]> = new Set(["partial_sentence", "wrong_total", "unaccounted", "kept_and_dropped", "missing_alternatives"]);

/**
 * A cut meant for the beat may sit this far from it in the plan's seconds: a frame at 23.976 fps plus the plan's
 * rounding to milliseconds. The delivery check measures the laid-out timeline to the frame afterwards.
 */
export const LANDING_SEC = 0.06;
/**
 * A montage shorter than asked for by more than a tenth, and by more than its longest slot (5 s: a cut ends on a beat,
 * so it is always a little short), is reported: SiftCut cut it short rather than fill it with repeats.
 */
const SHORT_BY = (target: number) => Math.max(target / 10, 5);
/** A reason that only holds the place of one. */
const PLACEHOLDER = /^(todo|tbd|fixme|placeholder|n\/?a|none|reason|x+|\?+|-+|\.+|待补|待定|待填|占位|理由|无)$/i;

const ItemSchema = z.object({
  code: z.string(),
  /** Where in the plan, e.g. "segments[3]". */
  at: z.string(),
  message: z.string(),
});
export type PreflightItem = z.infer<typeof ItemSchema>;

export const PreflightSchema = z.object({
  schema: z.literal("siftcut.preflight"),
  version: z.literal(1),
  /** The plan file's name. */
  plan: z.string(),
  status: z.enum(["pass", "draft", "invalid"]),
  exitCode: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  checked: z.object({ segments: z.number(), cutaways: z.number(), clips: z.number(), songs: z.number(), beatCuts: z.number() }),
  /** Segments marked for a human to look at: not a gap, a to-do list (decisions.md, "To review"). */
  toReview: z.number(),
  /** Why the plan cannot be laid out. */
  invalid: z.array(ItemSchema),
  /** What is still open in a plan that can be. */
  gaps: z.array(ItemSchema),
});
export type PreflightReport = z.infer<typeof PreflightSchema>;

export interface PreflightInput {
  planName: string;
  plan: CutPlan;
  /** The validator's findings for this plan. */
  problems: readonly PlanProblem[];
  ctx: Pick<PlanContext, "manifest">;
  /** The file a clip is played from (its proxy, else the original). */
  pathOf: (clip: Clip) => string;
  /** Beat times of a song in music.json, in seconds; undefined when it is not there. */
  beatsOf: (file: string) => readonly number[] | undefined;
  exists?: (path: string) => boolean;
}

const report = (plan: string, checked: PreflightReport["checked"], toReview: number, invalid: PreflightItem[], gaps: PreflightItem[]): PreflightReport => {
  const status = invalid.length ? "invalid" : gaps.length ? "draft" : "pass";
  return { schema: "siftcut.preflight", version: 1, plan, status, exitCode: status === "pass" ? 0 : status === "draft" ? 2 : 1, checked, toReview, invalid, gaps };
};

/** A plan that could not be read at all (not JSON, not a cut plan, no manifest). */
export const unreadable = (planName: string, error: unknown): PreflightReport =>
  report(planName, { segments: 0, cutaways: 0, clips: 0, songs: 0, beatCuts: 0 }, 0, [{ code: "unreadable", at: planName, message: error instanceof Error ? error.message : String(error) }], []);

/**
 * The cuts meant for a beat, in the plan's seconds, each with its distance from its song's nearest beat (null when the
 * song has no beats in music.json). The same cuts the delivery check measures on the timeline: every cut of a montage,
 * the cuts under a talking cut's teaser song (not a bed, with a gainDb), never the cut where a song begins.
 */
export function beatLandings(plan: Pick<CutPlan, "segments" | "music" | "kind">, beatsOf: PreflightInput["beatsOf"]): { segment: number; song: number; offSec: number | null }[] {
  const songs = (plan.music ?? []).map((s, song) => ({ s, song })).filter(({ s }) => plan.kind === "montage" || s.gainDb === undefined);
  const total = plan.segments.reduce((sum, s) => sum + s.end - s.start, 0);
  const out: { segment: number; song: number; offSec: number | null }[] = [];
  let at = 0;
  plan.segments.forEach((seg, segment) => {
    const cut = at;
    at += seg.end - seg.start;
    if (segment === 0 || (plan.music ?? []).some((s) => Math.abs(s.at - cut) < 0.0015)) return;
    const found = songs.find(({ s }) => cut > s.at && cut <= s.at + (s.length ?? total - s.at) + 0.0015);
    if (!found) return;
    const beats = beatsOf(found.s.file);
    const inSong = found.s.start + cut - found.s.at;
    out.push({ segment, song: found.song, offSec: beats?.length ? Math.min(...beats.map((b) => Math.abs(b - inSong))) : null });
  });
  return out;
}

/** Sorts what is known about a plan into invalid / gaps. Reads nothing but `exists`. */
export function preflight(i: PreflightInput): PreflightReport {
  const { plan } = i;
  const exists = i.exists ?? existsSync;
  const invalid: PreflightItem[] = [];
  const gaps: PreflightItem[] = [];
  for (const p of i.problems) (WARN_ONLY.has(p.code) ? gaps : invalid).push({ code: p.code, at: p.at, message: p.message });
  if (!plan.segments.length) invalid.push({ code: "empty", at: "segments", message: "the plan keeps nothing: there is no cut to export" });

  // Every file the cut plays from must be there.
  const clips = new Map(i.ctx.manifest.clips.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const source = (clipId: string, at: string) => {
    const clip = clips.get(clipId);
    if (!clip || seen.has(clipId)) return;
    seen.add(clipId);
    const path = i.pathOf(clip);
    if (!exists(path)) invalid.push({ code: "missing_source", at, message: `${path} is missing. If the footage moved, run \`siftcut scan\` again.` });
  };
  plan.segments.forEach((s, k) => source(s.clipId, `segments[${k}]`));
  (plan.cutaways ?? []).forEach((c, k) => source(c.clipId, `cutaways[${k}]`));
  (plan.music ?? []).forEach((s, k) => {
    if (!exists(s.file)) invalid.push({ code: "missing_song", at: `music[${k}]`, message: `The song ${s.file} is missing. No new timeline written. Restore the file or update its path in the cut plan before exporting.` });
  });
  for (const kind of ["place", "emphasis", "reaction"] as const) {
    const path = plan.titleSounds?.[kind];
    if (path && !exists(path)) invalid.push({ code: "missing_sound", at: `titleSounds.${kind}`, message: `the title sound ${path} is missing.` });
  }

  // A reason is why the piece is there; a word that holds its place is not one.
  const reasons: [string, { reason: string }[]][] = [["segments", plan.segments], ["dropped", plan.dropped], ["cutaways", plan.cutaways ?? []], ["titles", plan.titles ?? []], ["zooms", plan.zooms ?? []]];
  for (const [name, list] of reasons)
    list.forEach((x, k) => {
      if (PLACEHOLDER.test(x.reason.trim())) gaps.push({ code: "placeholder_reason", at: `${name}[${k}]`, message: `the reason is "${x.reason.trim()}": say why it is there` });
    });

  // Cuts meant for the beat land on one, or there are beats to land on.
  const landings = beatLandings(plan, i.beatsOf);
  for (const song of new Set(landings.filter((l) => l.offSec === null).map((l) => l.song)))
    gaps.push({ code: "no_beats", at: `music[${song}]`, message: `${basename(plan.music![song]!.file)} has no beats in ${MUSIC_FILE}, so the cuts over it cannot be checked against them. Run \`siftcut music\` with it.` });
  for (const l of landings)
    if (l.offSec !== null && l.offSec > LANDING_SEC) gaps.push({ code: "off_beat", at: `segments[${l.segment}]`, message: `its cut is ${Math.round(l.offSec * 1000)} ms from the nearest beat of ${basename(plan.music![l.song]!.file)}` });

  // A montage SiftCut cut short rather than fill with repeats: the missing length is footage to add, not to fake.
  if (plan.kind === "montage" && plan.targetDurationSec && plan.targetDurationSec - plan.totalDurationSec > SHORT_BY(plan.targetDurationSec))
    gaps.push({ code: "short_of_target", at: "totalDurationSec", message: `${plan.totalDurationSec.toFixed(1)} s of the ${plan.targetDurationSec} s asked for: the footage shown once fills no more. Add footage, or ask for this length.` });

  const checked = { segments: plan.segments.length, cutaways: plan.cutaways?.length ?? 0, clips: seen.size, songs: plan.music?.length ?? 0, beatCuts: landings.length };
  return report(i.planName, checked, plan.segments.filter((s) => s.review).length, invalid, gaps);
}

export interface PreflightResult {
  report: PreflightReport;
  /** False when the manifest or the plan is not there at all: then there is no project to write an answer into, and
   * nothing may be written (the message says "Files unchanged"; a mistyped folder name must not leave an export/). */
  writable: boolean;
  /** Absent when the plan could not be read. */
  checked?: Awaited<ReturnType<typeof checkCutPlan>>;
}

/** Reads a plan (default: the cut_plan.json next to the manifest) and everything it is checked against. */
export async function preflightCutPlan(manifestPath: string, planPath?: string): Promise<PreflightResult> {
  const workDir = manifestDir(manifestPath);
  const planName = basename(planPath ?? CUT_PLAN_FILE);
  let checked: Awaited<ReturnType<typeof checkCutPlan>>;
  try {
    checked = await checkCutPlan(manifestPath, planPath);
  } catch (e) {
    const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
    return { report: unreadable(planName, e), writable: isFile(manifestPath) && isFile(planPath ?? join(workDir, CUT_PLAN_FILE)) };
  }
  const musicPath = join(workDir, MUSIC_FILE);
  const playlist = checked.plan.music?.length && existsSync(musicPath) ? await readPlaylist(musicPath) : [];
  return {
    checked,
    writable: true,
    report: preflight({
      planName,
      plan: checked.plan,
      problems: checked.problems,
      ctx: checked.context,
      pathOf: (clip) => (clip.proxy ? join(workDir, clip.proxy.file) : clip.file),
      beatsOf: (file) => playlist.find((m) => m.file === file)?.beats.map((b) => b.time),
    }),
  };
}

export async function writePreflight(dir: string, r: PreflightReport): Promise<string> {
  const file = join(dir, PREFLIGHT_FILE);
  await writeFile(file, `${JSON.stringify(r, null, 2)}\n`);
  return file;
}

/** What stops the export, as the error says it. */
export const invalidMessage = (r: PreflightReport) =>
  `${r.plan} cannot be exported (check it with \`siftcut plan --check\`):\n${r.invalid.map((p) => `  ${p.at}: ${p.message}`).join("\n")}`;

/** The decisions.md section. */
export function preflightSection(r: PreflightReport): string[] {
  const c = r.checked;
  const head = { pass: "**Pass** (exit code 0): every piece is bound.", draft: `**Draft** (exit code 2): ${r.gaps.length} ${r.gaps.length === 1 ? "gap is" : "gaps are"} open. Nothing was made up to close them.`, invalid: "**Invalid** (exit code 1)." }[r.status];
  return [
    "## Preflight",
    "",
    `${head} Checked before the timelines were written: ${c.segments} segments from ${c.clips} files${c.cutaways ? `, ${c.cutaways} cutaways` : ""}${c.songs ? `, ${c.songs} ${c.songs === 1 ? "song" : "songs"}, ${c.beatCuts} cuts meant for the beat` : ""}: each file is there, each range is in its clip, each has a reason, and each cut lands where the plan's rules put it. The same as \`${PREFLIGHT_FILE}\`.`,
    "",
    ...(r.gaps.length ? ["| Where | Gap |", "|---|---|", ...r.gaps.map((g) => `| ${g.at} | ${g.message.replace(/\|/g, "\\|")} \`${g.code}\` |`), ""] : []),
  ];
}
