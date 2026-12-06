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
    if(!prev.has(i)){
      const blockedBy=blocks.filter((_,j)=>[points[0].at,at].some(([x,z])=>hits([x,z,x,z],walls[j]))).map(b=>b.id);
      return {error:"unreachable",target:id,...(blockedBy.length?{blockedBy}:{})};
    }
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
      if(check.error){if(rejected.length<24)rejected.push({id,center,...check,...(check.error==="unreachable"?{opensRoute:[id]}:{})});continue;}
      placed.push(item);
      const result=search(i+1,check.paths);
      placed.pop();
      if(result)return result;
      if(exhausted)break;
    }
  }
  const base=routes(bounds,fixed,points,radius);
  if(base.error){
    // Test a single removal at a time. Report only obstacles whose removal
    // actually reconnects every target, never an arbitrary nearby object.
    const opensRoute=[];
    if(base.error==="unreachable"){
      for(const block of fixed){
        if(!routes(bounds,fixed.filter(b=>b!==block),points,radius).error)opensRoute.push(block.id);
      }
    }
    return {ok:false,...base,opensRoute};
  }
  const result=search(0,base.paths);
  return {ok:!!result,attempts,rejected,...(result??{error:exhausted?"limit":"no_candidate_layout"})};
}

// Rules refer to earlier objects. Geometry comes from measured half extents.
export function arrange(spec){
  if(spec.floors)return buildingLayout(spec);
  if(!spec.items?.some(i=>i.rule))return layout(spec);
  const {bounds:[l,t,r,b],radius,items,fixed=[],points}=spec;
  if(![l,t,r,b].every(Number.isFinite)||l>=r||t>=b||items.length>64||items.some(i=>!pair(i.half)||i.half.some(v=>v<=0)))throw Error("Invalid room or dimensions");
  const grid=spec.grid??.25,limit=spec.limit??500;
  if(!(grid>0)||!Number.isFinite(grid)||Math.ceil((r-l)/grid)*Math.ceil((b-t)/grid)>50000||l+grid===l||t+grid===t||!Number.isInteger(limit)||limit<1||limit>5000)throw Error("Invalid grid or limit");
  let attempts=0,last;
  const chosen=[],goals=[...points],seats=[];
  function search(i){
    if(i===items.length){
      const result=layout({...spec,points:goals,items:chosen});
      if(result.ok){
        const plan={...result,points:[...goals],seats:[...seats]};
        if(spec.actors){
          try { plan.demo=rehearsal(spec,plan,spec.actors); }
          catch(error){last={error:error.message};return;}
        }
        return plan;
      }
      last=result;return;
    }
    const {id,half,rule={}}=items[i];
    const ref=[...fixed,...chosen.map(x=>({...x,center:x.candidates[0]}))].find(x=>x.id===rule.near);
    if(rule.near&&!ref)throw Error("Unknown earlier anchor "+rule.near);
    const options=[];
    if(rule.type==="along"){
      if(!ref||!(rule.fraction>=0&&rule.fraction<=1)||!(rule.gap>=0))throw Error("Expected anchor, fraction and gap");
      const sign=rule.side==="north"?-1:1;
      options.push([ref.center[0]+(2*rule.fraction-1)*ref.half[0],ref.center[1]+sign*(ref.half[1]+half[1]+rule.gap)]);
    }else if(rule.type==="free"){
      const [x,z]=ref?.center??[(l+r)/2,(t+b)/2];
      for(let a=l+half[0];a<=r-half[0];a+=grid)
        for(let c=t+half[1];c<=b-half[1];c+=grid)options.push([a,c]);
      const cost=([a,c])=>(a-x)**2+(c-z)**2;
      options.sort((a,b)=>cost(a)-cost(b));
    }else throw Error("Expected free or along");
    for(const center of options){
      if(attempts>=limit)return;
      attempts++;
      const sign=rule.side==="north"?-1:1;
      const at=[center[0],center[1]+sign*(half[1]+radius+.12)];
      chosen.push({id,half,candidates:[center]});
      if(rule.access)goals.push({id:rule.access,at});
      if(rule.seatHeight){
        if(!rule.access||rule.type!=="along"||!Number.isFinite(rule.seatHeight)||rule.seatHeight<=0)throw Error("Invalid seat");
        seats.push({id,approach:at,position:[center[0],rule.seatHeight,center[1]],forward:[0,-sign]});
      }
      const check=layout({...spec,points:goals,items:chosen});
      if(check.ok){const result=search(i+1);if(result)return result;}
      else last=check;
      chosen.pop();if(rule.access)goals.pop();if(rule.seatHeight)seats.pop();
    }
  }
  const result=search(0);
  return result?{...result,attempts}:{ok:false,error:attempts>=limit?"limit":"no_candidate_layout",attempts,last};
}

