import { expect, it } from "vitest";
import { buildCutPlan, validateCutPlan, type CutPlan } from "../src/plan/index.ts";
import { CutPlanSchema } from "../src/plan/schema.ts";
import { applyEdit, reviewModel } from "../src/review/index.ts";
import { setup } from "./helpers/plan-input.ts";

// Found on real footage (a 150 s montage of 51 shots): what the cases with three shots did not show.
const ctx = setup(Object.fromEntries("abcdef".split("").map((id) => [id, { durationSec: 10 }])));
const cut = (order: string) => {
  const segments = [...order].map((clipId, i) => ({ clipId, start: i + 1, end: i + 3, sentenceIds: [], alternatives: [], reason: "Harbour", confidence: 1, takeRank: null, review: false, muted: true as const }));
  const plan = CutPlanSchema.parse({ ...buildCutPlan(ctx).plan, kind: "montage", segments, totalDurationSec: 2 * segments.length, dropped: [] });
  expect(validateCutPlan(plan, ctx)).toEqual([]);
  return plan;
};
const disk = (p: CutPlan) => CutPlanSchema.parse(JSON.parse(JSON.stringify(p)));
const change = (p: CutPlan, op: "keep" | "drop", clipId: string) => {
  const line = reviewModel(p, ctx).items.find((i) => i.clipId === clipId && (op === "drop") === (i.state !== "drop"))!;
  const next = disk(applyEdit(p, ctx, { op, key: line.key }));
  expect(validateCutPlan(next, ctx)).toEqual([]);
  return next;
};
const ids = (p: CutPlan) => p.segments.map((s) => s.clipId).join("");

it("gives the second shot its dissolve back when the first shot is kept again", () => {
  const p = cut("fabcde");
  p.segments[1]!.transition = { type: "dissolve", sec: 0.4 };
  expect(validateCutPlan(p, ctx)).toEqual([]);
  const out = change(p, "drop", "f");
  // First now, it has nothing to dissolve from.
  expect(out.segments[0]).toMatchObject({ clipId: "a" });
  expect(out.segments[0]!.transition).toBeUndefined();
  const back = change(out, "keep", "f");
  expect(back.segments).toEqual(p.segments);
  expect(back.dropped).toEqual(p.dropped);
});

it.each([
  ["two shots apart, kept again in the order they went", "b", "e", "b", "e"],
  ["two shots apart, the later one kept again first", "b", "e", "e", "b"],
  ["two shots next to each other, in order", "c", "d", "c", "d"],
  ["two shots next to each other, the later one first", "c", "d", "d", "c"],
  ["the first two shots", "f", "a", "a", "f"],
  ["the last two shots", "d", "e", "d", "e"],
])("puts %s back where they were", (_what, out1, out2, in1, in2) => {
  // A cut order that is not the manifest's (a to f), so nothing comes right by the list's order alone.
  const p = cut("fabcde");
  const back = [in1, in2].reduce((q, id) => change(q, "keep", id), [out1, out2].reduce((q, id) => change(q, "drop", id), p));
  expect(ids(back)).toBe(ids(p));
  expect(back.segments).toEqual(p.segments);
  expect(back.dropped).toEqual([]);
});

it("keeps a chapter at the shot it began at when that shot and the next both went and came back", () => {
  const p = cut("fabcde");
  p.chapters = [{ segment: 0, title: "Day 1" }, { segment: 2, title: "Day 2" }];
  p.segments[1]!.transition = { type: "dissolve", sec: 0.4 };
  p.segments[3]!.transition = { type: "dissolve", sec: 0.4 };
  expect(validateCutPlan(p, ctx)).toEqual([]);
  for (const [out1, out2, in1, in2] of [["b", "c", "b", "c"], ["b", "c", "c", "b"], ["f", "a", "f", "a"], ["f", "a", "a", "f"]]) {
    const back = [in1!, in2!].reduce((q, id) => change(q, "keep", id), [out1!, out2!].reduce((q, id) => change(q, "drop", id), p));
    expect.soft(back.chapters, `${out1}${out2} out, ${in1}${in2} back`).toEqual(p.chapters);
    expect.soft(back.segments, `${out1}${out2} out, ${in1}${in2} back`).toEqual(p.segments);
  }
});

