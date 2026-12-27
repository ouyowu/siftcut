import { expect, it } from "vitest";
import { buildCutPlan, validateCutPlan, readCutPlan, type CutPlan } from "../src/plan/index.ts";
import { CutPlanSchema } from "../src/plan/schema.ts";
import { applyEdit, reviewModel, type ReviewEdit } from "../src/review/index.ts";
import { setup } from "./helpers/plan-input.ts";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = setup(Object.fromEntries([..."abcdef"].map(id=>[id,{durationSec:10}])));
const disk = (p:CutPlan, c=ctx) => {
  const q=CutPlanSchema.parse(JSON.parse(JSON.stringify(p)));
  expect(validateCutPlan(q,c)).toEqual([]);
  return q;
};
const cut=(order="abcdef")=>disk({...buildCutPlan(ctx).plan,kind:"montage",dropped:[],
  segments:[...order].map((clipId,i)=>({clipId,start:1,end:3,sentenceIds:[],alternatives:[],reason:"slot "+i,confidence:1,takeRank:null,review:false,muted:true})),
  totalDurationSec:order.length*2});
const chapters=[{segment:0,title:"Start"},{segment:2,title:"Beach"}];
const tr={type:"dissolve" as const,sec:0.4};
const ids=(p:CutPlan)=>p.segments.map(s=>s.clipId).join("");
const chapter=(p:CutPlan)=>p.chapters?.map(c=>[c.title,p.segments[c.segment]?.clipId]);
const transition=(p:CutPlan)=>p.segments.filter(s=>s.transition).map(s=>[s.clipId,s.transition?.sec]);
const run=(p:CutPlan,ops:string,fn:typeof applyEdit=applyEdit,c=ctx)=>{
  for(const cmd of ops.split(" ")){
    const [op,key,after,reason]=cmd.split("/");
    const k=(x:string)=>x.includes("#")?x:x+"#*";
    const e=op==="m"?{op:"move",key:k(key!),after:after?k(after):null}:{op:op==="d"?"drop":"keep",key:k(key!),...(reason&&{reason})};
    p=disk(fn(disk(p,c),c,e as ReviewEdit),c);
  }
  return p;
};
it("only f moved, b must stay before c",()=>{
  const p=run(cut(),"d/b d/c d/d m/f/a k/c");
  const q=run(p,"d/c k/b k/c k/d");
  expect(ids(q).replace("f","")).toBe("abcde");
});
it("move chapter head c then drop and keep",()=>{
  const p={...cut(),chapters};
  const ops="m/c/d d/c k/c";
  const q=run(p,ops);
  expect(ids(q)).toBe("abdcef");
  expect(chapter(q)).toEqual([["Start","a"],["Beach","c"]]);
});
it("move held dissolve back into a valid gap",()=>{
  const p=cut(); p.segments[1]!.transition=tr;
  const q=run(p,"m/b");
  expect(reviewModel(q,ctx).items[0]?.dissolveHeld).toBe(true);
  const back=run(q,"m/b/a");
  expect(ids(back)).toBe(ids(p));
  expect(transition(back)).toEqual([["b",0.4]]);
});
it("keep just the second identical interval",()=>{
  const p=run(cut("abcdefa"),"d/a//first d/a//second");
  const rows=reviewModel(p,ctx).items.filter(i=>i.clipId==="a");
  const key=rows.find(i=>i.reason==="second")!.key;
  const q=run(p,"k/"+key);
  expect(ids(q)).toBe("bcdefa");
  // (The review's test read the reason off `wasAt`, which is gone: the same from the list, and from the table of places.)
  expect(reviewModel(q,ctx).items.filter(i=>i.clipId==="a"&&i.state==="drop").map(i=>i.reason)).toEqual(["first"]);
  expect(q.places?.table.filter(x=>x.out).map(x=>x.out!.reason)).toEqual(["first"]);
});
it("only the visible chapter title was edited by hand",()=>{
  const p=run({...cut(),chapters},"d/f");
  p.chapters![1]!.title="Harbour";
  const q=run(p,"k/f");
  expect(q.chapters![1]!.title).toBe("Harbour");
});
it("optional field typo is not evidence of a newer writer",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"siftcut-"));
  try {
    const path=join(dir,"cut_plan.json");
    const data=JSON.stringify({...cut(),chaptes:chapters});
    await writeFile(path,data);
    const msg=await readCutPlan(path).then(()=>"accepted",(e:Error)=>e.message);
    expect(await readFile(path,"utf8")).toBe(data);
    expect(msg).toContain("chaptes");
    expect(msg).not.toContain("was written by a newer version");
  }finally{await rm(dir,{recursive:true,force:true})}
});
it("simple move, drop, keep preserves moved order",()=>{
  expect(ids(run(cut(),"m/c/d d/c k/c"))).toBe("abdcef");
});
it("held dissolve restored when its neighbour returns",()=>{
  const p=cut(); p.segments[1]!.transition=tr;
  expect(run(p,"d/a k/a").segments).toEqual(p.segments);
});
it("changed fingerprint rebuilds positions and respects new order",()=>{
  const p=run(cut(),"d/c");
  const stale=p.places!.of;
  p.segments.unshift(p.segments.pop()!);
  const q=run(p,"k/c d/b k/b");
  expect(q.places!.of).not.toBe(stale);
  expect(ids(q)).toBe("fabcde");
});
const speech=setup({a:{sentences:[["Check the camera.",1,2],["A long pause while we wait for the boat.",3,8,false,[[4.5,6.5]]],["Now walk home.",9,11]]}});
const said=(p:CutPlan)=>p.segments.map(s=>s.sentenceIds.join()).join();
it("speech split by pause, drop keep move and move back",()=>{
  const p=buildCutPlan(speech).plan;
  // The review's test compared every field with what the commit before the table of places (045aedc) gave, `places`
  // taken off. That commit cannot be beside the repository in the suite, so what it gave is kept as a file, made by
  // running it (golden/spoken-edits-before-places.json). Ins and outs, pauses, what is dropped: all are compared.
  const golden=JSON.parse(readFileSync(new URL("./golden/spoken-edits-before-places.json",import.meta.url),"utf8")) as Record<string,unknown>;
  for(const [ops,want] of [["d/a#s2","s1,s3"],["d/a#s2 k/a#s2","s1,s2,s2,s3"],["m/a#s2/a#s3","s1,s3,s2,s2"],["m/a#s2/a#s3 m/a#s2/a#s1","s1,s2,s2,s3"]]){
    const q=run(p,ops!,applyEdit,speech);
    expect(said(q)).toBe(want);
    const {places,...rest}=q;
    expect(JSON.parse(JSON.stringify(rest)),ops).toEqual(golden[ops!]);
  }
});
// The fifth of the review's cases, on its own: it had "s1,s2,s2,s3", what 0.1.8 did (a line kept again went where it
// was recorded). SC-19, 2026-12-27: it comes back where it was in the cut, as a montage's shot does; the review's own
// S1801 asks for that. So it is not compared with the commit before.
it("speech: a line moved, left out and kept again is where it was moved to",()=>{
  expect(said(run(buildCutPlan(speech).plan,"m/a#s2/a#s3 d/a#s2 k/a#s2",applyEdit,speech))).toBe("s1,s3,s2,s2");
});
it("speech moving a line with a chapter",()=>{
  const p={...buildCutPlan(speech).plan,chapters:[{segment:0,title:"Start"},{segment:1,title:"Pier"}]};
  const ops="m/a#s2/a#s3";
  const q=run(p,ops,applyEdit,speech);
  expect(q.segments[q.chapters![1]!.segment]!.sentenceIds).toEqual(["s2"]);
});
it("misspelled required key also leaves a missing field",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"siftcut-required-"));
  try{
    const path=join(dir,"cut_plan.json");
    const {totalDurationSec,...rest}=cut();
    const data=JSON.stringify({...rest,totalDuratonSec:totalDurationSec});
    await writeFile(path,data);
    await expect(readCutPlan(path)).rejects.toThrow(/not a valid cut plan[\s\S]*totalDurationSec/);
    expect(await readFile(path,"utf8")).toBe(data);
  }finally{await rm(dir,{recursive:true,force:true})}
});
