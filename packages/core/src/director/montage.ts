import { existsSync } from "node:fs";
import { savePlan } from "../plan/save.ts";
import { join } from "node:path";
import { CONTENT_FILE, labelName, readContent, type Content } from "../content/index.ts";
import { checkLessonIds, lessonsFor } from "../lessons/index.ts";
import { buildContactSheet, spread } from "../media/vision.ts";
import { doubtedTurns, montageShots } from "../montage/index.ts";
import { probeColor } from "../color/detect.ts";
import { CUT_PLAN_FILE, loadContext, readCutPlan, sortClips } from "../plan/index.ts";
import { CutPlanSchema, type CutPlan } from "../plan/schema.ts";
import type { Manifest } from "../manifest/schema.ts";
import { validateCutPlan, type PlanContext } from "../plan/validate.ts";
import { readPlaces, settleDissolves, writePlaces } from "../review/places.ts";
import { manifestDir, readManifest } from "../scan.ts";
import { resolveToolPaths, type ToolPaths } from "../tools.ts";

/**
 * The AI director's second pass over a montage (local tags pick candidates, the director looks
 * at them). The rules cut the montage to the beats; the director sees every shot of it at once on contact sheets, with
 * the unused shots as candidates, and swaps weak ones. A replacement keeps its slot's length, so the cut stays on the
 * beat.
 */
export const MONTAGE_SHEET_DIR = "montage";
const PER_SHEET = 40;
const COLUMNS = 8;
/** Candidate sheets are laid out as the catalog's: 3 candidates a row, 8 rows, three pictures each. */
const CANDIDATES_PER_SHEET = 24;
const PICTURES = 3;
const TILE = { width: 240, height: 134 };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

async function montagePlan(manifestPath: string): Promise<CutPlan> {
  const path = join(manifestDir(manifestPath), CUT_PLAN_FILE);
  if (!existsSync(path)) throw new Error("No cut_plan.json yet: make a montage first (make_montage, or `siftcut montage`).");
  const plan = await readCutPlan(path);
  if (plan.kind !== "montage") throw new Error("cut_plan.json is a cut of what is said, not a montage: use get_cut and edit_cut for it.");
  return plan;
}

const nearest = <T extends { time: number }>(frames: T[], time: number) =>
  frames.reduce<T | undefined>((a, f) => (!a || Math.abs(f.time - time) < Math.abs(a.time - time) ? f : a), undefined);

const readTags = async (workDir: string) => (existsSync(join(workDir, CONTENT_FILE)) ? readContent(join(workDir, CONTENT_FILE)) : null);

/**
 * The usable shots not in the cut, in recording order, the doubtful ones last. Without those too short for any slot:
 * 190 of 351 in a real folder were the odd second beside a swing of the camera.
 */
async function unusedShots(plan: CutPlan, manifest: Manifest, content: Content | null, tools: ToolPaths) {
  const shortest = Math.min(...plan.segments.map((s) => s.end - s.start));
  const turned = await doubtedTurns(manifest.clips, async (file) => (await probeColor(file, tools)).camera);
  const pictured = manifest.clips.filter((c) => c.scenes.some((s) => s.frames.length));
  const shots = montageShots(content, sortClips(pictured, "time").clips, turned)
    .filter((c) => c.end - c.start >= shortest - 0.001 && !plan.segments.some((s) => s.clipId === c.clipId && s.start < c.end && c.start < s.end));
  return [...shots.filter((c) => !c.flagged), ...shots.filter((c) => c.flagged)];
}

/**
 * One contact sheet of the candidates, with what is known of each. The director chooses by the picture: by score alone,
 * two recordings of a drone's goggles (0.98, readouts all over the picture) came before the good beach shots.
 */
