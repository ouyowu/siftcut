import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createEditBrief, scanFolder, writeEditBrief, readCutPlan, CutPlanSchema, PACING_TABLE, loadReview } from "@siftcut/core";
import { afterAll, beforeAll, expect, it } from "vitest";

const client=new Client({name:"review",version:"1"});
let dir:string,work:string,manifest:string,file:string;
beforeAll(async()=>{
  dir=await mkdtemp(join(tmpdir(),"siftcut-mcp-"));
  const src=join(dir,"src"); await mkdir(src);
  for(const id of "abcd")await copyFile("fixtures/generated/footage/clip1_2398.mp4",join(src,id+".mp4"));
  work=join(dir,"work");
  const s=await scanFolder(src,{workDir:work});
  console.log("fixture",s.manifest.clips.map(c=>[c.id,c.durationSec,c.status]));
  manifest=s.manifestPath; file=join(work,"cut_plan.json");
  await writeEditBrief(manifest,createEditBrief("explainer",{topic:"Trip",audience:"beginner"}));
  await client.connect(new StdioClientTransport({command:process.execPath,args:["--import","tsx","packages/cli/src/index.ts","--mcp"],env:{SIFTCUT_RESOLVE:"off",SIFTCUT_HOME:dir}}));
});
afterAll(async()=>{await client.close();await rm(dir,{recursive:true,force:true})});
async function start(order="abcd",extra=false){
  const segments=[...order].map((clipId,i)=>({clipId,start:i===4?2:1,end:i===4?3:2,reason:"slot "+i,
    sentenceIds:[],confidence:1,takeRank:null,alternatives:[],review:false,muted:true,
    ...(extra&&i===1&&{transition:{type:"dissolve",sec:0.4}})}));
  await writeFile(file,JSON.stringify(CutPlanSchema.parse({schema:"siftcut.cut_plan",version:1,createdAt:"2026-12-27T00:00:00Z",briefPresetId:"montage",
    params:{pacing:"standard",...PACING_TABLE.standard,dropRetakes:false,keepFillers:true,order:"time",targetDurationSec:null,aspect:"16:9"},
    kind:"montage",targetDurationSec:null,segments,dropped:[],pauses:[],keepPauses:[],totalDurationSec:segments.length,
    ...(extra&&{chapters:[{segment:0,title:"Start"},{segment:2,title:"Beach"}]})})));
  expect((await loadReview(manifest)).problems).toEqual([]);
}
async function call(name:string,args:object){
  const r=await client.callTool({name,arguments:{footage:manifest,...args}});
  const text=(r.content as {text:string}[])[0]!.text;
  expect(r.isError,text).toBeFalsy();
  expect(JSON.parse(text)).toMatchObject({saved:true,problems:[]});
  const q=await loadReview(manifest);
  expect(q.problems).toEqual([]);
  return q.plan;
}
const edits=(...edits:object[])=>call("edit_cut",{edits});
const drop=(id:string)=>({op:"drop",key:id+"#*"});
const keep=(id:string)=>({op:"keep",key:id+"#*"});
const replace=(index:number)=>call("replace_shots",{changes:[{index,clipId:"d",start:0,reason:"Better view"}]});
const order=(p:Awaited<ReturnType<typeof readCutPlan>>)=>p.segments.map(s=>s.clipId).join("");
it("edit_cut with a move then another edit on disk",async()=>{
  await start();
  const p=await edits(drop("b"),{op:"move",key:"c#*",after:"d#*"});
  expect(order(p)).toBe("adc");
  const q=await edits(keep("b"));
  expect(order(q)).toBe("abdc");
  expect(q.dropped).toEqual([]);
});
it("replace_shots unrelated slot loses a dropped stretch of a still used clip",async()=>{
  await start("abcda");
  const p=await edits(drop("a"));
  expect(p.dropped[0]!.was![0]!.start).toBe(1);
  const q=await replace(2);
  console.log("A10",order(q),q.segments.map(s=>s.start),q.dropped);
  expect(q.segments[2]!.start).toBe(0);
  expect(q.dropped.find(d=>d.clipId==="a")?.was).toEqual(p.dropped[0]!.was);
});
it("replace_shots unrelated last slot, then edit_cut keep first",async()=>{
  await start("abcd",true);
  const p=await edits(drop("a"));
  // (The review's test read `places.dissolves[0]`; the held dissolve is on its piece's line of the table now.)
  expect(p.places?.table.find(x=>x.dissolve)?.dissolve?.sec).toBe(0.4);
  const r=await replace(2);
  // (The review's test had the table untouched by replace_shots, `of` the same: that was the fault its review before
  // the release named, P1-2. SC-22: the table follows the replacement, so it is written for the pieces as they are.)
  expect(r.places?.of).not.toBe(p.places?.of);
  expect(r.places?.table.filter(x=>!x.out).map(x=>x.start)).toEqual(r.segments.map(s=>s.start));
  const q=await edits(keep("a"));
  console.log("A11",order(q),q.segments.map(s=>s.start),q.chapters,q.segments[1]?.transition,q.places);
  expect(order(q)).toBe("abcd");
  expect(q.segments[3]?.start).toBe(0);
  expect(q.places?.of).not.toBe(p.places?.of);
  expect(q.places?.of).not.toBe(r.places?.of);
  expect.soft(q.chapters?.[0]?.segment).toBe(0);
  expect(q.segments[1]?.transition?.sec).toBe(0.4);
});
it("actual plan --force, backup, fresh edit_cut drop/keep",async()=>{
  await start();
  const prev=await edits(drop("a"));
  expect(prev.places).toBeDefined();
  const r=spawnSync(process.execPath,["--import","tsx","packages/cli/src/index.ts","plan",manifest,"--force"],{encoding:"utf8",env:{...process.env,SIFTCUT_HOME:dir,SIFTCUT_RESOLVE:"off"}});
  expect(r.status,r.stderr).toBe(0);
  expect(JSON.parse(await readFile(join(work,"cut_plan.backup.json"),"utf8"))).toEqual(prev);
  const p=await readCutPlan(file);
  console.log("B7",r.status,order(p),p.dropped,p.places);
  expect(p.places).toBeUndefined();
  expect(p.dropped.some(d=>d.was)).toBe(false);
  expect(p.segments.length).toBeGreaterThan(1);
  const first=p.segments[0]!.clipId;
  const q=await edits(drop(first),keep(first));
  expect(q.segments).toEqual(p.segments);
  expect(q.places!.table.filter(x=>!x.out).length).toBe(p.segments.length);
});
