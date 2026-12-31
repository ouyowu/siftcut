import { existsSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { rejectLinkedOutput } from "../paths.ts";
import { mediaPath } from "../export/index.ts";
import type { Manifest } from "../manifest/schema.ts";
import { CUT_PLAN_FILE, readCutPlan } from "../plan/index.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { compareCut } from "./compare.ts";
import { readFinishedTimeline } from "./read.ts";
import { COMPARE_DIR, ComparisonSchema, type ComparedShot, type Comparison } from "./schema.ts";

export * from "./schema.ts";
export { compareCut, type Used } from "./compare.ts";
export { readFinishedTimeline, type FinishedClip, type FinishedTimeline } from "./read.ts";

/** Which clip of the folder a file is: by its real path (editors follow links), else by its name when only one has it. */
function clipFinder(manifest: Manifest, workDir: string): (path: string) => string | null {
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p).normalize("NFC").toLowerCase();
  const name = (p: string) => basename(p).normalize("NFC").toLowerCase();
  const byPath = new Map<string, string>();
  const byName = new Map<string, Set<string>>();
  for (const c of manifest.clips)
    for (const p of new Set([c.file, mediaPath(c, workDir)])) {
      byPath.set(real(p), c.id);
      byName.set(name(p), (byName.get(name(p)) ?? new Set()).add(c.id));
    }
  return (p) => {
    const same = byName.get(name(p));
    return byPath.get(real(p)) ?? (same?.size === 1 ? [...same][0]! : null);
  };
}

export interface CompareResult {
  comparison: Comparison;
  files: string[];
}

/**
 * `siftcut compare`: the rough cut against the film the editor made of it (FCPXML from Final Cut Pro or DaVinci
 * Resolve): how much of what SiftCut chose stayed, what went, and what stands in its place. Changes neither.
 */
export async function compareWithFinished(manifestPath: string, finishedPath: string, o: { planPath?: string } = {}): Promise<CompareResult> {
  const workDir = manifestDir(manifestPath);
  const planPath = o.planPath ?? join(workDir, CUT_PLAN_FILE);
  const manifest = await readManifest(manifestPath);
  const plan = await readCutPlan(planPath);
  const film = await readFinishedTimeline(finishedPath);
  const find = clipFinder(manifest, workDir);
  // The titles SiftCut itself put on V3 (`<kind>-<text>.mov`, export/titles.ts) are not the editor's additions.
  const ownTitle = (p: string) => plan.titles?.some((t) => basename(p).toLowerCase().startsWith(t.kind + "-")) && /\.mov$/i.test(p);
  const used = film.clips.map((c) => ({ ...c, clipId: find(c.path) })).filter((c) => c.clipId || !ownTitle(c.path));
  if (!used.some((u) => u.clipId)) throw new Error(`No clip of ${finishedPath} is in ${manifest.footageDir}. Is it the film made from this footage folder?`);
  const { shots, added, moved } = compareCut(plan, manifest, used);

  const share = (kind: ComparedShot["kind"]) => {
    const of = shots.filter((s) => s.kind === kind);
    const kept = of.filter((s) => !["gone", "other part"].includes(s.outcome));
    const sum = (xs: number[]) => Math.round(xs.reduce((a, x) => a + x, 0) * 10) / 10;
    return of.length ? { planned: of.length, kept: kept.length, plannedSec: sum(of.map((s) => s.end - s.start)), keptSec: sum(kept.map((s) => s.keptSec)) } : undefined;
  };
  const stayed = (of: ComparedShot[]) => ({ planned: of.length, kept: of.filter((s) => !["gone", "other part"].includes(s.outcome)).length });
  const lessons = [...new Set(shots.flatMap((s) => s.lessons ?? []))].map((id) => ({
    id, chosen: stayed(shots.filter((s) => s.lessons?.includes(id))), others: stayed(shots.filter((s) => !s.lessons?.includes(id))),
  }));
  const comparison = ComparisonSchema.parse({
    schema: "siftcut.comparison", version: 1, createdAt: new Date().toISOString(), plan: resolve(planPath), finished: resolve(finishedPath),
    retention: { line: share("line"), shot: share("shot"), broll: share("broll") },
    moved, shots, added, unread: film.unread, ...(lessons.length && { lessons }),
  });
  const dir = join(workDir, COMPARE_DIR);
  const stem = join(dir, basename(finishedPath, extname(finishedPath)));
  for (const path of [dir, `${stem}.json`, `${stem}.md`]) rejectLinkedOutput(path);
  await mkdir(dir, { recursive: true });
  await writeFile(`${stem}.json`, `${JSON.stringify(comparison, null, 2)}\n`);
  await writeFile(`${stem}.md`, report(comparison));
  return { comparison, files: [`${stem}.md`, `${stem}.json`] };
}