export async function getCandidates(manifestPath: string, sheet: number, o: { tools?: Partial<ToolPaths>; lang?: "en" | "zh" } = {}) {
  const workDir = manifestDir(manifestPath);
  const manifest = await readManifest(manifestPath);
  const tools = resolveToolPaths(o.tools);
  const all = await unusedShots(await montagePlan(manifestPath), manifest, await readTags(workDir), tools);
  const sheets = Math.ceil(all.length / CANDIDATES_PER_SHEET);
  const page = all.slice((sheet - 1) * CANDIDATES_PER_SHEET, sheet * CANDIDATES_PER_SHEET);
  if (!page.length) throw new Error(`There are ${sheets} sheets of candidates.`);
  const images: string[] = [];
  const candidates = page.map((c, i) => {
    const frames = manifest.clips.find((x) => x.id === c.clipId)!.scenes.flatMap((s) => s.frames);
    const inside = spread(frames.filter((f) => f.time >= c.start && f.time <= c.end), PICTURES);
    // A piece between two thumbnails shows the clip's nearest one; its time tells.
    const shown = inside.length ? inside : [nearest(frames, (c.start + c.end) / 2)!];
    for (let k = 0; k < PICTURES; k++) images.push(join(workDir, shown[Math.min(k, shown.length - 1)]!.file));
    return {
      tile: i + 1, clipId: c.clipId, start: c.start, end: c.end, pictures: shown.map((f) => f.time), score: c.score,
      framing: c.framing && labelName(c.framing, o.lang), tag: c.tag && labelName(c.tag, o.lang), ...(c.flagged && { doubt: c.flagged }),
    };
  });
  const dir = join(workDir, MONTAGE_SHEET_DIR);
  const path = join(dir, `candidates-${sheet}.jpg`);
  // A folder of its own: clients ask for several sheets at once.
  await buildContactSheet(images, path, 3 * PICTURES, join(dir, `.candidates-${sheet}`), tools, TILE);
  return { sheet, sheets, candidates, path };
}

/**
 * The montage shot by shot, in cut order, with what the local model sees in each; how many sheets of unused shots there
 * are (getCandidates); and contact sheets of the cut, PER_SHEET tiles each, left to right, top to bottom, one tile per shot.
 */
export async function getMontage(manifestPath: string, o: { tools?: Partial<ToolPaths>; lang?: "en" | "zh" } = {}) {
  const workDir = manifestDir(manifestPath);
  const plan = await montagePlan(manifestPath);
  const manifest = await readManifest(manifestPath);
  const content = await readTags(workDir);
  const name = (id: string | null | undefined) => (id ? labelName(id, o.lang) : null);
  let at = 0;
  const shots = plan.segments.map((s, index) => {
    const f = nearest(content?.clips.find((c) => c.clipId === s.clipId)?.frames ?? [], (s.start + s.end) / 2);
    const shot = {
      index, clipId: s.clipId, start: s.start, end: s.end, cutAt: r3(at), sec: r3(s.end - s.start),
      framing: name(f?.framing.id), tags: f?.tags.map((t) => name(t.id)) ?? [],
      reason: s.reason, ...(s.transition && { dissolveIn: s.transition.sec }), thumb: f ? join(workDir, f.file) : null,
    };
    at += s.end - s.start;
    return shot;
  });
  const tools = resolveToolPaths(o.tools);
  const unused = (await unusedShots(plan, manifest, content, tools)).length;

  const dir = join(workDir, MONTAGE_SHEET_DIR);
  const sheets: { path: string; shots: [number, number] }[] = [];
  const tiles = shots.filter((s) => s.thumb);
  for (let i = 0; i < tiles.length; i += PER_SHEET) {
    const page = tiles.slice(i, i + PER_SHEET);
    const path = join(dir, `sheet-${sheets.length + 1}.jpg`);
    await buildContactSheet(page.map((s) => s.thumb!), path, COLUMNS, join(dir, ".tiles"), tools, TILE);
    sheets.push({ path, shots: [page[0]!.index, page.at(-1)!.index] });
  }
  return {
    totalDurationSec: plan.totalDurationSec,
    aspect: plan.params.aspect,
    /** What the user agreed to after earlier montages (`siftcut lessons`). */
    lessons: await lessonsFor("montage"),
    songs: plan.music?.map((m) => ({ file: m.file, bpm: m.bpm, at: m.at, length: m.length ?? null })) ?? [],
    chapters: plan.chapters ?? [],
    shots: shots.map(({ thumb, ...s }) => s),
    candidates: unused,
    candidateSheets: Math.ceil(unused / CANDIDATES_PER_SHEET),
    sheets,
    untiled: shots.filter((s) => !s.thumb).map((s) => s.index),
  };
}

export interface ShotChange {
  /** The shot's index in the cut (get_montage). */
  index: number;
  clipId: string;
  /** Seconds in the clip where the new shot starts; it lasts as long as the slot. */
  start: number;
  reason: string;
  /** Ids of the lessons it follows. */
  lessons?: string[];
}

/**
 * Puts another shot in a slot of the montage, as long as the slot, and saves cut_plan.json (unless `checkOnly`). A
 * dissolve that the new shot has no footage for becomes a hard cut. All changes apply, or none.
 */
