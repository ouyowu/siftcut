import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, expect, it } from "vitest";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  applyEdit, buildCutPlan, createEditBrief, CutPlanSchema, loadReview, readCutPlan,
  reviewModel, scanFolder, writeEditBrief, type CutPlan, type ReviewEdit,
} from "@siftcut/core";
import { setup, type S } from "../../core/test/helpers/plan-input.ts";

import { initial, expected, generate, next, subsets, type Step } from "./review-edits-model.ts";

const lines: S[] = [
  ["Check the camera.", 1, 2],
  ["A long pause while we wait for the boat.", 3, 8, false, [[4.5, 6.5]]],
  ["Now walk home.", 9, 11],
  ["What a wonderful morning!", 12, 13],
  ["She brought fresh fruit for breakfast.", 14, 15],
  ["Our tickets are on the table.", 16, 17],
];
const client = new Client({name:"SC18", version:"1"});
let root: string;
type Project = {manifest: string; file: string; plan: CutPlan};
let six: Project, four: Project, talk: Project, short: Project;
const dissolve = {type:"dissolve" as const, sec:0.4};
const chapters = [{segment:0,title:"Start"},{segment:2,title:"Beach"}];

async function project(name: string, ids: string, speech?: S[]): Promise<Project> {
  const src = join(root, name), workDir = src + "-work";
  await mkdir(src);
  for (const id of ids) await copyFile(speech ? join(root,"speech.mp4") : "fixtures/generated/footage/clip1_2398.mp4", join(src,id+".mp4"));
  const {manifest, manifestPath} = await scanFolder(src,{workDir});
  expect(manifest.clips.map(c=>[c.id,c.status])).toEqual([...ids].map(id=>[id,"candidate"]));
  const input = setup(Object.fromEntries(manifest.clips.map(c=>[c.id,{durationSec:c.durationSec, sentences:speech}])));
  if (speech) {
    manifest.clips[0]!.transcript = "transcripts/a.json";
    await mkdir(join(workDir,"transcripts"));
    await writeFile(join(workDir,"transcripts/a.json"),JSON.stringify(input.transcripts.get("a")));
    await writeFile(manifestPath,JSON.stringify(manifest));
  }
  await writeEditBrief(manifestPath,createEditBrief("explainer",{topic:"Trip",audience:"beginner"}));
  return {manifest:manifestPath,file:join(workDir,"cut_plan.json"),plan:buildCutPlan(input).plan};
}
beforeAll(async()=>{
  root = await mkdtemp(join(tmpdir(),"case-"));
  // The spoken project needs a longer clip: the 4 s one five times over (the acceptance test's runner made it beside the fixtures).
  execFileSync("ffmpeg",["-v","error","-nostdin","-stream_loop","4","-i","fixtures/generated/footage/clip1_2398.mp4","-c","copy",join(root,"speech.mp4")]);
  six = await project("six","abcdef");
  four = await project("four","abcd");
  talk = await project("talk","a",lines);
  short = await project("short","a",lines.slice(0,3));
  await client.connect(new StdioClientTransport({command:process.execPath,
    args:["--import","tsx","packages/cli/src/index.ts","--mcp"],
    env:{SIFTCUT_HOME:root,SIFTCUT_RESOLVE:"off"}}));
});
afterAll(async()=>{
  await client.close();
  if(root) await rm(root,{recursive:true,force:true});
});
function montage(p:Project, order="abcdef", seconds=2):CutPlan {
  return CutPlanSchema.parse({...p.plan,kind:"montage",briefPresetId:"montage",dropped:[],
    segments:[...order].map((clipId,i)=>({clipId,start:1,end:1+seconds,sentenceIds:[],
      alternatives:[],reason:"slot "+i,confidence:1,takeRank:null,review:false,muted:true})),
    totalDurationSec:order.length*seconds});
}
async function read(p:Project) {
  const {plan,context,problems} = await loadReview(p.manifest);
  expect(problems).toEqual([]);
  const rows = reviewModel(plan,context).items;
  return {p,plan,context,rows};
}
type State = Awaited<ReturnType<typeof read>>;
async function write(p:Project, plan:CutPlan) {
  await writeFile(p.file,JSON.stringify(plan));
  return read(p);
}
async function mcp(p:Project,name:string,args:object) {
  const r = await client.callTool({name,arguments:{footage:p.manifest,...args}});
  const text = (r.content as {text:string}[])[0]!.text;
  expect(r.isError,text).toBeFalsy();
  expect(JSON.parse(text)).toMatchObject({saved:true,problems:[]});
  return read(p);
}
function key(s:State,id:string,out=false,reason?:string) {
  const row = s.rows.find(r=>(r.sentenceIds[0] ?? r.clipId)===id &&
    (r.state==="drop")===out && (!reason || r.reason===reason));
  if(!row) throw Error("找不到审片行 "+id+" "+(reason??""));
  return row.key;
}
async function edit(s:State,e:ReviewEdit,remote=false) {
  return remote ? mcp(s.p,"edit_cut",{edits:[e]}) :
    write(s.p,applyEdit(s.plan,s.context,e));
}
function replace(s:State,index:number,clipId:string,start:number) {
  return mcp(s.p,"replace_shots",{changes:[{index,clipId,start,reason:"Better view"}]});
}
const ids = (s:State)=>s.plan.segments.map(x=>x.clipId).join("");
const starts = (s:State)=>s.plan.segments.map(x=>x.start);
const said = (s:State)=>s.plan.segments.map(x=>x.sentenceIds.join()).join();
const out = (s:State)=>s.rows.filter(r=>r.state==="drop");
const anchors = (s:State)=>s.plan.chapters?.map(c=>[c.title,s.plan.segments[c.segment]?.clipId]);
async function run(s:State, commands:string, remote=false) {
  for(const cmd of commands.split(" ")) {
    const [op,id,arg] = cmd.split("/");
    const k=key(s,id!,op==="k");
    s=await edit(s,op==="m" ? {op:"move",key:k,after:arg?key(s,arg):null} :
      {op:op==="k"?"keep":"drop",key:k,...(arg && {reason:arg})},remote);
  }
  return s;
}