// Each moving actor follows its own checked route. Reject any overlapping
// swept discs, including crossings between samples. Seat transfer is explicit.
export function rehearsal(spec,plan,assignments,speed=1.2){
  if(!(speed>0&&Number.isFinite(speed)))throw Error("Invalid speed");
  const taken=new Set(),blocked=[...(spec.fixed??[]),...plan.placed];
  if(!assignments.length||new Set(assignments.map(a=>a.start)).size!==assignments.length)throw Error("Expected distinct actor starts");
  const tracks=assignments.map(({start,seat})=>{
    if(taken.has(seat))throw Error("Occupied seat "+seat);
    taken.add(seat);
    const target=plan.seats.find(s=>s.id===seat);
    const origin=plan.points.find(p=>p.id===start);
    if(!target||!origin)throw Error("Missing start or seat");
    const result=routes(spec.bounds,blocked,[origin,{id:seat,at:target.approach}],spec.radius);
    if(result.error)throw Error("No approach to "+seat);
    const path=result.paths[1].path,frames=[path[0]];
    for(const end of path.slice(1)){
      const a=frames.at(-1),n=Math.ceil(Math.hypot(end[0]-a[0],end[1]-a[1])*30/speed);
      if(n+frames.length>30000)throw Error("Route too long");
      for(let k=1;k<=n;k++)frames.push(a.map((v,j)=>v+(end[j]-v)*k/n));
    }
    const [x,,z]=target.position;
    const transfer=[Math.min(x,target.approach[0]),Math.min(z,target.approach[1]),Math.max(x,target.approach[0]),Math.max(z,target.approach[1])];
    if(blocked.some(o=>o.id!==seat&&hits(transfer,box(o,spec.radius))))throw Error("Blocked seat transfer");
    return {start,seat,walk:frames};
  });
  const duration=Math.max(...tracks.map(t=>t.walk.length))+20;
  const at=(t,k)=>{
    if(k<t.walk.length)return t.walk[k];
    const s=plan.seats.find(s=>s.id===t.seat),f=Math.min(1,(k-t.walk.length+1)/20);
    return s.approach.map((v,j)=>v+(s.position[j*2]-v)*f);
  };
  let minimum=null;
  for(let i=0;i<tracks.length;i++)for(const other of tracks.slice(0,i)){
    const delta=k=>at(tracks[i],k).map((v,j)=>v-at(other,k)[j]);
    for(let k=1;k<duration;k++){
      const a=delta(k-1),v=delta(k).map((x,j)=>x-a[j]);
      const f=Math.max(0,Math.min(1,-(a[0]*v[0]+a[1]*v[1])/(v[0]**2+v[1]**2||1)));
      const d=Math.hypot(a[0]+f*v[0],a[1]+f*v[1]);
      if(d<2*spec.radius)throw Error("Actors collide at tick "+k);
      minimum=Math.min(minimum??Infinity,d);
    }
  }
  return {hz:30,transferTicks:20,minimum,tracks};
}