export async function replaceShots(manifestPath: string, changes: ShotChange[], o: { checkOnly?: boolean } = {}) {
  const original = await montagePlan(manifestPath);
  const ctx = await loadContext(manifestPath);
  const unknown: { at: string; message: string }[] = await checkLessonIds("montage", changes.map((c, i) => ({ at: `changes[${i}].lessons`, ids: c.lessons ?? [] })));
  const { plan, problems, notes } = replaceInPlan(original, ctx, changes, unknown);
  if (problems.length || !plan) return { problems, notes, saved: false };
  if (!o.checkOnly) await savePlan(join(manifestDir(manifestPath), CUT_PLAN_FILE), plan, { editing: original });
  return { problems: [], notes, saved: !o.checkOnly, plan };
}

/**
 * Other footage where shots stand: the plan with the changes, or what is wrong with them. The table of places
 * (review/places.ts) is kept in step: a slot is the same piece showing other footage, so a chapter that begins at it,
 * and the shots review left out around it, stay where they are; a dissolve the new footage leaves no room for is
 * held back for its piece, and one held before is given back if it fits now.
 */
export function replaceInPlan(original: CutPlan, ctx: PlanContext, changes: ShotChange[], problems: { at: string; message: string }[] = []): { plan?: CutPlan; problems: { at: string; message: string }[]; notes: string[] } {
  const plan = structuredClone(original);
  const notes: string[] = [];
  const recorded = new Map(ctx.manifest.clips.map((c, n) => [c.id, n]));
  // Read before the shots change: its lines in the cut are the slots, in order.
  const table = readPlaces(original, (id) => recorded.get(id) ?? Number.MAX_SAFE_INTEGER);
  changes.forEach((c, i) => {
    const seg = plan.segments[c.index];
    const clip = ctx.manifest.clips.find((x) => x.id === c.clipId);
    if (!seg) return problems.push({ at: `changes[${i}]`, message: `there is no shot ${c.index}; the cut has ${plan.segments.length}` });
    if (!clip?.video) return problems.push({ at: `changes[${i}]`, message: `${c.clipId} is not a clip with picture` });
    const d = seg.end - seg.start;
    if (c.start + d > clip.durationSec + 0.001)
      return problems.push({ at: `changes[${i}]`, message: `${c.clipId} is ${clip.durationSec} s long: a ${r3(d)} s shot must start by ${r3(clip.durationSec - d)} s` });
    const { frameX, fit, lessons: _old, ...rest } = seg;
    if (frameX !== undefined || fit) notes.push(`shot ${c.index}: the ${plan.params.aspect} frame sits in the middle of the new shot; move it in the editor if the subject is off-centre.`);
    plan.segments[c.index] = { ...rest, clipId: c.clipId, start: r3(c.start), end: r3(c.start + d), reason: `Chosen by the director: ${c.reason.trim()}`, confidence: 0.8, ...(c.lessons?.length && { lessons: c.lessons }) };
  });
  if (problems.length) return { problems, notes };
  // The table follows the slots (what `dropped` remembers of shots left out and the chapters are written from it).
  // A plan that never had one, and needs none now, is left without: 0.1.8 can still open it.
  const before = JSON.stringify(original.places);
  writePlaces(plan, table);
  // Dissolves the new shots have no footage for become hard cuts, and are held for when there is.
  for (const n of settleDissolves(plan, table, (p) => validateCutPlan(p, ctx).flatMap((q) => /^segments\[(\d+)\]\.transition$/.exec(q.at)?.[1] ?? []).map(Number)))
    notes.push(`shot ${n}: no footage for the dissolve into it, so it is a hard cut now; it has its dissolve again when there is.`);
  writePlaces(plan, table);
  if (before === undefined && !table.some((l) => l.out || l.dissolve || l.chapter !== undefined)) delete plan.places;
  // Every clip is either in the cut or dropped, once.
  const inCut = new Set(plan.segments.map((s) => s.clipId));
  // (Not the shots of it that were left out in review, `was`: those are remembered while other shots of the clip play.)
  plan.dropped = plan.dropped.filter((d) => d.was?.length || !inCut.has(d.clipId));
  for (const c of ctx.manifest.clips)
    if (!inCut.has(c.id) && !plan.dropped.some((d) => d.clipId === c.id)) plan.dropped.push({ clipId: c.id, sentenceIds: [], reason: "Replaced by the director." });
  plan.totalDurationSec = r3(plan.segments.reduce((s, x) => s + x.end - x.start, 0));
  const left = validateCutPlan(plan, ctx).map((p) => ({ at: p.at, message: p.message }));
  if (left.length) return { problems: left, notes };
  return { plan: CutPlanSchema.parse(plan), problems: [], notes };
}