it("opens a cut that 0.1.8 saved with a shot left out: its own range in the list, and kept again as it was", () => {
  // What 0.1.8 wrote: the piece as it played, no place, no rank.
  const p = cut("fabcde");
  const [gone] = p.segments.splice(2, 1);
  p.dropped = [{ clipId: gone!.clipId, sentenceIds: [], reason: "Left out in review.", was: [gone!] }];
  p.totalDurationSec -= 2;
  expect(validateCutPlan(disk(p), ctx)).toEqual([]);
  const line = reviewModel(p, ctx).items.find((i) => i.state === "drop")!;
  expect(line.parts).toEqual([{ start: gone!.start, end: gone!.end }]);
  const back = disk(applyEdit(p, ctx, { op: "keep", key: line.key }));
  expect(validateCutPlan(back, ctx)).toEqual([]);
  expect(back.segments.find((s) => s.clipId === gone!.clipId)).toEqual(gone);
  expect(back.dropped).toEqual([]);
  // No place was written down, so it goes where the list shows it: after the piece recorded before it (a).
  expect(ids(back)).toBe("fabcde");
});



it("still brings a shot back after another program changed the cut meanwhile (the AI director replacing a shot)", () => {
  const p = cut("fabcde");
  const out = change(p, "drop", "b");
  expect(out.places?.table.map((p) => (p.out ? "-" : "") + p.clipId).join(" ")).toBe("f a -b c d e");
  // What replace_shots and edit_cut do: other segments, the rest of the plan carried over, `places` with it, stale.
  const replaced = disk({ ...out, segments: out.segments.map((s) => (s.clipId === "d" ? { ...s, start: 6, end: 8, reason: "A better moment." } : s)) });
  expect(validateCutPlan(replaced, ctx)).toEqual([]);
  const back = change(replaced, "keep", "b");
  // b is between a and c again, the director's shot of d is kept, and the ranks are for the pieces as they are now.
  expect(ids(back)).toBe("fabcde");
  expect(back.segments.find((s) => s.clipId === "d")).toMatchObject({ start: 6, end: 8, reason: "A better moment." });
  expect(back.places?.table.map((p) => (p.out ? "-" : "") + p.clipId).join(" ")).toBe("f a b c d e");
  expect(back.dropped).toEqual([]);
  // And from here on it is as any cut: out and back, in any order.
  const again = ["b", "d"].reduce((q, id) => change(q, "keep", id), ["d", "b"].reduce((q, id) => change(q, "drop", id), back));
  expect(again.segments).toEqual(back.segments);
  // The cut reordered by another program (not through the review page): what was left out before comes back by its neighbours.
  const reordered = disk({ ...out, segments: [out.segments[4]!, ...out.segments.slice(0, 4)] });
  expect(validateCutPlan(reordered, ctx)).toEqual([]);
  expect(ids(change(reordered, "keep", "b"))).toBe("efabcd");
});

