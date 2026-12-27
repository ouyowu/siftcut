import { expect, it } from "vitest";
import { buildCutPlan, validateCutPlan, type CutPlan } from "../src/plan/index.ts";
import { CutPlanSchema } from "../src/plan/schema.ts";
import { replaceInPlan } from "../src/director/montage.ts";
import { applyEdit, reviewModel } from "../src/review/index.ts";
import { setup, type S } from "./helpers/plan-input.ts";

// Editing a cut in the review page, as a property. Random cuts and random runs of edits (leave out, keep, move, a
// shot replaced where it stands as the AI director does), from fixed seeds; after EVERY step the plan, saved and read
// back, is compared with a model of a few lines that knows nothing of the code: a list of names, some marked out.
//   leave out x     mark x out                      keep x        unmark it
//   move x after y  take x out of the list, put it in again right after y (first, if no y)
//   replace x       nothing: it is the same piece, showing other footage
// The cut is the names not marked out, in the list's order. A chapter belongs to a name and shows at the first name
// at or after it that is in the cut. A dissolve belongs to a name and is on it whenever it fits there.
const random = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const disk = (p: CutPlan) => CutPlanSchema.parse(JSON.parse(JSON.stringify(p)));
const DISSOLVE = { type: "dissolve" as const, sec: 0.4 };
type Ctx = ReturnType<typeof setup>;

/** A montage of 6 to 12 pieces: some from one clip, some the very same stretch twice, some at the head or tail of their clip (no footage there for a dissolve), chapters with names that repeat. Each piece's `reason` is its name. */
function montage(rnd: () => number) {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const n = 6 + Math.floor(rnd() * 7);
  const clips = "abcdefgh".slice(0, Math.min(n, 3 + Math.floor(rnd() * 5))).split("");
  const used = new Map<string, number>();
  const pieces = Array.from({ length: n }, (_, i) => {
    const clipId = i < clips.length ? clips[i]! : pick(clips);
    const k = used.get(clipId) ?? 0;
    used.set(clipId, k + 1);
    const start = k > 0 && rnd() < 0.25 ? 0 : (3 * k) % 12;
    return { clipId, start, end: start + 2, sentenceIds: [], alternatives: [], reason: `P${i}`, confidence: 1, takeRank: null, review: false, muted: true as const, ...(i > 0 && rnd() < 0.35 && { transition: DISSOLVE }) };
  });
  const ctx = setup(Object.fromEntries(clips.map((id) => [id, { durationSec: 11 }])));
  for (const c of ctx.manifest.clips) Object.assign(c, { video: { width: 1920, height: 1080 } });
  const starts = [...new Set([0, ...Array.from({ length: Math.floor(rnd() * 4) }, () => Math.floor(rnd() * n))])].sort((a, b) => a - b);
  const plan = CutPlanSchema.parse({ ...buildCutPlan(ctx).plan, kind: "montage", segments: pieces, totalDurationSec: 2 * n, dropped: [], ...(rnd() < 0.8 && { chapters: starts.map((segment) => ({ segment, title: pick(["Morning", "Beach", "Morning", "Night"]) })) }) });
  for (const p of validateCutPlan(plan, ctx)) { const at = /^segments\[(\d+)\]\.transition$/.exec(p.at)?.[1]; if (at) delete plan.segments[Number(at)]!.transition; }
  expect(validateCutPlan(plan, ctx)).toEqual([]);
  return { plan, ctx };
}

interface Line { name: string; out?: string; chapter?: string; dissolve?: true }
/** A piece's name: its reason, as it was given, or as replace_shots writes it. */
const nameOf = (s: { reason: string }) => s.reason.replace(/^Chosen by the director: /, "");