it("A1 只移动 f 不改变 b、c 的先后",async()=>{
  const s=await run(await write(six,montage(six)),"d/b d/c d/d m/f/a k/c d/c k/b k/c k/d");
  expect(out(s)).toHaveLength(0);
  expect(ids(s).split("").sort().join("")).toBe("abcdef");
  expect(ids(s).replace("f",""),ids(s)).toBe("abcde");
});
it("A2 移动、剔除、恢复 c 后 Beach 还在 c",async()=>{
  const s=await run(await write(six,{...montage(six),chapters}),"m/c/d d/c k/c");
  expect(ids(s)).toBe("abdcef");
  expect(anchors(s)).toEqual([["Start","a"],["Beach","c"]]);
});
it("A3 b 移回片头之后，入场叠化回来",async()=>{
  const p=montage(six);
  p.segments[1]!.transition=dissolve;
  const first=await run(await write(six,p),"m/b");
  expect(ids(first)).toBe("bacdef");
  expect(first.plan.segments[0]?.transition).toBeUndefined();
  expect(first.rows[0]?.dissolveHeld).toBe(true);
  const back=await run(first,"m/b/a");
  expect(ids(back)).toBe("abcdef");
  expect(back.plan.segments[1]?.transition).toEqual(dissolve);
});
it("A4 两个相同区间，只恢复理由为 second 的那行",async()=>{
  const s=await run(await write(six,montage(six,"abcdefa")),"d/a/first d/a/second");
  expect(out(s).map(r=>r.reason).sort()).toEqual(["first","second"]);
  const q=await edit(s,{op:"keep",key:key(s,"a",true,"second")});
  expect([ids(q),out(q).map(r=>r.reason)]).toEqual(["bcdefa",["first"]]);
});
it("A7 手改标题 Harbour 在恢复 f 时保留",async()=>{
  const s=await run(await write(six,{...montage(six),chapters}),"d/f");
  s.plan.chapters![1]!.title="Harbour";
  const back=await run(await write(six,s.plan),"k/f");
  expect(anchors(back)).toEqual([["Start","a"],["Harbour","c"]]);
});
it("A8 拼错可选字段不应断言文件由新版写入",async()=>{
  const data=JSON.stringify({...montage(six),chaptes:chapters});
  await writeFile(six.file,data);
  const msg=await readCutPlan(six.file).then(()=>"accepted",(e:Error)=>e.message);
  expect(await readFile(six.file,"utf8")).toBe(data);
  expect(msg).toContain("chaptes");
  expect(msg).toMatch(/may|might|could|possibl|perhaps|可能/i);
  expect(msg).not.toMatch(/(?:json|file|plan) was (?:written|created) (?:by|with) a newer version/i);
  expect(msg).toMatch(/spell|typo|拼写|拼寫/i);
  expect(msg).toMatch(/unknown|not know|unrecogni[sz]|doesn.t know|not recogni[sz]|doesn.t recogni[sz]|不认识|未知/i);
  expect(msg).toMatch(/newer|later version|更新版本|新版/i);
});
it("A9 口播 s2 两段同移，Pier 跟到第一段",async()=>{
  const s=await write(short,{...short.plan,chapters:[chapters[0]!,{segment:1,title:"Pier"}]});
  expect(said(s)).toBe("s1,s2,s2,s3");
  const q=await run(s,"m/s2/s3");
  expect(said(q)).toBe("s1,s3,s2,s2");
  expect(q.plan.chapters).toEqual([chapters[0],{segment:2,title:"Pier"}]);
});
it("A10 只替换 d，首 a 的剔除区间仍可恢复",async()=>{
  const p=montage(four,"abcda",1);
  Object.assign(p.segments[4]!,{start:2,end:3});
  const before=await run(await write(four,p),"d/a",true);
  const ranges=(s:State)=>out(s).map(r=>[r.clipId,r.parts]);
  expect(ranges(before)).toEqual([["a",[{start:1,end:2}]]]);
  const s=await replace(before,2,"d",0);
  expect([ids(s),starts(s)]).toEqual(["bcda",[1,1,0,2]]);
  expect(ranges(s)).toEqual(ranges(before));
  const back=await run(s,"k/a",true);
  expect([ids(back),starts(back)]).toEqual(["abcda",[1,1,1,0,2]]);
});
it("A11 替换末 d 再恢复 a，章节和叠化都回来",async()=>{
  const p=montage(four,"abcd",1);
  p.segments[1]!.transition=dissolve;
  const before=await run(await write(four,{...p,chapters}),"d/a",true);
  expect(ids(before)).toBe("bcd");
  expect(before.plan.segments[0]?.transition).toBeUndefined();
  const s=await run(await replace(before,2,"d",0),"k/a",true);
  expect([ids(s),starts(s)]).toEqual(["abcd",[1,1,1,0]]);
  expect([anchors(s),s.plan.segments[1]?.transition]).toEqual([[["Start","a"],["Beach","c"]],dissolve]);
});


