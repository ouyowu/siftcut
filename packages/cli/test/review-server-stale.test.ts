import { beforeAll, beforeEach, afterAll, expect, it, vi } from "vitest";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanFolder, readCutPlan, CutPlanSchema, PACING_TABLE } from "@siftcut/core";
import { reviewCommand } from "../src/review-cmd.ts";

let handle: (req:object,res:object)=>Promise<void>;
vi.mock("node:http",()=>({
  createServer(fn:typeof handle) {
    handle=fn;
    return { once(){return this;}, address:()=>({port:4600}), listen(_p:number,_h:string,ready:()=>void){ready();} };
  }
}));
async function ask(path="/api/review", edit?:object) {
  let code=0, data:any;
  await handle({method:edit?"POST":"GET", url:path,
    headers:{host:"127.0.0.1:4600","content-type":"application/json"},
    async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(edit));}
  }, {writeHead(n:number){code=n;},end(s:string){data=JSON.parse(s);}});
  return {code,data};
}
let dir:string, manifest:string, file:string, id:string;
const shot = (start:number)=>({clipId:id,sentenceIds:[],start,end:start+1,reason:"Harbour",
  confidence:1,takeRank:null,alternatives:[],review:false,muted:true});
const replace = (starts:number[],target:number|null=null)=>writeFile(file,JSON.stringify(CutPlanSchema.parse({
  schema:"siftcut.cut_plan",version:1,createdAt:"2026-12-27T00:00:00Z",briefPresetId:"montage",
  params:{pacing:"standard",...PACING_TABLE.standard,dropRetakes:false,keepFillers:true,order:"time",targetDurationSec:null,aspect:"16:9"},
  kind:"montage",targetDurationSec:target,segments:starts.map(shot),dropped:[],pauses:[],keepPauses:[],totalDurationSec:starts.length
})));
const saved=async()=> (await readCutPlan(file)).segments.map(s=>s.start);
beforeAll(async()=>{
  dir=await mkdtemp(join(tmpdir(),"siftcut-"));
  const src=join(dir,"trip"),workDir=join(dir,"work");
  await mkdir(src);
  await copyFile("fixtures/generated/footage/clip1_2398.mp4",join(src,"clip.mp4"));
  const scan=await scanFolder(src,{workDir});
  manifest=scan.manifestPath; file=join(workDir,"cut_plan.json"); id=scan.manifest.clips[0]!.id;
});
beforeEach(async()=>{
  await replace([0,2]);
  await reviewCommand(manifest,{port:"4600",open:false});
});
afterAll(async()=>{await rm(dir,{recursive:true,force:true});});

it("control: undo restores the snapshot and a refreshed replacement clears undo",async()=>{
  const key=(await ask()).data.model.items[0].key;
  expect((await ask("/api/edit",{op:"drop",key})).code).toBe(200);
  expect(await saved()).toEqual([2]);
  expect((await ask("/api/undo",{})).code).toBe(200);
  expect(await saved()).toEqual([0,2]);
  await ask("/api/edit",{op:"drop",key});
  await replace([1]);
  expect((await ask()).data.canUndo).toBe(false);
  await ask("/api/undo",{});
  expect(await saved()).toEqual([1]);
});
it("two clients dropping the same occurrence must not drop both",async()=>{
  const a=(await ask()).data.model.items[0];
  const b=(await ask()).data.model.items[0];
  expect([a.start,b.start]).toEqual([0,0]);
  const responses=await Promise.all([a,b].map(row=>ask("/api/edit",{op:"drop",key:row.key})));
  console.log("status",responses.map(r=>r.code),"remaining starts",await saved());
  expect(await saved()).toEqual([2]);
});
it("stale page must not report pass for a different cut",async()=>{
  await replace([0,2],600);
  const page=(await ask()).data.model;
  expect(page.targetSec).toBe(600);
  const initial = await ask("/api/export",{});
  expect(initial.data.preflight.status).toBe("draft");
  console.log("initial export",initial.code, initial.data.preflight.status);
  await replace([1]);
  const response=await ask("/api/export",{});
  console.log("page target",page.targetSec,"disk starts",await saved(),"export",response.code,response.data.preflight?.status,response.data.error);
  expect(response.code===200 && response.data.preflight?.status==="pass").toBe(false);
});
