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

it("rev checks an edit even when its key is still correct and refreshes undo and export",async()=>{
  const a=(await ask()).data;
  const [x,y]=a.model.items;
  const first=await ask("/api/edit",{op:"drop",key:y.key,rev:a.rev});
  expect(first.code).toBe(200);
  const fresh=(await ask()).data;
  console.log("same rev after disk read",first.data.rev===fresh.rev,"undo",fresh.canUndo);
  expect.soft(fresh.rev).toBe(first.data.rev);
  expect.soft(fresh.canUndo).toBe(true);
  for(const url of ["/api/edit","/api/undo","/api/export"]){
    const r=await ask(url,{op:"drop",key:x.key,rev:a.rev});
    console.log(url,r.code,r.data.error);
    expect(r.code).toBe(409);
    expect(r.data.rev).toBe(fresh.rev);
    expect(r.data.error).toContain("Nothing was done");
    expect(await saved()).toEqual([0]);
  }
  const undo=await ask("/api/undo",{rev:first.data.rev});
  console.log("undo",undo.code,await saved());
  expect(undo.code).toBe(200);
  expect(await saved()).toEqual([0,2]);
});
it("no rev allows simultaneous drops of distinct keys that remain stable",async()=>{
  const rows=(await ask()).data.model.items;
  const res=await Promise.all([rows[1],rows[0]].map(l=>ask("/api/edit",{op:"drop",key:l.key})));
  console.log("distinct",res.map(r=>r.code),await saved());
  expect(res.map(r=>r.code)).toEqual([200,200]);
  expect(await saved()).toEqual([]);
});
it("undo restores the place of the shot left out, then a replacement clears it",async()=>{
  const a=(await ask()).data;
  const b=await ask("/api/edit",{op:"drop",key:a.model.items[0].key,rev:a.rev});
  expect(b.code).toBe(200);
  const snap=await readCutPlan(file);
  // (The review's test asserted `wasAt[0].after.start`; wasAt was never in a public version and is gone, SC-17. The
  // same thing on the table of places: the shot left out has its line, before the line of the shot that starts at 2.)
  expect(snap.places?.table.map((p) => [!!p.out, p.start])).toEqual([[true, 0], [false, 2]]);
  const c=await ask("/api/edit",{op:"drop",key:b.data.model.items.find((l:any)=>l.state!=="drop").key,rev:b.data.rev});
  console.log("next edit",c.code,c.data.error);
  expect(c.code).toBe(200);
  expect((await ask("/api/undo",{rev:c.data.rev})).code).toBe(200);
  expect(await readCutPlan(file)).toEqual(snap);
  await replace([1]);
  const r=await ask("/api/undo",{rev:b.data.rev});
  expect(r.code).toBe(409);
  expect(r.data.canUndo).toBe(false);
  expect(await saved()).toEqual([1]);
  expect((await readCutPlan(file)).dropped).toEqual([]);
});
it("legacy move must not follow a reused after key",async()=>{
  await replace([0,1,2]);
  const [x,y]=(await ask()).data.model.items;
  const responses=await Promise.all([
    ask("/api/edit",{op:"drop",key:y.key}),
    ask("/api/edit",{op:"move",key:x.key,after:y.key})
  ]);
  console.log("legacy move",responses.map(r=>r.code),await saved());
  expect(await saved()).toEqual([0,2]);
  expect(responses[1]!.code).toBe(409);
});
it("versioned move refuses the same reused anchor",async()=>{
  await replace([0,1,2]);
  const {model,rev}=(await ask()).data;
  const [x,y]=model.items;
  const responses=await Promise.all([
    ask("/api/edit",{op:"drop",key:y.key,rev}),
    ask("/api/edit",{op:"move",key:x.key,after:y.key,rev})
  ]);
  console.log("versioned move",responses.map(r=>r.code),await saved());
  expect(await saved()).toEqual([0,2]);
  expect(responses[1]!.code).toBe(409);
});

// SC-22 (P1-4): another program writes the plan between the page's check and the export's own reading of the file.
it("exports the cut that was asked for or nothing: the plan is checked where the export reads it",async()=>{
  const {exportCutPlan}=await import("@siftcut/core");
  const {existsSync}=await import("node:fs");
  const {dirname}=await import("node:path");
  await replace([0,2]);
  const out=join(dirname(file),"export");
  await rm(out,{recursive:true,force:true});
  // Told it is not the cut that was meant: nothing is written, and the error says what happened.
  await expect(exportCutPlan(manifest,{preview:false,sameAs:()=>false})).rejects.toThrow(/changed while the export was being started. Nothing was exported/);
  expect(existsSync(out)).toBe(false);
  // The server says which cut it means: the one the page has. A file written by another program since is not it.
  const page=(await ask()).data;
  const first=await ask("/api/export",{rev:page.rev});
  expect(first.code).toBe(200);
  // Its second read is what is checked: asked with the plan as the page has it, it goes through; with another, 409.
  const seen=await readCutPlan(file);
  await expect(exportCutPlan(manifest,{preview:false,sameAs:(p)=>JSON.stringify(p.segments)===JSON.stringify(seen.segments)})).resolves.toBeTruthy();
  await replace([1]);
  await expect(exportCutPlan(manifest,{preview:false,sameAs:(p)=>JSON.stringify(p.segments)===JSON.stringify(seen.segments)})).rejects.toThrow(/Nothing was exported/);
});

