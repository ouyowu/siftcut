import { expect, it } from "vitest";
import { buildCutPlan, validateCutPlan, type CutPlan } from "../src/plan/index.ts";
import { CutPlanSchema } from "../src/plan/schema.ts";
import { applyEdit, reviewModel } from "../src/review/index.ts";
import { chapterMarkers } from "../src/export/review.ts";
import { setup } from "./helpers/plan-input.ts";

const ctx = setup({ a: {durationSec: 10}, b: {durationSec: 10}, c: {durationSec: 10} });
function cut(order: string) {
  const segments = [...order].map((clipId, i) => ({
    clipId, start: i + 1, end: i + 3, sentenceIds: [], alternatives: [], reason: "Harbour",
    confidence: 1, takeRank: null, review: false, muted: true as const,
  }));
  const plan = CutPlanSchema.parse({ ...buildCutPlan(ctx).plan, kind: "montage", segments,
    totalDurationSec: 2 * segments.length, dropped: [], chapters: [{segment:0,title:"Day 1"},{segment:1,title:"Day 2"}] });
  expect(validateCutPlan(plan, ctx)).toEqual([]);
  return plan;
}
function change(plan: CutPlan, op: "keep" | "drop", key: string) {
  const next = applyEdit(plan, ctx, { op, key });
  const disk = CutPlanSchema.parse(JSON.parse(JSON.stringify(next)));
  expect(validateCutPlan(disk, ctx)).toEqual([]);
  return disk;
}
const ids = (p: CutPlan) => p.segments.map(s => s.clipId + "@" + s.start);
it("immediate keep preserves the cut order even when different from the manifest", () => {
  const p = cut("bac");
  expect(ids(change(change(p,"drop","b#*"),"keep","b#*"))).toEqual(ids(p));
});
it("chapter marker returns to its shot on an immediate keep", () => {
  const p = cut("abc");
  const back = change(change(p,"drop","b#*"),"keep","b#*");
  expect(ids(back)).toEqual(ids(p));
  const anchors = (plan: CutPlan) => plan.segments.flatMap(s => chapterMarkers(plan)(s).map(m => [m.title, s.clipId]));
  expect(anchors(back)).toEqual(anchors(p));
});
it("dropping two different stretches of one file remembers both", () => {
  const p = cut("abca");
  const out = change(change(p,"drop","a#*"),"drop","a#*");
  expect(out.dropped.flatMap(d => d.was ?? []).map(s => s.start)).toEqual([1,4]);
});
it("the left-out line plays the interval that Keep will restore", () => {
  const p = cut("abc");
  const out = change(p,"drop","b#*");
  const line = (plan: CutPlan) => reviewModel(plan, ctx).items.find(i => i.key === "b#*")!;
  expect(line(out).parts).toEqual(line(change(out,"keep","b#*")).parts);
});
it("Keep after reordering handles a dissolve with no available tail", () => {
  const p = cut("abc");
  Object.assign(p.segments[0]!, {start:8, end:10});
  p.segments[2]!.transition = {type:"dissolve", sec:0.4};
  expect(validateCutPlan(p,ctx)).toEqual([]);
  const out = change(p,"drop","c#*");
  const moved = applyEdit(out,ctx,{op:"move", key:"b#*",after:null});
  expect(validateCutPlan(moved,ctx)).toEqual([]);
  const back = change(moved,"keep","c#*");
  expect(ids(back)).toEqual(["b@2","a@8","c@3"]);
});
it("SC-37: a field of params that SiftCut does not know stays in the cut through an edit and a save", () => {
  const p = CutPlanSchema.parse({ ...cut("abc"), params: { ...cut("abc").params, colorist: { note: "warm" } } });
  const back = change(change(p, "drop", "b#*"), "keep", "b#*");
  expect(back.params).toEqual({ ...cut("abc").params, colorist: { note: "warm" } });
  // What it does know is still checked.
  expect(CutPlanSchema.safeParse({ ...p, params: { ...p.params, maxPauseSec: -1 } }).success).toBe(false);
});
