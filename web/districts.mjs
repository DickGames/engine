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

export async function restoreDistrict(base,ref,latest=false) {
  if (!ref || !idPattern.test(ref.id) || typeof ref.id!=="string" ||
      !keyPattern.test(ref.manifest) || !ref.manifest.endsWith(".json") ||
      !Number.isSafeInteger(ref.bytes) || ref.bytes<1) throw Error("Invalid district checkpoint");
  let world;
  if (latest) {
    const response=await fetch(base,{cache:"no-cache"});
    if (!response.ok) throw Error("District manifest unavailable");
    world=validateDistricts(await response.json());
  } else {
    const data=await fetchDistrictResource(base,ref.manifest,undefined,ref.bytes);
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
// confirm collision readiness. Keep the previous support district requested
// until the host has moved the actor to a ready destination.
export function districtStream(manifest,options) {
  const world=validateDistricts(manifest);
  const districts=new Map(world.districts.map(d=>[d.id,d]));
  const resident=new Map(), active=new Set();
  const {install,unload,activate,deactivate,budget=Infinity,
    load=(key,signal)=>fetchDistrictResource(options.base,key,signal,world.resources[key].bytes)}=options;
  if (![install,unload,activate,deactivate].every(f=>typeof f==="function") || !(budget>=0))
    throw Error("Expected lifecycle callbacks and a nonnegative byte budget");
  let disposed=false;
  const queue=resourceStream({...options,load,budget:Infinity,externalResidency:false,idleMs:0,
    cost:key=>world.resources[key].bytes,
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
        const extra=keys.reduce((n,k)=>n+(owners.has(k)?0:world.resources[k].bytes),0);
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
    const needed=new Set(support);
    include(needed,"required",true);
    const views=new Set([...visible,...detail]);
    include(views,"far");
    include(detail,"detail");
    for (const id of active) if (!needed.has(id)) leave(id);
    queue.update(owners.keys(),now);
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
    return {visuals,ready:[...active],reserved,overBudget:Math.max(0,reserved-budget),skipped,
      ...queue.stats,resources:Array.from(owners,([key,ids])=>({
        key,owners:[...ids],bytes:world.resources[key].bytes,resident:resident.has(key)
      }))};
  }
  return {update,get:key=>resident.get(key),canEnter:id=>active.has(id),dispose(){
    for (const id of active) leave(id);
    queue.dispose();
    disposed=true;
  }};
}

// XZ distances are in world units. Predict support independently of visibility.
// The caller keeps the current support while waiting for a teleport destination.
export function planDistricts(world,{position,velocity=[0,0],ahead=1,
  supportRadius=1,visibleRadius=120,detailRadius=30,retain=[],destination}) {
  if (![position,velocity].every(v=>Array.isArray(v) && v.length===2 && v.every(Number.isFinite)) ||
      ![ahead,supportRadius,visibleRadius,detailRadius].every(n=>Number.isFinite(n)&&n>=0) ||
      detailRadius>visibleRadius) throw Error("Invalid district planning parameters");
  const predicted=position.map((x,i)=>x+velocity[i]*ahead);
  function distance([x,z],[x0,z0,x1,z1]) {
    return Math.hypot(Math.max(x0-x,0,x-x1),Math.max(z0-z,0,z-z1));
  }
  const ranked=world.districts.map(d=>({id:d.id,here:distance(position,d.bounds),
    next:distance(predicted,d.bounds)})).sort((a,b)=>a.here-b.here || a.next-b.next);
  const near=(radius,predict)=>ranked.filter(d=>d.here<=radius || (predict && d.next<=radius)).map(d=>d.id);
  const target=destination===undefined?[]:[destination];
  const unique=ids=>[...new Set(ids)];
  return {support:unique([...retain,...near(supportRadius,false),...target,...near(supportRadius,true)]),
    visible:unique([...target,...near(visibleRadius,true)]),
    detail:unique([...target,...near(detailRadius,false)])};
}
