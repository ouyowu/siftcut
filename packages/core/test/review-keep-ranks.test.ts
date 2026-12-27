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

it("three adjacent shots out and back in the same order",()=>{
  const p=cut("abcdef");
  const out=[..."cbd"].reduce((q,id)=>change(q,"drop",id),p);
  const back=[..."cbd"].reduce((q,id)=>change(q,"keep",id),out);
  expect(ids(back)).toBe(ids(p));
});
it("repeated chapter names stay on their distinct anchors",()=>{
  const p=cut("abcdef");
  p.chapters=[{segment:0,title:"Morning"},{segment:1,title:"Beach"},{segment:3,title:"Morning"}];
  expect(validateCutPlan(p,ctx)).toEqual([]);
  const back=change(change(p,"drop","d"),"keep","d");
  expect(back.chapters).toEqual(p.chapters);
});
// Ruled by the coordinator on 2026-12-27: c and e were never moved, so c stays before e. The review's test asked
// for "abecdf", which was what the rule of neighbours (SC-06, gone now) gave; that rule put a shot that came back
// before the one that used to follow it, wherever that one had been moved to.
it("reordering the next shot then keeping the chapter head: the shots nobody moved keep their order, the chapter is on its shot",()=>{
  const p=cut("abcdef");
  p.chapters=[{segment:0,title:"Start"},{segment:2,title:"Beach"}];
  const out=change(p,"drop","c");
  const moved=disk(applyEdit(out,ctx,{op:"move",key:"d#*",after:"e#*"}));
  expect(validateCutPlan(moved,ctx)).toEqual([]);
  const back=change(moved,"keep","c");
  expect(ids(back)).toBe("abcedf");
  expect(back.chapters).toEqual([{segment:0,title:"Start"},{segment:2,title:"Beach"}]);
});
it("each dropped stretch of a file keeps its own reason",()=>{
  let p=cut("abcdefa");
  for(const reason of ["camera shake","finger in frame"]){
    const key=reviewModel(p,ctx).items.find(l=>l.clipId==="a" && l.state!=="drop")!.key;
    p=disk(applyEdit(p,ctx,{op:"drop",key,reason}));
    expect(validateCutPlan(p,ctx)).toEqual([]);
  }
  const reasons=reviewModel(p,ctx).items.filter(l=>l.clipId==="a").map(l=>[l.start,l.reason]);
  console.log("reasons",reasons);
  expect(reasons).toEqual([[1,"camera shake"],[7,"finger in frame"]]);
});
it("a repeated shot after the dropped one does not send it to the opening",()=>{
  const p=cut("abcdaef");
  Object.assign(p.segments[4]!,{start:1,end:3});
  expect(validateCutPlan(p,ctx)).toEqual([]);
  const back=change(change(p,"drop","d"),"keep","d");
  expect(ids(back)).toBe(ids(p));
});