/** What the plan must be, by the model. Every way they differ is named. */
function compare(plan: CutPlan, ctx: Ctx, model: Line[], at: string) {
  expect(validateCutPlan(plan, ctx), at).toEqual([]);
  const cut = model.filter((l) => !l.out);
  expect(plan.segments.map(nameOf), `${at}: the order`).toEqual(cut.map((l) => l.name));
  // Chapters: each at the first name in the cut at or after its own; two at one piece, the later one.
  const shows = new Map<string, string>();
  model.forEach((l, n) => { const then = l.chapter === undefined ? undefined : model.slice(n).find((x) => !x.out); if (then) shows.set(then.name, l.chapter!); });
  expect((plan.chapters ?? []).map((c) => [nameOf(plan.segments[c.segment]!), c.title]), `${at}: the chapters`).toEqual(cut.filter((l) => shows.has(l.name)).map((l) => [l.name, shows.get(l.name)]));
  // Dissolves: on its piece, or held back for it, never both, never lost; held back only where it does not fit.
  const table = plan.places?.table ?? [];
  plan.segments.forEach((s, n) => {
    const line = table.filter((p) => !p.out)[n];
    const owns = model.find((l) => l.name === nameOf(s))!.dissolve;
    expect(Number(!!s.transition) + Number(!!line?.dissolve), `${at}: the dissolve of ${nameOf(s)}`).toBe(owns ? 1 : 0);
    if (line?.dissolve && n > 0) {
      const tried = disk({ ...plan, segments: plan.segments.map((x, i) => (i === n ? { ...x, transition: line.dissolve } : x)) });
      expect(validateCutPlan(tried, ctx).some((p) => p.at === `segments[${n}].transition`), `${at}: ${s.reason}'s dissolve is held back though it fits`).toBe(true);
    }
  });
  // What is left out: the very pieces, each with its own reason, in the list and on the table.
  const out = model.filter((l) => l.out);
  const listed = reviewModel(plan, ctx).items.filter((i) => i.state === "drop" && i.id !== undefined);
  expect(table.filter((p) => p.out).map((p) => [nameOf(p.out!.piece), p.out!.reason]), `${at}: left out, on the table`).toEqual(out.map((l) => [l.name, l.out]));
  expect(listed.map((i) => i.reason).sort(), `${at}: left out, in the list`).toEqual(out.map((l) => l.out!).sort());
  expect(plan.dropped.flatMap((d) => d.was ?? []).map(nameOf).sort(), `${at}: left out, in dropped`).toEqual(out.map((l) => l.name).sort());
}

// What the runs reached, counted: a test that compares nothing passes too.
const reached = { steps: 0, out: 0, keep: 0, move: 0, replace: 0, held: 0, movedWhileOut: 0, chapterMoved: 0, twins: 0 };
it.each([1, 101, 201, 301])("montage: after every step of a random run of edits the cut is what the model says (100 cuts from seed %i)", (from) => {
  for (let seed = from; seed < from + 100; seed++) {
    const rnd = random(seed);
    const { plan, ctx } = montage(rnd);
    const model: Line[] = plan.segments.map((s, n) => ({ name: nameOf(s), ...(s.transition && { dissolve: true as const }), ...(plan.chapters?.some((c) => c.segment === n) && { chapter: plan.chapters.find((c) => c.segment === n)!.title }) }));
    let p = plan;
    const log: string[] = [];
    const line = (name: string, out: boolean) => reviewModel(p, ctx).items.find((i) => (i.state === "drop") === out && (out ? nameOf(p.places!.table.find((x) => x.id === i.id)?.out?.piece ?? { reason: "" }) === name : nameOf(i) === name))!;
    compare(p, ctx, model, `seed ${seed}, before`);
    if (new Set(plan.segments.map((s) => `${s.clipId} ${s.start}`)).size < plan.segments.length) reached.twins++;
    for (let step = 0; step < 14; step++) {
      const cut = model.filter((l) => !l.out), out = model.filter((l) => l.out);
      const roll = rnd();
      if (roll < 0.3 && cut.length > 2) {
        const x = cut[Math.floor(rnd() * cut.length)]!;
        x.out = rnd() < 0.5 ? `no ${x.name}` : "Left out in review.";
        log.push(`out ${x.name}`);
        reached.out++;
        p = disk(applyEdit(p, ctx, { op: "drop", key: line(x.name, false).key, ...(x.out !== "Left out in review." && { reason: x.out }) }));
      } else if (roll < 0.55 && out.length) {
        const x = out[Math.floor(rnd() * out.length)]!;
        log.push(`keep ${x.name}`);
        reached.keep++;
        p = disk(applyEdit(p, ctx, { op: "keep", key: line(x.name, true).key }));
        delete x.out;
      } else if (roll < 0.85 && cut.length > 2) {
        const x = cut[Math.floor(rnd() * cut.length)]!;
        const y = rnd() < 0.2 ? null : cut.filter((l) => l !== x)[Math.floor(rnd() * (cut.length - 1))]!;
        log.push(`move ${x.name} after ${y?.name ?? "nothing"}`);
        reached.move++;
        if (out.length) reached.movedWhileOut++;
        if (x.chapter !== undefined) reached.chapterMoved++;
        p = disk(applyEdit(p, ctx, { op: "move", key: line(x.name, false).key, after: y && line(y.name, false).key }));
        model.splice(model.indexOf(x), 1);
        model.splice(y ? model.indexOf(y) + 1 : 0, 0, x);
      } else if (cut.length) {
        // The AI director's replace_shots, the real one: other footage where a piece stands. Nothing changes for
        // the model: the same piece, the same chapter, the same dissolve (held back if the new footage leaves it no room).
        const x = cut[Math.floor(rnd() * cut.length)]!;
        const n = p.segments.findIndex((s) => nameOf(s) === x.name);
        const start = [4, 5, 6, 7][Math.floor(rnd() * 4)]!;
        const r = replaceInPlan(p, ctx, [{ index: n, clipId: p.segments[n]!.clipId, start, reason: x.name }]);
        if (!r.plan) continue;
        log.push(`replace ${x.name}`);
        reached.replace++;
        p = disk(r.plan);
      } else continue;
      compare(p, ctx, model, `seed ${seed}, after: ${log.join("; ")}`);
      reached.steps++;
      if (p.places?.table.some((x) => x.dissolve)) reached.held++;
    }
    // And everything brought back: all of it in the cut, nothing left out, no dissolve still held where it fits.
    for (const x of model.filter((l) => l.out)) { p = disk(applyEdit(p, ctx, { op: "keep", key: line(x.name, true).key })); delete x.out; }
    compare(p, ctx, model, `seed ${seed}, all back after: ${log.join("; ")}`);
    expect(p.dropped, `seed ${seed}`).toEqual([]);
  }
}, 120_000);

