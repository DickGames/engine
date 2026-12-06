import {districtCache} from "./district-cache.mjs";
import { resourceStream } from "./resource-stream.mjs";

const keyPattern = /^[a-f0-9]{64}\.(json|glb|bin)$/;
const idPattern = /^[A-Za-z0-9_-]{1,96}$/;
export function validateDistricts(world) {
  if (world?.version !== 1 || typeof world.id !== "string" || !idPattern.test(world.id ?? "") ||
      !Number.isSafeInteger(world.revision) || world.revision < 0 ||
      !Array.isArray(world.districts)) throw Error("Invalid district manifest");
  const ids = new Set();
  for (const d of world.districts) {
    if (typeof d.id !== "string" || !idPattern.test(d.id) || ids.has(d.id))
      throw Error("Invalid or duplicate district ID");
    ids.add(d.id);
    const {bounds:b,entry:p} = d;
    if (!Array.isArray(b) || b.length!==4 || !b.every(Number.isFinite) ||
        !(b[0]<b[2] && b[1]<b[3]) || !Array.isArray(p) || p.length!==3 ||
        !p.every(Number.isFinite) || p[0]<b[0] || p[0]>b[2] || p[2]<b[1] || p[2]>b[3])
      throw Error("Invalid bounds or entry: "+d.id);
    for (const tier of ["required","far","detail"]) {
      if (!Array.isArray(d[tier]) || (tier==="required" && !d[tier].length))
        throw Error("Invalid district tier: "+tier);
      for (const key of d[tier]) {
        const bytes=world.resources?.[key]?.bytes;
        if (typeof key!=="string" || !keyPattern.test(key) || !Number.isSafeInteger(bytes) || bytes<0)
          throw Error("Missing or invalid resource: "+key);
      }
    }
    const grouped=new Set();
    if (d.groups!==undefined && !Array.isArray(d.groups)) throw Error("Invalid district groups");
    for(const g of d.groups??[]){
      if(!d.far.includes(g.asset)||!g.asset.endsWith(".glb")||!Number.isFinite(g.distance)||g.distance<=0||
         !Number.isFinite(g.hysteresis)||g.hysteresis<0||g.hysteresis>=1||
         !Array.isArray(g.members)||g.members.length<2)throw Error("Invalid district group");
      for(const m of g.members){
        if(typeof m.id!=="string"||!m.id||grouped.has(m.id)||!d.detail.includes(m.asset)||
           !["position","rotation","scale","color"].every(k=>Array.isArray(m[k])&&
             m[k].length===(k==="rotation"||k==="color"?4:3)&&m[k].every(Number.isFinite)))
          throw Error("Invalid or duplicate district group member");
        grouped.add(m.id);
      }
    }
    if (!d.required.includes(d.scene)) throw Error("Missing required scene: "+d.id);
  }
  if (!ids.has(world.start)) throw Error("Unknown start district");
  return world;
}

async function digestHex(bytes) {
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  return Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("");
}

export async function districtRelease(world) {
  validateDistricts(world);
  const bytes=new TextEncoder().encode(JSON.stringify(world));
  return {world:world.id,manifest:await digestHex(bytes)+".json",bytes:bytes.length};
}

export async function restoreDistrict(base,ref,latest=false,signal) {
  if (!ref || !idPattern.test(ref.id) || typeof ref.id!=="string" ||
      !keyPattern.test(ref.manifest) || !ref.manifest.endsWith(".json") ||
      !Number.isSafeInteger(ref.bytes) || ref.bytes<1) throw Error("Invalid district checkpoint");
  let world;
  if (latest) {
    const response=await fetch(base,{cache:"no-cache",signal});
    if (!response.ok) throw Error("District manifest unavailable");
    world=validateDistricts(await response.json());
  } else {
    const data=await fetchDistrictResource(base,ref.manifest,signal,ref.bytes);
    world=validateDistricts(JSON.parse(new TextDecoder().decode(data)));
  }
  if (world.id!==ref.world || !world.districts.some(d=>d.id===ref.id))
    throw Error("Checkpoint world or district no longer available");
  return world;
}

export async function verifyDistrictBytes(key,bytes) {
  if (!keyPattern.test(key) || !key.startsWith(await digestHex(bytes)+"."))
    throw Error("District resource hash mismatch");
}

