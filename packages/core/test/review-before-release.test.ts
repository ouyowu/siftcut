import { expect, it } from "vitest";
import { replaceInPlan } from "../src/director/montage.ts";
import { buildCutPlan, validateCutPlan, type CutPlan } from "../src/plan/index.ts";
import { CutPlanSchema } from "../src/plan/schema.ts";
import { applyEdit, editPlanBatch, reviewModel } from "../src/review/index.ts";
import { rejectedSegments } from "../src/export/review.ts";
import { setup } from "./helpers/plan-input.ts";

// What the review before the release of 0.1.9 found (SC-17 v03, SC-22), each as it was reproduced.
const ctx = setup(Object.fromEntries([..."abcdef"].map((id) => [id, { durationSec: 10 }])));
// (replace_shots asks that a clip has a picture.)
for (const c of ctx.manifest.clips) Object.assign(c, { video: { width: 1920, height: 1080 } });
const disk = (p: CutPlan) => {
  const q = CutPlanSchema.parse(JSON.parse(JSON.stringify(p)));
  expect(validateCutPlan(q, ctx)).toEqual([]);
  return q;
};
const piece = (clipId: string, n: number, start = 1) => ({ clipId, start, end: start + 2, sentenceIds: [], alternatives: [], reason: `slot ${n}`, confidence: 1, takeRank: null, review: false, muted: true as const });
const cut = (order = "abcdef", more: Partial<CutPlan> = {}) => {
  const rest = [..."abcdef"].filter((id) => !order.includes(id) && !(more.dropped ?? []).some((d) => d.clipId === id));
  return disk({ ...buildCutPlan(ctx).plan, kind: "montage", segments: [...order].map((id, n) => piece(id, n)), totalDurationSec: order.length * 2, dropped: rest.map((clipId) => ({ clipId, sentenceIds: [], reason: "Not picked." })), ...more, ...(more.dropped && { dropped: [...more.dropped, ...rest.map((clipId) => ({ clipId, sentenceIds: [], reason: "Not picked." }))] }) });
};
const ids = (p: CutPlan) => p.segments.map((s) => s.clipId).join("");
const key = (p: CutPlan, clipId: string, out: boolean, n = 0) => reviewModel(p, ctx).items.filter((i) => i.clipId === clipId && (i.state === "drop") === out)[n]!.key;
const drop = (p: CutPlan, id: string, n = 0) => disk(applyEdit(p, ctx, { op: "drop", key: key(p, id, false, n) }));
const keep = (p: CutPlan, id: string, n = 0) => disk(applyEdit(p, ctx, { op: "keep", key: key(p, id, true, n) }));

it("exports a dropped stretch when another stretch of that clip remains in the cut", () => {
  const p = cut("a", { dropped: [{ clipId: "a", sentenceIds: [], reason: "Not needed.", was: [piece("a", 1, 5)] }] });
  expect(rejectedSegments(p, ctx).filter((r) => r.segment.clipId === "a").map((r) => [r.segment.start, r.segment.end])).toEqual([[5, 7]]);
});

it("P1-1: shots 0.1.8 left out of one gap come back in the order the list shows them, whichever went first", () => {
  // As 0.1.8 saved it: c left out first, then b; no table, no places. The list shows a, (b), (c), d.
  const old = cut("ad", { dropped: [{ clipId: "c", sentenceIds: [], reason: "Left out in review.", was: [piece("c", 2)] }, { clipId: "b", sentenceIds: [], reason: "Left out in review.", was: [piece("b", 1)] }] });
  expect(old.places).toBeUndefined();
  expect(reviewModel(old, ctx).items.filter((i) => "abcd".includes(i.clipId)).map((i) => i.clipId).join("")).toBe("abcd");
  expect(ids(keep(keep(old, "b"), "c")).slice(0, 4)).toBe("abcd");
  expect(ids(keep(keep(old, "c"), "b")).slice(0, 4)).toBe("abcd");
});

it("P1-2: after replace_shots a shot left out before comes back to its place, and the chapter is on its piece", () => {
  const p = drop({ ...cut("abcd"), chapters: [{ segment: 0, title: "Start" }, { segment: 1, title: "Pier" }] }, "b");
  expect(ids(p)).toBe("acd");
  // Slot 0 now shows c, slot 1 shows a: other footage where the pieces stand, not another order.
  const r = replaceInPlan(p, ctx, [{ index: 0, clipId: "c", start: 1, reason: "x" }, { index: 1, clipId: "a", start: 1, reason: "y" }]);
  expect(r.problems).toEqual([]);
  const replaced = disk(r.plan!);
  expect(ids(replaced)).toBe("cad");
  const back = keep(replaced, "b");
  expect(ids(back)).toBe("cbad");
  expect(back.chapters!.map((c) => [c.title, back.segments[c.segment]!.clipId])).toEqual([["Start", "c"], ["Pier", "b"]]);
});