it("montage: the runs did reach what they are for", () => {
  // Thousands of steps compared; hundreds of each kind of edit; moves while pieces were left out (where a number for
  // a place went wrong); chapters whose own piece was moved; dissolves held back; cuts with the same stretch twice.
  expect(reached.steps).toBeGreaterThan(3000);
  for (const k of ["out", "keep", "move", "replace", "movedWhileOut"] as const) expect(reached[k], k).toBeGreaterThan(300);
  for (const k of ["held", "chapterMoved", "twins"] as const) expect(reached[k], k).toBeGreaterThan(30);
});

// Spoken lines, by the same model: a list of lines, some marked out. A line left out by hand keeps its place on the
// list; kept again it is where it was in the cut (0.1.8 put it where it was recorded), with its chapter. A line is
// one or two segments (a long pause inside) that go about together; its chapter is at the first.
function spoken(rnd: () => number) {
  const clips = "abcd".slice(0, 2 + Math.floor(rnd() * 3)).split("");
  const specs = Object.fromEntries(clips.map((id, c) => {
    const n = 2 + Math.floor(rnd() * 3);
    const sentences: S[] = Array.from({ length: n }, (_, k) => {
      const start = 1 + k * 6;
      // Some lines have a long pause inside: such a line is two segments that go about together.
      const pause = rnd() < 0.3;
      return [`Line ${c} ${k} says something of its own here.`, start, start + (pause ? 5 : 2), false, pause ? [[start + 1.5, start + 3.5]] : []];
    });
    return [id, { sentences }];
  }));
  const ctx = setup(specs, { keepFillers: true, dropRetakes: false });
  const plan = disk(buildCutPlan(ctx).plan);
  expect(validateCutPlan(plan, ctx)).toEqual([]);
  return { plan, ctx };
}
let spokenSteps = 0;
const linesOf = (p: CutPlan) => p.segments.map((s) => `${s.clipId}#${s.sentenceIds.join("+")}`).filter((k, n, all) => k !== all[n - 1]);

