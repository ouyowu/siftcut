import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
it("stale D displays a warning and refreshes without silently replaying", async()=>{
  const html=await readFile(new URL("../src/review-page.html",import.meta.url),"utf8");
  const elements: Record<string,any>={};
  const el=(id:string)=>elements[id]??={checked:id==="showDrop", classList:{toggle(){}},addEventListener(){},setAttribute(){},pause(){}};
  const edits:object[]=[];
  let keydown!:(event:object)=>void;
  const press=async()=>{keydown({key:"d",target:{matches:()=>false}});await new Promise(r=>setImmediate(r));};
  runInNewContext(html.split("<script>")[1]!.split("</script>")[0]!,{
    document:{getElementById:el,querySelector:()=>null,addEventListener(k:string,fn:typeof keydown){if(k==="keydown")keydown=fn;}},
    window:{addEventListener(){}},requestAnimationFrame(){},
    fetch:async (url:string,opts:any)=>{
      if(url==="/api/edit") edits.push(JSON.parse(opts.body));
      const rev=edits.length?"new":"old";
      const line={state:"keep",key:rev,clipId:rev,sentenceIds:[],parts:[{start:0,end:2}],shots:[],takes:[],phrases:[],pauses:[],start:0,cutAt:0,text:rev,file:"x",reason:"test"};
      return {ok:!edits.length,status:edits.length?409:200,json:async()=>({rev,error:"Nothing was done. Look again.",model:{items:[line],totalSec:2},problems:[],name:"trip",media:{}})};
    }
  });
  await new Promise(r=>setImmediate(r)); await press();
  expect(edits).toEqual([{op:"drop",key:"old",rev:"old"}]);
  expect(el("toast").textContent).toContain("Nothing was done");
  expect(el("toast").className).toBe("toast err");
  expect(el("list").innerHTML).toContain('data-key="new"');
  // (SC-29: the list is another cut, with other footage, so no line is selected: a second D must not take out a
  // shot the user never chose. This test had the second D act on the new line at once. A line is selected first.)
  await press();
  expect(edits).toHaveLength(1);
  keydown({key:"ArrowDown",target:{matches:()=>false},preventDefault(){}});await new Promise(r=>setImmediate(r));
  await press();
  expect(edits[1]).toEqual({op:"drop",key:"new",rev:"new"});
});

// SC-22 (P1-3): a page that is playing, and comes back to find another cut.
it("stops what is playing when a reload shows another cut, so the shot that plays, the line selected and the line D acts on are one", async()=>{
  const html=await readFile(new URL("../src/review-page.html",import.meta.url),"utf8");
  const elements: Record<string,any>={};
  const el=(id:string)=>elements[id]??={checked:id==="showDrop", classList:{toggle(){}},addEventListener(){},setAttribute(){},getAttribute(){return null},removeAttribute(){},pause(){this.paused=true},play(){this.paused=false;return Promise.resolve()},paused:true,currentTime:0,focus(){}};
  const edits:any[]=[];
  let keydown!:(event:object)=>void, focus!:()=>void, tick!:()=>void;
  const line=(key:string,clipId:string,start:number,state="keep")=>({state,key,clipId,sentenceIds:[],parts:[{start,end:start+2}],shots:[],takes:[],phrases:[],pauses:[],start,end:start+2,cutAt:0,text:key,file:clipId+".mp4",reason:"test"});
  // The cut as this page loaded it: b, a (1–3), c, d, a (4–6). Then another page leaves the first a out: the a that
  // is left is called "a#*" now, and the one that went "a#*~2".
  const old={rev:"old",model:{items:[line("b#*","b",1),line("a#*","a",1),line("c#*","c",1),line("d#*","d",1),line("a#*~2","a",4)],totalSec:10},problems:[],name:"trip",media:{a:"/media/a",b:"/media/b",c:"/media/c",d:"/media/d"},canUndo:false};
  const now={...old,rev:"new",model:{items:[line("b#*","b",1),line("a#*~2","a",1,"drop"),line("c#*","c",1),line("d#*","d",1),line("a#*","a",4)],totalSec:8}};
  let served=old;
  runInNewContext(html.split("<script>")[1]!.split("</script>")[0]!,{
    document:{getElementById:el,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(k:string,fn:typeof keydown){if(k==="keydown")keydown=fn;},activeElement:null,body:null},
    window:{addEventListener(k:string,fn:()=>void){if(k==="focus")focus=fn;}},requestAnimationFrame(fn:()=>void){tick=fn;},
    fetch:async (url:string,opts:any)=>{
      if(url==="/api/edit") edits.push(JSON.parse(opts.body));
      return {ok:true,status:200,json:async()=>served};
    }
  });
  const wait=()=>new Promise(r=>setImmediate(r));
  await wait();
  // Space: the cut plays from b; a from 1 s is next in the queue.
  keydown({key:" ",target:{matches:()=>false},preventDefault(){}});
  const video=el("video");
  video.getAttribute=(n:string)=>n==="src"?video.src:null; video.setAttribute=(n:string,v:string)=>{if(n==="src")video.src=v;};
  expect(el("playing").textContent).toMatch(/Playing the cut/);
  // The other page's change, and this page reloads (it got the focus back).
  served=now; focus(); await wait();
  expect(el("playing").textContent).toMatch(/Stopped: the cut has changed/);
  expect(video.paused).toBe(true);
  // b would have ended: nothing goes on to the a that was left out.
  video.currentTime=99; video.paused=false; tick(); await wait();
  expect(video.src??"").not.toBe("/media/a");
  // D acts on the line that is selected, which is the one the list shows as selected: b, where the playing was.
  keydown({key:"d",target:{matches:()=>false}}); await wait();
  expect(edits).toEqual([{op:"drop",key:"b#*",rev:"new"}]);
  expect(el("list").innerHTML).toMatch(/data-key="b#\*" class="keep sel"/);
});