export async function fetchDistrictResource(base,key,signal,expectedBytes) {
  if (!keyPattern.test(key)) throw Error("Invalid resource key");
  const response=await fetch(new URL("objects/"+key,base),{signal});
  if (!response.ok) throw Error("District fetch failed: "+response.status);
  const bytes=new Uint8Array(await response.arrayBuffer());
  if (bytes.length!==expectedBytes) throw Error("District resource size mismatch");
  await verifyDistrictBytes(key,bytes);
  return bytes;
}

// The host installs each shared payload once. activate must synchronously
// confirm collision readiness. Pin the occupied floor with standOn after moving.
export function districtStream(manifest,options) {
  const world=validateDistricts(manifest);
  const districts=new Map(world.districts.map(d=>[d.id,d]));
  const resident=new Map(), active=new Set();
  const {install,unload,activate,deactivate,budget=Infinity,
    load=(key,signal)=>fetchDistrictResource(options.base,key,signal,world.resources[key].bytes)}=options;
  if (![install,unload,activate,deactivate].every(f=>typeof f==="function") || !(budget>=0))
    throw Error("Expected lifecycle callbacks and a nonnegative byte budget");
  // Reserve decoded CPU/GPU costs when the host knows them. File sizes
  // remain the independent transfer estimate and integrity check.
  const costs=new Map();
  const cost=key=>{
    if (!costs.has(key)) {
      const bytes=world.resources[key].bytes;
      const estimate=options.estimateBytes ? options.estimateBytes(key,bytes) : bytes;
      if (!Number.isSafeInteger(estimate) || estimate<0) throw Error("Invalid district byte estimate: "+key);
      costs.set(key,estimate);
    }
    return costs.get(key);
  };
  let disposed=false,standing;
  const baseKeys=new Set(options.baseCacheBytes?
    world.districts.flatMap(d=>[...d.required,...d.far]):[]);
  const cache=districtCache(options.cacheBytes,options.baseCacheBytes,k=>baseKeys.has(k));
  async function cachedLoad(key,signal){
    const existing=cache.recall(key);
    if(existing)return existing;
    const bytes=await load(key,signal);
    if(signal.aborted)return bytes;
    if(options.load){
      if(!(bytes instanceof Uint8Array)||bytes.byteLength!==world.resources[key].bytes)
        throw Error("Invalid cached district payload: "+key);
      await verifyDistrictBytes(key,bytes);
    }
    if(!signal.aborted)cache.remember(key,bytes);
    return bytes;
  }
  const queue=resourceStream({...options,load:options.cacheBytes?cachedLoad:load,budget:Infinity,externalResidency:false,idleMs:0,
    cost,transferSize:key=>cache.has(key)?0:world.resources[key].bytes,
    install(key,value) {
      const handle=install(key,value);
      if (handle===false) return false;
      if (handle?.then) throw Error("District installation must be synchronous");
      resident.set(key,handle);
    },
    unload(key) {
      const handle=resident.get(key);
      resident.delete(key);
      unload(key,handle);
    }
  });
  function leave(id) {
    deactivate(districts.get(id));
    active.delete(id);
  }
  function update({support=[],visible=[],detail=[]},now) {
    if (disposed) throw Error("District stream disposed");
    const owners=new Map(), skipped=[];
    let reserved=0;
    function include(ids,tier,mandatory=false) {
      for (const id of new Set(ids)) {
        const d=districts.get(id);
        if (!d) throw Error("Unknown district: "+id);
        const keys=[...new Set(d[tier])];
        const extra=keys.reduce((n,k)=>n+(owners.has(k)?0:cost(k)),0);
        if (!mandatory && reserved+extra>budget) {
          skipped.push({id,tier,extra});
          continue;
        }
        reserved+=extra;
        for (const k of keys) {
          if (!owners.has(k)) owners.set(k,new Set());
          owners.get(k).add(id);
        }
      }
    }
    const needed=new Set(standing===undefined ? support : [standing,...support]);
    include(needed,"required",true);
    const urgent=new Set(owners.keys());
    const views=new Set([...visible,...detail]);
    include(views,"far");
    include([...detail].filter(id=>districts.get(id).far.every(k=>owners.get(k)?.has(id))),"detail");
    for (const id of active) if (!needed.has(id)) leave(id);
    queue.update(owners.keys(),now,urgent);
    for (const id of needed) {
      const d=districts.get(id);
      if (!active.has(id) && d.required.every(k=>resident.has(k)) &&
          activate(d,k=>resident.get(k))===true) active.add(id);
    }
    const complete=(d,tier)=>d[tier].every(k=>owners.get(k)?.has(d.id) && resident.has(k));
    const visuals=Array.from(views,id=>{
      const d=districts.get(id);
      const far=complete(d,"far");
      return {id,level:far ? (detail.includes(id) && complete(d,"detail") ? "detail" : "far") : "pending"};
    });
    const transferBytes=[...owners.keys()].reduce((n,k)=>n+world.resources[k].bytes,0);
    return {visuals,standing,transferBytes,ready:[...active],reserved,overBudget:Math.max(0,reserved-budget),skipped,
      ...queue.stats,cache:cache.stats,pressure:queue.pressure,resources:Array.from(owners,([key,ids])=>({
        key,owners:[...ids],bytes:world.resources[key].bytes,estimatedBytes:cost(key),resident:resident.has(key)
      }))};
  }
  return {update,get:key=>resident.get(key),canEnter:id=>active.has(id),
    // Commit after a successful host movement. Until then, even an entirely
    // different prediction cannot evict the floor under the actor.
    standOn(id) {
      if (disposed || !active.has(id)) return false;
      standing=id;
      return true;
    },
    releaseSupport(){standing=undefined;},
    dispose(){
    standing=undefined;
    for (const id of active) leave(id);
    queue.dispose();
    cache.resize(0);
    disposed=true;
  }};
}

