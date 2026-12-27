import { releaseLock, takeLock } from "../plan/save.ts";
import { randomUUID } from "node:crypto";
import { existsSync, utimesSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { COMPARE_DIR, ComparisonSchema, type Comparison } from "../compare/schema.ts";
import { lessonsPath, rejectLinkedOutput } from "../paths.ts";
import { CUT_PLAN_FILE, readCutPlan } from "../plan/index.ts";
import type { CutPlan } from "../plan/schema.ts";
import { manifestDir, readManifest } from "../scan.ts";

/**
 * Lessons: rules the user agreed to after finishing a film, given to the AI director on the next one of its kind.
 * Nothing is learned on its own: the director proposes from what the user changed, the user says yes, and each later
 * film counts whether the shots chosen by a lesson stayed.
 *
 * Read for this: vibe-edit (paytonbilodeau, MIT: confirmed rules in a file outside the project; but no limit, no check
 * that a rule helps, and one film's rule applies to every kind) and Scarlet (Forward-Future, MIT: a one-sentence rule
 * that cites its evidence, declined ones not offered again). Neither is used directly: both sit in an app of their own.
 */
/** Active lessons of one kind of film: more than a director keeps in mind, and old ones then have to go. */
export const MAX_LESSONS = 20;
/** From one footage folder: what stands out, not a list of every fix. */
export const MAX_PER_PROJECT = 3;
/** Shots a lesson must have chosen before its record says anything. */
const ENOUGH_SHOTS = 5;

const Rule = z.string().trim().min(8).max(280);
const Tally = z.strictObject({ planned: z.number().int(), kept: z.number().int() });

export const LessonSchema = z.strictObject({
  id: z.string().regex(/^L\d+$/),
  /** "montage", or the preset of a cut of what is said: a lesson counts for that kind of film only. */
  kind: z.string(),
  rule: Rule,
  /** What the user changed that it comes from. */
  because: z.string(),
  clipIds: z.array(z.string()).min(1),
  /** The work folder of the film it comes from. */
  project: z.string(),
  /** The user's yes, in their words. */
  agreed: z.string(),
  addedAt: z.string(),
  retiredAt: z.string().optional(),
  /** Per finished film (`siftcut compare`): the shots it chose, and all other shots of that cut, that stayed. */
  films: z.array(z.strictObject({ film: z.string(), chosen: Tally, others: Tally })),
});
export type Lesson = z.infer<typeof LessonSchema>;

const LessonsFileSchema = z.strictObject({
  schema: z.literal("siftcut.lessons"),
  version: z.literal(1),
  lessons: z.array(LessonSchema),
  /** Rules the user said no to, so they are not proposed again. */
  declined: z.array(z.strictObject({ kind: z.string(), rule: Rule, at: z.string() })),
});
export type LessonsFile = z.infer<typeof LessonsFileSchema>;

export const LessonInputSchema = z.strictObject({
  add: z
    .array(z.strictObject({
      rule: Rule.describe("One sentence the next director can follow and check, general to this kind of film. No names of people, places or files."),
      because: z.string().trim().min(1).describe("What the user changed, and how often."),
      clipIds: z.array(z.string()).min(1).describe("The clips of the shots it comes from."),
      agreed: z.string().trim().min(1).describe("The user's yes to this rule, in their own words from this conversation. Without one, do not save it."),
    }))
    .default([]),
  retire: z.array(z.string()).default([]).describe("Ids of lessons the user no longer wants."),
  decline: z.array(Rule).default([]).describe("Proposed rules the user said no to, so they are not proposed again."),
});
export type LessonInput = z.infer<typeof LessonInputSchema>;

export async function readLessons(file = lessonsPath()): Promise<LessonsFile> {
  if (!existsSync(file)) return { schema: "siftcut.lessons", version: 1, lessons: [], declined: [] };
  try {
    return LessonsFileSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (e) {
    throw new Error(`${file} cannot be read (${(e as Error).message.slice(0, 200)}). Correct it, or move it away to start without lessons.`);
  }
}

/** lessons.json is one file for every project: two programs that read, change and write it at once would lose one
 * change without a word. A short wait instead of an error, since neither did anything wrong. */
/** Who holds the lock of a lessons file being changed in this program: asked just before the file is replaced. */
const holders = new Map<string, () => boolean>();

async function changing<T>(file: string, change: () => Promise<T>): Promise<T> {
  await mkdir(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  for (let tries = 0; ; tries++) {
    try {
      takeLock(lock);
      break;
    } catch (e) {
      // Anything else (no permission, a read-only disk) is said as it is: nobody is waiting to be waited for.
      if (!/Another save may be in progress/.test((e as Error).message)) throw e;
      if (tries >= 100) throw new Error(`${file} is being changed by another SiftCut program. Nothing was written. Try again in a moment.`, { cause: e });
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  // This change waits on the disk, so it can outlast the 30 s after which a lock counts as left by a program that
  // died. While this one lives it says so: the lock's time is renewed, and nobody takes it over and has an older
  // copy written over what they saved. A program that did die stops renewing, and its lock is taken over as before.
  // And should it lose the lock all the same (stopped for longer than that, then woken), it finds out before it
  // writes: the lock carries its holder's name, and a writer that is no longer the holder writes nothing.
  const me = randomUUID();
  const owner = join(lock, "owner");
  try {
    writeFileSync(owner, me);
  } catch (e) {
    // The lock was taken a line ago: not left behind for the next thirty seconds because its name could not be written.
    releaseLock(lock);
    throw e;
  }
  const mine = () => {
    try {
      return readFileSync(owner, "utf8") === me;
    } catch {
      return false;
    }
  };
  holders.set(file, mine);
  const alive = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(lock, now, now);
    } catch {
      // gone: the change below fails or ends on its own
    }
  }, 5000);
  try {
    return await change();
  } finally {
    clearInterval(alive);
    holders.delete(file);
    // Another's lock is not this one's to remove.
    if (mine()) releaseLock(lock);
  }
}

async function write(file: string, data: LessonsFile) {
  await mkdir(dirname(file), { recursive: true });
  // Whole or not at all: this file is the user's, and nothing can make it again.
  rejectLinkedOutput(file);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(LessonsFileSchema.parse(data), null, 2)}\n`, { flag: "wx" });
    if (holders.get(file)?.() === false) throw new Error(`This change to ${file} took so long that another SiftCut program took over. Nothing was written, so what that program saved stays. Try again.`);
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export const kindOf = (plan: Pick<CutPlan, "kind" | "briefPresetId">): string => (plan.kind === "montage" ? "montage" : plan.briefPresetId);

/** How a lesson did: null before enough shots; `undone` when what it chose stayed less often than the other shots. */
export function lessonRecord(l: Pick<Lesson, "films">) {
  const sum = (of: "chosen" | "others") => l.films.reduce((a, f) => ({ planned: a.planned + f[of].planned, kept: a.kept + f[of].kept }), { planned: 0, kept: 0 });
  const [chosen, others] = [sum("chosen"), sum("others")];
  if (!chosen.planned) return null;
  const enough = chosen.planned >= ENOUGH_SHOTS && others.planned > 0;
  return { films: l.films.length, chosen, others, undone: enough && chosen.kept / chosen.planned < others.kept / others.planned };
}

/** What the director is given: the active lessons for one kind of film, each with its record. */
export async function lessonsFor(kind: string, file?: string) {
  const { lessons } = await readLessons(file);
  return lessons.filter((l) => l.kind === kind && !l.retiredAt).map((l) => ({ id: l.id, rule: l.rule, record: lessonRecord(l) }));
}

/** Ids that are no active lesson of this kind, as problems. */
export async function checkLessonIds(kind: string, used: { at: string; ids: readonly string[] }[], file?: string) {
  if (!used.some((u) => u.ids.length)) return [];
  const known = new Set((await lessonsFor(kind, file)).map((l) => l.id));
  return used.flatMap((u) => u.ids.filter((id) => !known.has(id)).map((id) => ({ at: u.at, message: `there is no active lesson ${id} for this kind of film (${kind})` })));
}

/** The lessons there are for this cut's kind of film, and the newest comparison with the finished film to learn from. */
export async function getLessons(manifestPath: string, file?: string) {
  const workDir = manifestDir(manifestPath);
  const kind = kindOf(await readCutPlan(join(workDir, CUT_PLAN_FILE)));
  const dir = join(workDir, COMPARE_DIR);
  const names = existsSync(dir) ? (await readdir(dir)).filter((n) => n.endsWith(".json")) : [];
  const dated = await Promise.all(names.map(async (n) => ({ path: join(dir, n), at: (await stat(join(dir, n))).mtimeMs })));
  const newest = dated.sort((a, b) => b.at - a.at)[0];
  const c = newest ? ComparisonSchema.parse(JSON.parse(await readFile(newest.path, "utf8"))) : null;
  return {
    kind,
    lessons: await lessonsFor(kind, file),
    declined: (await readLessons(file)).declined.filter((d) => d.kind === kind).map((d) => d.rule),
    changes: c && {
      film: basename(c.finished), retention: c.retention, moved: c.moved, unread: c.unread.length,
      changed: c.shots.filter((s) => s.outcome !== "same").map(({ replacedBy, file: _file, ...s }) => ({ ...s, ...(replacedBy !== undefined && { inItsPlace: c.added[replacedBy] }) })),
      added: c.added,
    },
  };
}

/** Saves what the user agreed to. With problems, nothing is written. */
export async function saveLessons(manifestPath: string, raw: z.input<typeof LessonInputSchema>, file = lessonsPath()) {
  const input = LessonInputSchema.parse(raw);
  const workDir = manifestDir(manifestPath);
  const kind = kindOf(await readCutPlan(join(workDir, CUT_PLAN_FILE)));
  const clips = new Set((await readManifest(manifestPath)).clips.map((c) => c.id));
  return changing(file, async () => {
  const data = await readLessons(file);
  const problems: { at: string; message: string }[] = [];
  const now = new Date().toISOString();
  const project = basename(workDir) === ".siftcut" ? basename(dirname(workDir)) : basename(workDir);
  const same = (a: string, b: string) => a.toLowerCase().replace(/[\s\p{P}]+/gu, "") === b.toLowerCase().replace(/[\s\p{P}]+/gu, "");

  retireIn(data, input.retire, now).forEach((id) => problems.push({ at: "retire", message: `there is no active lesson ${id}` }));
  const active = () => data.lessons.filter((l) => l.kind === kind && !l.retiredAt);
  input.add.forEach((a, i) => {
    const at = `add[${i}]`;
    const unknown = a.clipIds.filter((id) => !clips.has(id));
    if (unknown.length) problems.push({ at, message: `no clip ${unknown.join(", ")}` });
    const twin = active().find((l) => same(l.rule, a.rule));
    if (twin) problems.push({ at, message: `${twin.id} already says this` });
    if (active().filter((l) => l.project === project).length >= MAX_PER_PROJECT) problems.push({ at, message: `one film gives at most ${MAX_PER_PROJECT} lessons: keep the ones that matter most` });
    if (active().length >= MAX_LESSONS) problems.push({ at, message: `there are ${MAX_LESSONS} lessons for ${kind} already: ask the user which to retire` });
    const id = `L${Math.max(0, ...data.lessons.map((l) => Number(l.id.slice(1)))) + 1}`;
    data.lessons.push({ id, kind, ...a, project, addedAt: now, films: [] });
    // Agreed to after all.
    data.declined = data.declined.filter((d) => !(d.kind === kind && same(d.rule, a.rule)));
  });
  for (const rule of input.decline) if (!data.declined.some((d) => d.kind === kind && same(d.rule, rule))) data.declined.push({ kind, rule, at: now });
  if (problems.length) return { problems, saved: false, file, lessons: [] };
  await write(file, data);
  return { problems, saved: true, file, lessons: await lessonsFor(kind, file) };
  });
}

/** Marks lessons retired; returns the ids that are no active lesson. */
function retireIn(data: LessonsFile, ids: readonly string[], now: string): string[] {
  return ids.filter((id) => {
    const l = data.lessons.find((x) => x.id === id && !x.retiredAt);
    if (l) l.retiredAt = now;
    return !l;
  });
}

/** `siftcut lessons --retire`: the user's own hand, without a footage folder. */
export async function retireLessons(ids: readonly string[], file = lessonsPath()): Promise<void> {
  await changing(file, async () => {
    const data = await readLessons(file);
    const unknown = retireIn(data, ids, new Date().toISOString());
    if (unknown.length) throw new Error(`There is no active lesson ${unknown.join(", ")}.`);
    await write(file, data);
  });
}

/** After `siftcut compare`: how many shots each lesson chose stayed in the film. The same film again replaces its count. */
export async function recordLessons(c: Pick<Comparison, "finished" | "lessons">, file = lessonsPath()): Promise<void> {
  if (!c.lessons?.length) return;
  const lessons = c.lessons;
  await changing(file, async () => {
    const data = await readLessons(file);
    for (const { id, chosen, others } of lessons) {
      const l = data.lessons.find((x) => x.id === id);
      if (l) l.films = [...l.films.filter((f) => f.film !== c.finished), { film: c.finished, chosen, others }];
    }
    await write(file, data);
  });
}