it("P2-2: a dissolve that other footage leaves no room for is held back, and is back when there is room again", () => {
  const start = cut("abcd");
  start.segments[1]!.transition = { type: "dissolve", sec: 0.4 };
  const p = drop(disk(start), "d");
  // a now ends at the very end of its clip: nothing after it to dissolve from.
  const tight = replaceInPlan(p, ctx, [{ index: 0, clipId: "a", start: 8, reason: "x" }]);
  expect(tight.problems).toEqual([]);
  expect(tight.plan!.segments[1]!.transition).toBeUndefined();
  expect(tight.plan!.places!.table.find((l) => l.dissolve)?.dissolve).toEqual({ type: "dissolve", sec: 0.4 });
  expect(reviewModel(disk(tight.plan!), ctx).items[1]!.dissolveHeld).toBe(true);
  // Back to where it was: the dissolve is given back by the replacement itself, and is still there after the next edit.
  const roomy = replaceInPlan(disk(tight.plan!), ctx, [{ index: 0, clipId: "a", start: 1, reason: "z" }]);
  expect(roomy.plan!.segments[1]!.transition).toEqual({ type: "dissolve", sec: 0.4 });
  expect(keep(disk(roomy.plan!), "d").segments[1]!.transition).toEqual({ type: "dissolve", sec: 0.4 });
});

it("P1-5: a batch of edits means the lines as the list named them when the batch began", async () => {
  // Three shots of a: 1–3, 4–6, 7–9. get_cut names them a#*, a#*~2, a#*~3.
  const p = cut("bcd");
  p.segments = [piece("a", 0, 1), piece("a", 1, 4), ...p.segments, piece("a", 5, 7)];
  p.dropped = p.dropped.filter((d) => d.clipId !== "a");
  p.totalDurationSec = p.segments.length * 2;
  const plan = disk(p);
  const keys = reviewModel(plan, ctx).items.filter((i) => i.clipId === "a").map((i) => i.key);
  expect(keys).toEqual(["a#*", "a#*~2", "a#*~3"]);
  const next = await editPlanBatch(plan, ctx, "/nowhere", [{ op: "drop", key: "a#*" }, { op: "drop", key: "a#*~2" }]);
  // Before: after the first, "a#*~2" named the third, and the shot from 4 s stayed.
  expect(next.segments.filter((s) => s.clipId === "a").map((s) => s.start)).toEqual([7]);
  // A move names two lines; both are meant as they were named.
  const moved = await editPlanBatch(plan, ctx, "/nowhere", [{ op: "drop", key: "a#*" }, { op: "move", key: "a#*~3", after: "a#*~2" }]);
  expect(moved.segments.map((s) => `${s.clipId}${s.start}`).join(" ")).toBe("a4 a7 b1 c1 d1");
  // A key that names nothing says which edit it was in.
  await expect(editPlanBatch(plan, ctx, "/nowhere", [{ op: "drop", key: "a#*" }, { op: "drop", key: "nope" }])).rejects.toThrow(/edits\[1\]/);
});

it("P2-1: what a user changed by hand in a shot that is left out stays through the next edit, and comes back with it", () => {
  const out = drop(cut("abcd"), "b");
  // Only `dropped` is edited, as in a text editor; `places` is as it was.
  const edited = disk({ ...out, dropped: out.dropped.map((d) => (d.clipId === "b" ? { ...d, reason: "Too shaky, says the client.", was: [{ ...d.was![0]!, frameX: 0.25 }] } : d)) });
  const next = drop(edited, "d");
  const b = next.dropped.find((d) => d.clipId === "b")!;
  expect(b.reason).toBe("Too shaky, says the client.");
  expect(b.was![0]!.frameX).toBe(0.25);
  expect(reviewModel(next, ctx).items.find((i) => i.clipId === "b")!.reason).toBe("Too shaky, says the client.");
  expect(keep(next, "b").segments.find((s) => s.clipId === "b")!.frameX).toBe(0.25);
});

// SC-25 (P2-A): `badFootage` says the picture is unusable; the list of what was left out sorts by it.
it("P2-A: every field of a shot that is left out stays, whatever is done to another shot", () => {
  const out = drop(cut("abcd"), "b");
  const marked = disk({ ...out, dropped: out.dropped.map((d) => (d.clipId === "b" ? { ...d, badFootage: true } : d)) });
  const flag = (p: CutPlan) => p.dropped.find((d) => d.clipId === "b")!.badFootage;
  // Other footage where d stands (the AI director).
  const r = replaceInPlan(marked, ctx, [{ index: 2, clipId: "d", start: 4, reason: "x" }]);
  expect(r.problems).toEqual([]);
  expect(flag(disk(r.plan!))).toBe(true);
  // Another shot left out, and brought back, in review.
  expect(flag(drop(marked, "d"))).toBe(true);
  expect(flag(keep(drop(marked, "d"), "d"))).toBe(true);
  // A second shot of the same clip left out: still the one entry, still marked.
  const two = disk({ ...marked, segments: [...marked.segments, piece("b", 9, 5)], totalDurationSec: 8 });
  expect(flag(drop(two, "b"))).toBe(true);
  // Brought back, it is in the cut: no entry, no mark.
  expect(keep(marked, "b").dropped.some((d) => d.clipId === "b")).toBe(false);
});