// XZ distances are in world units. Predict support independently of visibility.
// Retain additional actors explicitly when more than one floor must stay pinned.
export function planDistricts(world,{position,velocity=[0,0],ahead=1,
  supportRadius=1,visibleRadius=120,detailRadius=30,retain=[],destination}) {
  if (![position,velocity].every(v=>Array.isArray(v) && v.length===2 && v.every(Number.isFinite)) ||
      ![ahead,supportRadius,visibleRadius,detailRadius].every(n=>Number.isFinite(n)&&n>=0) ||
      detailRadius>visibleRadius) throw Error("Invalid district planning parameters");
  const predicted=position.map((x,i)=>x+velocity[i]*ahead);
  function distance([x,z],[x0,z0,x1,z1]) {
    return Math.hypot(Math.max(x0-x,0,x-x1),Math.max(z0-z,0,z-z1));
  }
  // Exact distance from the swept centre segment to the rectangle. The
  // nearest pair is an endpoint, a corner projection, or an intersection.
  function swept(bounds) {
    const delta=predicted.map((v,i)=>v-position[i]);
    const length2=delta[0]**2+delta[1]**2;
    if (!length2) return distance(position,bounds);
    let enter=0,exit=1;
    for (let i=0;i<2;i++) {
      if (!delta[i]) {
        if (position[i]<bounds[i] || position[i]>bounds[i+2]) exit=-1;
        continue;
      }
      const a=(bounds[i]-position[i])/delta[i],b=(bounds[i+2]-position[i])/delta[i];
      enter=Math.max(enter,Math.min(a,b));
      exit=Math.min(exit,Math.max(a,b));
    }
    if (enter<=exit) return 0;
    let best=Math.min(distance(position,bounds),distance(predicted,bounds));
    for (const x of [bounds[0],bounds[2]]) for (const z of [bounds[1],bounds[3]]) {
      const dx=x-position[0],dz=z-position[1];
      const t=Math.max(0,Math.min(1,(dx*delta[0]+dz*delta[1])/length2));
      best=Math.min(best,Math.hypot(dx-t*delta[0],dz-t*delta[1]));
    }
    return best;
  }
  const ranked=world.districts.map(d=>({id:d.id,here:distance(position,d.bounds),swept:swept(d.bounds),
    next:distance(predicted,d.bounds)})).sort((a,b)=>a.here-b.here || a.next-b.next);
  const near=(radius,predict)=>ranked.filter(d=>d.here<=radius || (predict && d.swept<=radius)).map(d=>d.id);
  const target=destination===undefined?[]:[destination];
  const unique=ids=>[...new Set(ids)];
  return {support:unique([...retain,...near(supportRadius,false),...target,...near(supportRadius,true)]),
    visible:unique([...target,...near(visibleRadius,true)]),
    detail:unique([...target,...near(detailRadius,false)])};
}