it.each([5001, 5101])("spoken lines: after every step the lines are in the order the model says, chapters with their lines (100 cuts from seed %i)", (from) => {
  for (let seed = from; seed < from + 100; seed++) {
    const rnd = random(seed);
    const { plan, ctx } = spoken(rnd);
    const recorded = linesOf(plan);
    if (recorded.length < 3) continue;
    const model: { name: string; out?: true; chapter?: string }[] = recorded.map((name) => ({ name }));
    model[0]!.chapter = "Start";
    const later = model[Math.floor(rnd() * model.length)]!;
    if (later !== model[0]) later.chapter = "Later";
    const start = (p: CutPlan, key: string) => p.segments.findIndex((s) => `${s.clipId}#${s.sentenceIds.join("+")}` === key);
    let p = disk({ ...plan, chapters: model.filter((l) => l.chapter).map((l) => ({ segment: start(plan, l.name), title: l.chapter! })).sort((a, b) => a.segment - b.segment) });
    const log: string[] = [];
    for (let step = 0; step < 12; step++) {
      const cut = model.filter((l) => !l.out), out = model.filter((l) => l.out), roll = rnd();
      if (roll < 0.3 && cut.length > 2) {
        const x = cut[Math.floor(rnd() * cut.length)]!;
        log.push(`out ${x.name}`);
        p = disk(applyEdit(p, ctx, { op: "drop", key: x.name }));
        x.out = true;
      } else if (roll < 0.55 && out.length) {
        const x = out[Math.floor(rnd() * out.length)]!;
        log.push(`keep ${x.name}`);
        p = disk(applyEdit(p, ctx, { op: "keep", key: x.name }));
        delete x.out;
      } else if (cut.length > 2) {
        const x = cut[Math.floor(rnd() * cut.length)]!;
        const y = rnd() < 0.2 ? null : cut.filter((l) => l !== x)[Math.floor(rnd() * (cut.length - 1))]!;
        log.push(`move ${x.name} after ${y?.name ?? "nothing"}`);
        p = disk(applyEdit(p, ctx, { op: "move", key: x.name, after: y && y.name }));
        model.splice(model.indexOf(x), 1);
        model.splice(y ? model.indexOf(y) + 1 : 0, 0, x);
      } else continue;
      spokenSteps++;
      const where = `seed ${seed}, after: ${log.join("; ")}`;
      const now = model.filter((l) => !l.out);
      expect(validateCutPlan(p, ctx).filter((q) => q.code !== "missing_alternatives"), where).toEqual([]);
      expect(linesOf(p), `${where}: the order`).toEqual(now.map((l) => l.name));
      // A chapter shows at the first line in the cut at or after its own; two at one line, the later one.
      const shows = new Map<string, string>();
      model.forEach((l, n) => { const then = l.chapter === undefined ? undefined : model.slice(n).find((x) => !x.out); if (then) shows.set(then.name, l.chapter!); });
      expect((p.chapters ?? []).map((c) => [`${p.segments[c.segment]!.clipId}#${p.segments[c.segment]!.sentenceIds.join("+")}`, c.title]), `${where}: the chapters`).toEqual(now.filter((l) => shows.has(l.name)).map((l) => [l.name, shows.get(l.name)]));
      // A chapter is at the first segment of its line, not in the middle of it.
      for (const c of p.chapters ?? []) expect(c.segment === 0 || linesOf({ ...p, segments: p.segments.slice(c.segment - 1, c.segment + 1) } as CutPlan).length === 2, where).toBe(true);
      // What a human left out has its line on the table, and only that.
      expect((p.places?.table ?? []).filter((x) => x.out).map((x) => `${x.out!.piece.clipId}#${x.out!.piece.sentenceIds.join("+")}`), `${where}: left out`).toEqual(model.filter((l) => l.out).map((l) => l.name));
    }
  }
}, 120_000);

it("spoken lines: the runs did reach what they are for", () => expect(spokenSteps).toBeGreaterThan(1500));

it("leaves out the one that was asked for when the same stretch plays twice", () => {
  const ctx = setup({ a: { durationSec: 60 }, b: { durationSec: 60 } });
  const piece = (clipId: string, reason: string) => ({ clipId, start: 2, end: 4, sentenceIds: [], alternatives: [], reason, confidence: 1, takeRank: null, review: false, muted: true as const });
  const plan = CutPlanSchema.parse({ ...buildCutPlan(ctx).plan, kind: "montage", segments: [piece("a", "opening"), piece("b", "middle"), piece("a", "the opening shot again")], totalDurationSec: 6, dropped: [] });
  const second = reviewModel(plan, ctx).items.filter((i) => i.clipId === "a")[1]!;
  expect(second.reason).toBe("the opening shot again");
  const out = applyEdit(plan, ctx, { op: "drop", key: second.key });
  // Before: the first of the two went.
  expect(out.segments.map((s) => s.reason)).toEqual(["opening", "middle"]);
});