const KINDS = { line: "Lines", shot: "Shots", broll: "B-roll" } as const;
const KINDS_ZH = { line: "对白", shot: "镜头", broll: "B-roll" } as const;

/** One line per kind: "Shots: 41 of 53 stayed (77 %); 98.2 of 153.1 s". */
export const retentionLines = (c: Comparison, lang: "en" | "zh" = "en"): string[] =>
  (["shot", "line", "broll"] as const).flatMap((k) => {
    const r = c.retention[k];
    if (r && lang === "zh") return [`${KINDS_ZH[k]}：${r.planned} 段留下 ${r.kept} 段（${Math.round((100 * r.kept) / r.planned)}%）；${r.plannedSec} 秒里留下 ${r.keptSec} 秒`];
    return r ? [`${KINDS[k]}: ${r.kept} of ${r.planned} stayed (${Math.round((100 * r.kept) / r.planned)} %); ${r.keptSec} of ${r.plannedSec} s`] : [];
  });

function report(c: Comparison): string {
  const t = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  const where = (s: { file: string; start: number; end: number }) => `${s.file} ${t(s.start)}–${t(s.end)}`;
  const count = (o: ComparedShot["outcome"]) => c.shots.filter((s) => s.outcome === o).length;
  const went = c.shots.filter((s) => s.outcome === "gone" || s.outcome === "other part");
  const swapped = new Set(c.shots.flatMap((s) => (s.replacedBy === undefined ? [] : [s.replacedBy])));
  const why = (a: Comparison["added"][number]) => (a.clipId === null ? "not from this footage folder" : a.leftOutBecause ? `SiftCut had left it out: ${a.leftOutBecause}` : "another part of a clip the cut uses, or lines it left out");
  const rest = c.added.filter((_, k) => !swapped.has(k));
  return [
    "# Rough cut against the finished film",
    "",
    `- Rough cut: ${c.plan}`,
    `- Finished: ${c.finished}`,
    "",
    "## What stayed",
    "",
    ...retentionLines(c).map((l) => `- ${l}`),
    `- Of those: ${count("same")} as they were, ${count("shorter")} shortened, ${count("longer")} made longer, ${count("slipped")} moved within their clip; ${c.moved} stand elsewhere in the order`,
    ...(c.unread.length ? ["", `**Not read:** ${c.unread.length} compound, multicam or synced clips (${c.unread.map((u) => `${u.name}, ${u.duration.toFixed(1)} s`).join("; ")}). What is inside them counts as gone, so the numbers above are too low: break them apart and export again.`] : []),
    "",
    ...(c.lessons?.length ? ["## Lessons", "", ...c.lessons.map((l) => `- ${l.id}: ${l.chosen.kept} of the ${l.chosen.planned} shots it chose stayed; of the others ${l.others.kept} of ${l.others.planned}`), ""] : []),
    "## What went",
    "",
    ...(went.length
      ? went.map((s) => {
          const by = s.replacedBy === undefined ? null : c.added[s.replacedBy]!;
          return `- ${where(s)}${s.outcome === "other part" ? " (the film uses another part of this clip)" : ""}. Chosen because: ${s.reason}${by ? `\n  - In its place: ${where(by)} (${why(by)})` : ""}`;
        })
      : ["Nothing."]),
    "",
    "## What you added",
    "",
    ...(rest.length ? rest.map((a) => `- ${t(a.at)}: ${where(a)} (${why(a)})`) : ["Nothing more."]),
    "",
    "\"In its place\" is a guess from the order: what came and what went between the same two shots that stayed.",
    "",
  ].join("\n");
}
