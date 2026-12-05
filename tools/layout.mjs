// Flat XZ rooms. Expand obstacles by a square enclosing the walking disc.
// A rectilinear grid through every corridor midpoint prevents tunnelling.
const pair = p => Array.isArray(p) && p.length===2 && p.every(Number.isFinite);
const box = ({center:[x,z],half:[w,h]},r=0)=>[x-w-r,z-h-r,x+w+r,z+h+r];
const hits = (a,b)=>a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];
const inside = (a,b)=>a[0]>=b[0]&&a[1]>=b[1]&&a[2]<=b[2]&&a[3]<=b[3];

function routes(bounds,blocks,points,r){
  const walls=blocks.map(b=>box(b,r));
  function axis(i){
    const cuts=[bounds[i],bounds[i+2],...walls.flatMap(b=>[b[i],b[i+2]])].sort((a,b)=>a-b);
    return [...new Set([...points.map(p=>p.at[i]),...cuts.slice(1).map((v,j)=>(v+cuts[j])/2)])].sort((a,b)=>a-b);
  }
  const xs=axis(0),zs=axis(1),w=xs.length;
  const index=([x,z])=>zs.indexOf(z)*w+xs.indexOf(x);
  const pos=i=>[xs[i%w],zs[Math.floor(i/w)]];
  const clear=([x,z],[u,v])=>{
    const edge=[Math.min(x,u),Math.min(z,v),Math.max(x,u),Math.max(z,v)];
    return inside(edge,bounds)&&!walls.some(b=>hits(edge,b));
  };
  const start=index(points[0].at), queue=[],prev=new Map();
  if(clear(pos(start),pos(start))){queue.push(start);prev.set(start,null);}
  for(let n=0;n<queue.length;n++){
    const i=queue[n];
    for(const j of [i-w,i+w,i%w?i-1:-1,i%w<w-1?i+1:-1]){
      if(j<0||j>=w*zs.length||prev.has(j)||!clear(pos(i),pos(j)))continue;
      prev.set(j,i);queue.push(j);
    }
  }
  const paths=[];
  for(const {id,at} of points){
    let i=index(at);
    if(!prev.has(i))return {error:"unreachable",target:id};
    const path=[];
    while(i!==null){
      const p=pos(i),a=path.at(-2),b=path.at(-1);
      if(a&&((a[0]===b[0]&&b[0]===p[0])||(a[1]===b[1]&&b[1]===p[1])))path.pop();
      path.push(p);i=prev.get(i);
    }
    paths.push({id,path:path.reverse()});
  }
  return {paths};
}

export function layout({bounds,radius,points,fixed=[],items=[],limit=500}){
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3]||
     !Number.isFinite(radius)||radius<0||!points?.length||!Number.isInteger(limit)||limit<1||limit>5000)
    throw Error("Expected walking bounds, radius, targets and search limit 1..5000");
  const ids=new Set();
  for(const b of [...fixed,...items,...points]){
    if(typeof b.id!=="string"||!b.id||ids.has(b.id))throw Error("Missing or duplicate id");
    ids.add(b.id);
  }
  if(ids.size>96||points.some(p=>!pair(p.at))||fixed.some(b=>!pair(b.center))||
     [...fixed,...items].some(b=>!pair(b.half)||b.half.some(x=>x<=0))||
     items.some(b=>!Array.isArray(b.candidates)||!b.candidates.length||!b.candidates.every(pair)))
    throw Error("Invalid footprints, targets or candidates (maximum 96 records)");
  const rejected=[],placed=[];
  let attempts=0,exhausted=false;
  function search(i,paths){
    if(i===items.length)return {placed:[...placed],paths};
    const {id,half,candidates}=items[i];
    for(const center of candidates){
      if(attempts>=limit){exhausted=true;break;}
      attempts++;
      const item={id,center,half},rect=box(item),others=[...fixed,...placed];
      const hit=others.find(b=>hits(rect,box(b)));
      const check=!inside(rect,bounds)?{error:"outside"}:hit?{error:"overlap",other:hit.id}:
        routes(bounds,[...others,item],points,radius);
      if(check.error){if(rejected.length<24)rejected.push({id,center,...check});continue;}
      placed.push(item);
      const result=search(i+1,check.paths);
      placed.pop();
      if(result)return result;
      if(exhausted)break;
    }
  }
  const base=routes(bounds,fixed,points,radius);
  if(base.error)return {ok:false,...base};
  const result=search(0,base.paths);
  return {ok:!!result,attempts,rejected,...(result??{error:exhausted?"limit":"no_candidate_layout"})};
}