// Group membership is a rendering optimization only. Revalidate against the
// live simulation, including overrides, before hiding any original instance.
export function districtGroups(district,address){
  const close=(a,b)=>a?.length===b.length && b.every((x,i)=>Math.abs(a[i]-x)<=1e-5);
  return (district.groups??[]).map(({asset,members,distance,hysteresis})=>({
    href:new URL(asset,address).href,members,far:undefined,showing:false,
    choose(byId,eye,full){
      let nearest=Infinity;
      for(const m of members){
        const e=byId.get(m.id);
        if(!e?.visible||e.asset!==m.asset||e.animation||
          !["position","rotation","scale","color"].every(k=>close(e[k],m[k]))){
          this.far=undefined;
          return "invalid";
        }
        nearest=Math.min(nearest,Math.hypot(...m.position.map((x,i)=>x-eye[i])));
      }
      const threshold=distance*(this.far===undefined?1:this.far?1-hysteresis:1+hysteresis);
      this.far=nearest>threshold;
      return !full&&this.far?"far":"near";
    }
  }));
}

// A physics-only consumer for an embedded Game. Each immutable scene contributes
// one set of static solids, even if several districts refer to the same object.
export function districtSupportStream(manifest,game,options={}) {
  const world=validateDistricts(manifest);
  for(const d of world.districts)if(d.required.some(k=>k!==d.scene))
    throw Error("Custom support payloads require districtStream activation: "+d.id);
  const identity=game.support_world_id();
  const current=()=>game.support_world_id()===identity;
  const decoder=new TextDecoder("utf-8",{fatal:true});
  const stream=districtStream(world,{
    ...options,
    install(key,bytes){
      if(!current())throw Error("Support world replaced");
      return game.install_support(key,decoder.decode(bytes));
    },
    unload(key){if(current())game.remove_support(key)},
    activate:()=>current(),deactivate(){}
  });
  return {
    update(support,now){
      if(!current()){
        stream.dispose();
        throw Error("Support world replaced. Create a new districtSupportStream");
      }
      return stream.update({support},now);
    },
    canEnter:id=>current()&&stream.canEnter(id),
    standOn:id=>current()&&stream.standOn(id),
    releaseSupport:stream.releaseSupport,
    dispose:stream.dispose
  };
}

// One queue owns the immutable scene bytes and meshes. Physics residency follows
// support demand independently of visual tiers. The host owns live delta slots.
export function districtWorldStream(manifest,game,viewer,options={}) {
  const world=validateDistricts(manifest);
  const districts=new Map(world.districts.map(d=>[d.id,d]));
  const scenes=new Set(world.districts.map(d=>d.scene));
  for(const d of districts.values())if(d.required.some(k=>k!==d.scene))
    throw Error("Custom support payloads require districtStream activation: "+d.id);
  const identity=game.support_world_id(),current=()=>game.support_world_id()===identity;
  const refs=new Map(),decoder=new TextDecoder("utf-8",{fatal:true});
  const mesh=key=>"@district/"+key;
  const residentMeshes=new Map();
  let signature="",layer="[]",drawCount=0,meshSourceBytes=0,disposed=false;
  const stream=districtStream(world,{
    ...options,
    install(key,bytes){
      if(scenes.has(key)){
        const source=decoder.decode(bytes);
        return {source,draws:JSON.parse(game.static_draws(source))};
      }
      if(!key.endsWith(".glb"))throw Error("Expected district mesh: "+key);
      viewer.install_glb(mesh(key),bytes);
      residentMeshes.set(key,bytes);
      meshSourceBytes+=bytes.byteLength;
      return mesh(key);
    },
    unload(key){
      if(!residentMeshes.has(key))return;
      meshSourceBytes-=residentMeshes.get(key).byteLength;
      residentMeshes.delete(key);
      viewer.unload_glb(mesh(key));
    },
    activate(d,get){
      const n=refs.get(d.scene)??0;
      if(!n)game.install_support(d.scene,get(d.scene).source);
      refs.set(d.scene,n+1);
      return true;
    },
    deactivate(d){
      const n=refs.get(d.scene)-1;
      if(n)refs.set(d.scene,n);
      else{
        refs.delete(d.scene);
        if(current())game.remove_support(d.scene);
      }
    }
  });
  function dispose(){
    if(disposed)return;
    disposed=true;
    viewer.set_static_draws("[]");
    layer="[]";
    stream.dispose();
  }
  function update(demand,now){
    if(!current()){dispose();throw Error("Support world replaced. Create a new districtWorldStream")}
    const report=stream.update(demand,now);
    const pages=new Map();
    for(const {id,level} of report.visuals){
      const d=districts.get(id);
      if(!stream.get(d.scene))continue;
      const old=pages.get(d.scene);
      if(!old||level==="detail"||(level==="far"&&old.level==="pending"))pages.set(d.scene,{d,level});
    }
    const next=JSON.stringify([...pages.values()].map(({d,level})=>[d.id,level]));
    if(next!==signature){
      const draws=[];
      for(const [key,{d,level}] of pages){
        const overrides=new Map();
        if(level==="far")for(const group of d.groups??[]){
          group.members.forEach((m,i)=>overrides.set(m.id,i===0?group.asset:null));
        }
        for(const e of stream.get(key).draws){
          if(!e.visible||(level==="pending"&&e.asset))continue;
          const asset=overrides.has(e.id)?overrides.get(e.id):
            (level==="far"&&e.lod?e.lod.asset:e.asset);
          if(overrides.has(e.id)&&!asset)continue;
          if(asset&&!stream.get(asset))throw Error("Missing resident mesh: "+asset);
          draws.push({...e,id:"@district/"+key+"/"+e.id,asset:asset?mesh(asset):undefined,lod:undefined});
        }
      }
      const json=JSON.stringify(draws);
      viewer.set_static_draws(json);
      layer=json;
      drawCount=draws.length;
      signature=next;
    }
    return {...report,drawCount,meshSourceBytes};
  }
  // The host owns both viewers. A failed replacement leaves the old binding intact.
  function replaceViewer(next){
    if(disposed||!current()||next===viewer)throw Error("Expected a fresh viewer and live world");
    const added=[];
    try{
      for(const [key,bytes] of residentMeshes){
        next.install_glb(mesh(key),bytes);
        added.push(key);
      }
      next.set_static_draws(layer);
    }catch(error){
      for(const key of added)next.unload_glb(mesh(key));
      throw error;
    }
    viewer=next;
  }
  return {update,dispose,replaceViewer,releaseSupport:stream.releaseSupport,
    canEnter:id=>current()&&stream.canEnter(id),standOn:id=>current()&&stream.standOn(id)};
}

