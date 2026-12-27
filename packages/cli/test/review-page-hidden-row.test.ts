import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("D must not edit a hidden row after toggling Only what to check", async () => {
  const html = await readFile(new URL("../src/review-page.html", import.meta.url), "utf8");
  const rows = ["keep","review"].map((state,i) => ({
    state, key: i ? "visible" : "hidden", clipId: String(i), sentenceIds: [], parts:[{start:0,end:2}],
    shots:[], takes:[], phrases:[], pauses:[], start:0, cutAt:2*i, text:state, file:"a", reason:"test"
  }));
  const elements: Record<string,any> = {};
  const el = (id:string) => elements[id] ??= {
    checked:id === "showDrop", classList:{toggle(){}}, addEventListener(){}, setAttribute(){}, pause(){}
  };
  const edits: object[] = [];
  let keydown!: (event:object) => void;
  runInNewContext(html.split("<script>")[1]!.split("</script>")[0]!, {
    document:{getElementById:el,querySelector:()=>null,addEventListener(k:string,fn:typeof keydown){if(k==="keydown") keydown=fn;}},
    window:{addEventListener(){}}, requestAnimationFrame(){},
    fetch:async (url:string, opts:any) => {
      if(url==="/api/edit") edits.push(JSON.parse(opts.body));
      return {ok:true,json:async()=>({model:{items:rows,totalSec:4},problems:[],name:"trip",media:{}})};
    }
  });
  await new Promise(r=>setImmediate(r));
  el("onlyRev").checked=true;
  el("onlyRev").onchange();
  expect(el("list").innerHTML).toContain('data-key="visible"');
  expect(el("list").innerHTML).not.toContain('data-key="hidden"');
  keydown({key:"d",target:{matches:(q:string)=>q==="input"}});
  expect(edits).not.toContainEqual({op:"drop",key:"hidden"});
});
