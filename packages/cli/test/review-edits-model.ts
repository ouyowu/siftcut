// 与 SiftCut 无依赖。每个元素是一行，口播 s2 占两个连续片段。
export type Row = {
  id:string; parts:number; start:number; title?:string; fade?:number; removed?:string;
};
export type Step =
  | {op:"drop"|"keep"; id:string; remote:boolean}
  | {op:"move"; id:string; after:string|null; remote:boolean}
  | {op:"replace"; id:string; start:number};

export function initial(speech:boolean):Row[] {
  return [..."abcdef"].map((letter,i)=>({
    id:speech?"s"+(i+1):letter, parts:speech && i===1?2:1, start:1,
    title:i===0?"Start":i===2?"Beach":undefined,
    fade:i===1?0.4:i===4?0.2:undefined,
  }));
}

// 原表不变。剪短失败用例时重新判断每一步是否仍合法、无歧义。
export function next(input:Row[], step:Step):Row[] | undefined {
  const rows=input.map(r=>({...r}));
  const i=rows.findIndex(r=>r.id===step.id);
  const row=rows[i]!;
  if(!!row.removed !== (step.op==="keep")) return;
  switch(step.op) {
    case "drop": row.removed="skip "+row.id; break;
    case "keep": delete row.removed; break;
    case "replace":
      if(row.start===step.start) return;
      row.start=step.start;
      break;
    case "move": {
      rows.splice(i,1);
      const j=step.after===null?0:rows.findIndex(r=>r.id===step.after&&!r.removed)+1;
      // 目标空隙里有被剔除的行时，恢复前后顺序尚未裁定。
      if((step.after!==null&&!j) || j===i || rows[j]?.removed) return;
      rows.splice(j,0,row);
      break;
    }
  }
  // 章首被剔除时暂由下一行承接。避开整章消失、多个章首挤到同一行。
  let pending=false;
  for(const r of rows) {
    if(pending && r.title) return;
    if(r.title) pending=true;
    if(!r.removed) pending=false;
  }
  if(!pending) return rows;
}

export function expected(rows:Row[], speech:boolean) {
  const order:string[]=[], chapters:[number,string][]=[], fades:[number,string,number][]=[];
  const dropped:string[]=[];
  for(const r of rows) {
    if(r.title) chapters.push([order.length,r.title]);
    if(r.removed) {
      dropped.push([r.id,r.removed,...(speech?[]:[r.start,r.start+1])].join("/"));
      continue;
    }
    // 所有入点、出点都预留足够余量，只有第一段无法叠化。
    if(order.length && r.fade) fades.push([order.length,"dissolve",r.fade]);
    for(let i=0;i<r.parts;i++) order.push(speech?r.id:[r.id,r.start,r.start+1].join("/"));
  }
  const records=rows.filter(r=>r.removed).map(r=>[r.id,r.removed].join("/")).sort();
  return {order,chapters,fades,dropped:dropped.sort(),records};
}

export function generate(seed:number,speech:boolean):Step[] {
  let state=seed;
  function pick<T>(items:T[]):T {
    state=(Math.imul(1664525,state)+1013904223)>>>0;
    return items[Math.floor(state/4294967296*items.length)]!;
  }
  let rows=initial(speech);
  const result:Step[]=[];
  function add(step:Step) {
    rows=next(rows,step)!;
    result.push(step);
  }
  for(let i=0;i<8;i++) {
    const candidates:Step[]=[];
    const remote=pick([false,true]);
    for(const r of rows) {
      const id=r.id;
      if(r.removed) { candidates.push({op:"keep",id,remote}); continue; }
      if(rows.filter(x=>x.removed).length<3) candidates.push({op:"drop",id,remote});
      for(const after of [null,...rows.map(x=>x.id)]) candidates.push({op:"move",id,after,remote});
      // 在同一素材中换另一个 1 秒区间，排除原素材整条退出的额外语义。
      if(!speech) candidates.push({op:"replace",id,start:r.start===1?2:1});
    }
    const legal=candidates.filter(step=>next(rows,step));
    const op=pick([...new Set(legal.map(x=>x.op))]);
    add(pick(legal.filter(x=>x.op===op)));
  }
  while(rows.some(r=>r.removed)) add({op:"keep",id:pick(rows.filter(r=>r.removed)).id,remote:pick([true,false])});
  return result;
}

// 按长度从小到大枚举原失败前缀的子序列，最多 11 步。
export function* subsets(steps:Step[],size:number,offset=0):Generator<Step[]> {
  if(!size) {yield []; return;}
  for(let i=offset;i<=steps.length-size;i++)
    for(const tail of subsets(steps,size-1,i+1)) yield [steps[i]!,...tail];
}