function actual(s:State,speech:boolean) {
  const segments=s.plan.segments;
  const order=segments.map(x=>speech?x.sentenceIds.join("+"):[x.clipId,x.start,x.end].join("/"));
  const chapters=[...(s.plan.chapters??[])].sort((a,b)=>a.segment-b.segment).map(c=>[c.segment,c.title]);
  const fades=segments.flatMap((x,i)=>x.transition?[[i,x.transition.type,x.transition.sec]]:[]);
  const dropped=out(s).map(r=>[
    speech?r.sentenceIds.join("+"):r.clipId,r.reason,
    ...(speech?[]:r.parts.flatMap(p=>[p.start,p.end])),
  ].join("/")).sort();
  const records=s.plan.dropped.map(d=>[speech?d.sentenceIds.join("+"):d.clipId,d.reason].join("/")).sort();
  return {order,chapters,fades,dropped,records};
}
function startPlan(speech:boolean) {
  const p=speech?structuredClone(talk.plan):montage(six,"abcdef",1);
  p.chapters=[{segment:0,title:"Start"},{segment:speech?3:2,title:"Beach"}];
  p.segments[1]!.transition=dissolve;
  p.segments[speech?5:4]!.transition={type:"dissolve",sec:0.2};
  return p;
}
async function act(s:State,step:Step,visible:string[]) {
  if(step.op==="replace") return replace(s,visible.indexOf(step.id),step.id,step.start);
  const k=key(s,step.id,step.op==="keep");
  if(step.op==="move") return edit(s,{op:"move",key:k,after:step.after?key(s,step.after):null},step.remote);
  return edit(s,step.op==="drop"?{op:"drop",key:k,reason:"skip "+step.id}:{op:"keep",key:k},step.remote);
}
const describeStep=(x:Step)=>x.op==="replace"?"replace_shots "+x.id+"@"+x.start:
  (x.remote?"edit_cut ":"applyEdit ")+x.op+" "+x.id+(x.op==="move"?" after "+(x.after??"HEAD"):"");