// Floors are independent obstacle planes. Only explicit connectors permit
// changing elevation, even where two floor plans coincide in XZ.
export function buildingLayout({floors,links,start,radius,height,maxRise,maxGrade,minTread}){
  const positive=n=>Number.isFinite(n)&&n>0;
  const valid=id=>typeof id==="string"&&id.length>0&&!id.includes("/");
  if(!Array.isArray(floors)||!floors.length||floors.length>32||!Array.isArray(links)||links.length>128||
     ![radius,height,maxRise,maxGrade,minTread].every(positive))throw Error("Expected floors, links and positive actor dimensions");
  const nodes=new Map(),graph=new Map(),plans=[],seen=new Set();
  const length=path=>path.slice(1).reduce((n,p,i)=>n+Math.hypot(...p.map((v,k)=>v-path[i][k])),0);
  function connect(a,b,path,link){
    const cost=length(path);
    graph.get(a).push({to:b,path,cost,link});
    graph.get(b).push({to:a,path:[...path].reverse(),cost,link});
  }
  for(const floor of floors){
    if(!valid(floor.id)||seen.has(floor.id)||!Number.isFinite(floor.y)||floor.actors||floor.floors)
      throw Error("Expected unique floor ID, elevation and single-floor geometry");
    seen.add(floor.id);
    const plan=arrange({...floor,radius});
    if(!plan.ok)return {ok:false,error:"floor",floor:floor.id,reason:plan};
    const points=plan.points??floor.points;
    const xyz=([x,z])=>[x,floor.y,z];
    const key=id=>floor.id+"/"+id;
    for(const p of points){
      if(!valid(p.id))throw Error("Invalid floor waypoint");
      nodes.set(key(p.id),xyz(p.at));
      graph.set(key(p.id),[]);
    }
    const blocks=[...(floor.fixed??[]),...plan.placed];
    // A route via the first waypoint can double back through a doorway.
    // Compute each pair directly on the same expanded obstacle grid.
    for(let i=0;i<points.length-1;i++){
      const ordered=[points[i],...points.slice(i+1),...points.slice(0,i)];
      const {paths}=routes(floor.bounds,blocks,ordered,radius);
      for(const p of paths.slice(1,points.length-i))connect(key(points[i].id),key(p.id),p.path.map(xyz));
    }
    plans.push({id:floor.id,y:floor.y,placed:plan.placed,
      seats:(plan.seats??[]).map(s=>({...s,approach:xyz(s.approach),
        position:[s.position[0],floor.y+s.position[1],s.position[2]]}))});
  }
  if(!nodes.has(start))throw Error("Unknown building start");
  const ids=new Set();
  for(const l of links){
    const a=nodes.get(l.from),b=nodes.get(l.to);
    if(!valid(l.id)||ids.has(l.id)||!a||!b||a[1]===b[1]||!positive(l.width)||!positive(l.clearance))
      throw Error("Invalid connector or landing");
    ids.add(l.id);
    const fail=(error,actual,required)=>({ok:false,error,link:l.id,actual,required});
    if(l.width<2*radius)return fail("width",l.width,2*radius);
    if(l.clearance<height)return fail("clearance",l.clearance,height);
    const run=Math.hypot(b[0]-a[0],b[2]-a[2]),rise=Math.abs(b[1]-a[1]);
    const path=[a];
    if(l.kind==="stairs"){
      if(!Number.isInteger(l.steps)||l.steps<1||l.steps>512)throw Error("Invalid step count");
      if(rise/l.steps>maxRise+1e-9)return fail("rise",rise/l.steps,maxRise);
      if(run/l.steps+1e-9<minTread)return fail("tread",run/l.steps,minTread);
      // Support samples along the controller's continuous stair ramp.
      for(let i=1;i<l.steps;i++)path.push(a.map((x,j)=>x+(b[j]-x)*i/l.steps));
    }else if(l.kind==="ramp"){
      if(!run||rise>maxGrade*run+1e-9)return fail("ramp_run",run,rise/maxGrade);
    }else throw Error("Expected stairs or ramp");
    path.push(b);
    connect(l.from,l.to,path,l.id);
  }
  const distance=new Map([[start,0]]),previous=new Map(),pending=new Set([start]);
  while(pending.size){
    let u;
    for(const id of pending)if(u===undefined||distance.get(id)<distance.get(u))u=id;
    pending.delete(u);
    for(const edge of graph.get(u)){
      const d=distance.get(u)+edge.cost;
      if(d>=(distance.get(edge.to)??Infinity))continue;
      distance.set(edge.to,d);
      previous.set(edge.to,{from:u,edge});
      pending.add(edge.to);
    }
  }
  const paths=[];
  for(const id of nodes.keys()){
    if(!distance.has(id))return {ok:false,error:"disconnected",target:id};
    const edges=[];
    for(let p=id;p!==start;){
      const {from,edge}=previous.get(p);edges.push(edge);p=from;
    }
    edges.reverse();
    paths.push({id,metres:distance.get(id),links:edges.flatMap(e=>e.link?[e.link]:[]),
      path:[nodes.get(start),...edges.flatMap(e=>e.path.slice(1))]});
  }
  return {ok:true,floors:plans,paths};
}