it("says a cut with fields it does not know has those, and what that may mean, not that the file is damaged", async () => {
  // What an older version meets when this one has written `places`: a field it does not know. The same from here on.
  const { readCutPlan } = await import("../src/plan/index.ts");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "siftcut-newer-"));
  try {
    const file = join(dir, "cut_plan.json");
    await writeFile(file, JSON.stringify({ ...cut("fabcde"), somethingNewer: { a: 1 }, dropped: [{ clipId: "a", sentenceIds: ["s1"], reason: "x", laterField: true }] }));
    const said = await readCutPlan(file).then(() => "", (e: Error) => e.message);
    expect(said).toMatch(/fields this version of SiftCut does not know: /);
    expect(said).toMatch(/"somethingNewer"/);
    expect(said).toMatch(/"laterField"/);
    expect(said).toMatch(/check the spelling/);
    expect(said).toMatch(/a newer SiftCut may have written it: update/);
    expect(said).toMatch(/File unchanged/);
    expect(said).not.toMatch(/Repair the fields|restore a backup/);
    // A file that is wrong in another way as well is still said to be invalid, field by field.
    await writeFile(file, JSON.stringify({ ...cut("fabcde"), somethingNewer: 1, totalDurationSec: "long" }));
    await expect(readCutPlan(file)).rejects.toThrow(/is not a valid cut plan[\s\S]*totalDurationSec/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// SC-19. The three cases the rules did not say, as ruled on 2026-12-27.
it("hides a chapter while every line of it is left out, and shows it again when one comes back", () => {
  const p = cut("fabcde");
  p.chapters = [{ segment: 0, title: "Day 1" }, { segment: 2, title: "Day 2" }, { segment: 4, title: "Day 3" }];
  expect(validateCutPlan(p, ctx)).toEqual([]);
  // Day 2 is b and c. Both out: it has nothing to show at; Day 3 is not called Day 2, and Day 2 is not lost.
  const none = ["b", "c"].reduce((q, id) => change(q, "drop", id), p);
  expect(none.chapters).toEqual([{ segment: 0, title: "Day 1" }, { segment: 2, title: "Day 3" }]);
  const one = change(none, "keep", "c");
  expect(one.chapters).toEqual([{ segment: 0, title: "Day 1" }, { segment: 2, title: "Day 2" }, { segment: 3, title: "Day 3" }]);
  expect(change(one, "keep", "b").chapters).toEqual(p.chapters);
});

it("puts a moved piece right after the piece it is moved after, before what is left out there", () => {
  const p = cut("fabcde");
  // b and c are out; e goes after a. On the table: f a e (b) (c) d. Back: f a e b c d.
  const moved = disk(applyEdit(["b", "c"].reduce((q, id) => change(q, "drop", id), p), ctx, { op: "move", key: "e#*", after: "a#*" }));
  expect(ids(moved)).toBe("faed");
  expect(ids(["c", "b"].reduce((q, id) => change(q, "keep", id), moved))).toBe("faebcd");
});

it("tells a line a human left out from one the rules did not choose: only the first has a place to come back to", () => {
  // Four lines; the second is not in the cut and `dropped` names it, as the rules (or the AI director) write it:
  // nobody left it out in the review page.
  const talk = setup({ a: { sentences: [["Welcome back to the channel everyone.", 1, 3], ["Now press the button on the side.", 5, 7], ["First, mount the camera on the tripod.", 9, 11], ["Then check that the lens is clean.", 13, 15]] } });
  const made = buildCutPlan(talk).plan;
  const plan = disk({ ...made, segments: made.segments.filter((s) => s.sentenceIds.join() !== "s2"), dropped: [...made.dropped, { clipId: "a", sentenceIds: ["s2"], reason: "Says the same as the next line." }], totalDurationSec: made.totalDurationSec - (made.segments.find((s) => s.sentenceIds.join() === "s2")!.end - made.segments.find((s) => s.sentenceIds.join() === "s2")!.start) });
  const lines = (q: CutPlan) => q.segments.map((s) => s.sentenceIds.join()).join(" ");
  const kept = lines(plan);
  const auto = reviewModel(plan, talk).items.find((i) => i.state === "drop")!;
  expect(auto.id).toBeUndefined();
  // A human moves the last line first, leaves it out, and keeps it again: it is first again, not where it was recorded.
  const last = reviewModel(plan, talk).items.filter((i) => i.state !== "drop").at(-1)!;
  const moved = disk(applyEdit(plan, talk, { op: "move", key: last.key, after: null }));
  const out = disk(applyEdit(moved, talk, { op: "drop", key: last.key }));
  expect(reviewModel(out, talk).items.find((i) => i.key === last.key)!.id).toBeDefined();
  // What the rules left out has no line on the table, and what the human left out has one.
  expect(out.places!.table.filter((x) => x.out).map((x) => x.out!.piece.sentenceIds.join())).toEqual([last.sentenceIds.join()]);
  const back = disk(applyEdit(out, talk, { op: "keep", key: last.key }));
  expect(lines(back)).toBe(lines(moved));
  expect(lines(back)).not.toBe(kept);
  expect(validateCutPlan(back, talk).filter((q) => q.code !== "missing_alternatives")).toEqual([]);
});

