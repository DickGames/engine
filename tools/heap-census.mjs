// Keep raw snapshots (including page strings) in memory only. Aggregate by
// V8 node kind and object class. Native backing stores are separate from JS.
export async function census(cdp){
  const chunks=[];
  const receive=({chunk})=>chunks.push(chunk);
  cdp.on("HeapProfiler.addHeapSnapshotChunk",receive);
  try{
    await cdp.send("HeapProfiler.takeHeapSnapshot",{reportProgress:false});
  }finally{cdp.off("HeapProfiler.addHeapSnapshotChunk",receive)}
  const {snapshot:{meta},nodes,strings}=JSON.parse(chunks.join(""));
  const fields=meta.node_fields, type=fields.indexOf("type"),name=fields.indexOf("name"),
    size=fields.indexOf("self_size");
  const totals=new Map();
  for(let i=0;i<nodes.length;i+=fields.length){
    const kind=meta.node_types[type][nodes[i+type]];
    const label=kind==="object"||kind==="native"?kind+" "+strings[nodes[i+name]]:kind;
    if(!totals.has(label))totals.set(label,{count:0,bytes:0});
    const row=totals.get(label);
    row.count++;
    row.bytes+=nodes[i+size];
  }
  return totals;
}

export function growth(before,after){
  const rows=[];
  for(const label of new Set([...before.keys(),...after.keys()])){
    const a=before.get(label),b=after.get(label);
    rows.push({label,count:(b?.count??0)-(a?.count??0),bytes:(b?.bytes??0)-(a?.bytes??0)});
  }
  return rows.filter(r=>r.bytes||r.count).sort((a,b)=>b.bytes-a.bytes);
}