async function replay(speech:boolean,steps:Step[],shrinking=false) {
  let rows=initial(speech);
  const path=[];
  for(const step of steps) {
    const after=next(rows,step);
    if(!after) {
      if(shrinking) return; // 非法子序列不参与缩减
      throw Error("测试序列不合法 "+describeStep(step));
    }
    path.push({step,after,visible:rows.filter(r=>!r.removed).map(r=>r.id)});
    rows=after;
  }
  let s=await write(speech?talk:six,startPlan(speech));
  expect(actual(s,speech),"初始数据应与模型一致").toEqual(expected(initial(speech),speech));
  for(const [i,{step,after,visible}] of path.entries()) {
    try {
      s=await act(s,step,visible);
      const want=expected(after,speech), got=actual(s,speech);
      const differences=(Object.keys(want) as (keyof typeof want)[])
        .filter(k=>JSON.stringify(got[k])!==JSON.stringify(want[k]));
      if(differences.length) return {at:i+1,kind:differences.join("+"),detail:differences.map(k=>
        k+" 期望 "+JSON.stringify(want[k])+" 实际 "+JSON.stringify(got[k])).join("\n")};
    } catch(e) {
      const detail=String(e);
      return {at:i+1,kind:"调用异常 "+step.op+" "+detail.split("\n")[0],detail};
    }
  }
}
const seeds=[18,41,73,117,2026,1227,1517,1801,3107,5123,9109,17018];
for(const speech of [false,true]) for(const seed of seeds) {
  const label=(speech?"S":"M")+seed;
  it(label+" "+(speech?"口播":"混剪")+" 随机逐步对照",async()=>{
    const steps=generate(seed,speech);
    const failure=await replay(speech,steps);
    if(!failure) return;
    const prefix=steps.slice(0,failure.at);
    let shortest=prefix, why=failure.detail;
    outer: for(let n=1;n<prefix.length;n++) for(const sub of subsets(prefix,n)) {
      const r=await replay(speech,sub,true);
      if(r?.kind===failure.kind) {
        shortest=sub; why=r.detail; break outer;
      }
    }
    const again=await replay(speech,shortest);
    if(again?.kind!==failure.kind || again.detail!==why) throw Error(label+" 未稳定复现，请复核 "+why);
    throw Error(label+" 首错第 "+failure.at+" 步，最短同类复现 "+shortest.length+" 步\n"+
      shortest.map(describeStep).join(" → ")+"\n"+why);
  },120_000);
}
it("C1 口播拒绝 replace_shots，原表逐字节不变",async()=>{
  const s=await run(await write(talk,startPlan(true)),"d/s4",true);
  const before=await readFile(s.p.file,"utf8");
  const r=await client.callTool({name:"replace_shots",arguments:{footage:s.p.manifest,
    changes:[{index:0,clipId:"a",start:1,reason:"different view"}]}});
  expect(r.isError).toBe(true);
  expect((r.content as {text:string}[])[0]!.text).toMatch(/montage|edit_cut/i);
  expect(await readFile(s.p.file,"utf8")).toBe(before);
});
for(const speech of [false,true]) {
  it((speech?"C3 口播":"C2 混剪")+" 正向对照，普通行移回、剔除、恢复",async()=>{
    const id=speech?"s6":"f";
    const steps:Step[]=[
      {op:"move",id,after:speech?"s3":"c",remote:true},
      {op:"move",id,after:speech?"s5":"e",remote:false},
      {op:"drop",id,remote:false},
      {op:"keep",id,remote:true},
    ];
    if(!speech) steps.push({op:"replace",id,start:2});
    expect(await replay(speech,steps)).toBeUndefined();
  });
}