// Clip one intended XZ step to the union of installed district rectangles.
// A square footprint conservatively encloses a round character. Internal seams
// must not be inset independently or adjoining districts could never be crossed.
export function supportedStep(world,{position,delta,radius,ready}){
  if(![position,delta].every(v=>Array.isArray(v)&&v.length===2&&v.every(Number.isFinite))||
     !Number.isFinite(radius)||radius<=0||!ready||typeof ready[Symbol.iterator]!=="function")
    throw Error("Invalid district step");
  const active=ready instanceof Set?ready:new Set(ready);
  const end=position.map((p,i)=>p+delta[i]);
  const low=position.map((p,i)=>Math.min(p,end[i])-radius);
  const high=position.map((p,i)=>Math.max(p,end[i])+radius);
  if(![...low,...high].every(Number.isFinite)||low.some((v,i)=>v>=high[i]))
    throw Error("Invalid swept bounds");
  const boxes=world.districts.filter(d=>active.has(d.id)).map(d=>d.bounds)
    .filter(b=>b[0]<high[0]&&b[2]>low[0]&&b[1]<high[1]&&b[3]>low[1])
    .sort((a,b)=>a[1]-b[1]);
  const cuts=[...new Set([low[0],high[0],...boxes.flatMap(b=>[b[0],b[2]])
    .filter(x=>x>low[0]&&x<high[0])])].sort((a,b)=>a-b);
  let fraction=1,covered=true;
  // Entering an open gap expanded by the radius is exactly when the footprint
  // starts protruding. Tangency is safe, including motion along the outer edge.
  function gap(x0,z0,x1,z1){
    let enter=-Infinity,exit=Infinity;
    for(let i=0;i<2;i++){
      const lo=(i?z0:x0)-radius,hi=(i?z1:x1)+radius;
      if(!delta[i]){
        if(position[i]<=lo||position[i]>=hi)return;
        continue;
      }
      const a=(lo-position[i])/delta[i],b=(hi-position[i])/delta[i];
      enter=Math.max(enter,Math.min(a,b));
      exit=Math.min(exit,Math.max(a,b));
    }
    if(enter>=exit||exit<=0||enter>=1)return;
    if(enter<0)covered=false;
    fraction=Math.min(fraction,Math.max(0,enter));
  }
  for(let i=1;i<cuts.length;i++){
    const left=cuts[i-1],right=cuts[i];
    let z=low[1];
    for(const b of boxes){
      if(b[0]>=right||b[2]<=left||b[3]<=z)continue;
      if(b[1]>z)gap(left,z,right,b[1]);
      z=Math.max(z,b[3]);
      if(z>=high[1])break;
    }
    if(z<high[1])gap(left,z,right,high[1]);
  }
  return {covered,fraction,delta:delta.map(v=>fraction?v*fraction:0)};
}
