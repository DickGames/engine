import { walk, validateWalk } from "./walk.mjs";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { normalizeInput, preview } from "./preview.mjs";
import { atomicWrite, projectPath } from "./files.mjs";
import { builtRevision, revisionStatus } from "./revisions.mjs";

function validPoint(p){
  return p&&typeof p.entity==="string"&&p.entity.length>0&&
    Object.keys(p).every(k=>["entity","node","offset"].includes(k))&&
    (p.node===undefined||Number.isSafeInteger(p.node)&&p.node>=0)&&
    (p.offset===undefined||Array.isArray(p.offset)&&p.offset.length===3&&p.offset.every(Number.isFinite));
}
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 512) throw Error("Expected 1..512 route steps");
  for (const s of steps) {
    if (!Number.isInteger(s.ticks) || s.ticks < 1 || s.ticks > 3600 ||
        Object.keys(s).some(k=>!["ticks","input","walk","checks","distances","capture","district","camera","includeUI"].includes(k)) ||
        (s.district !== undefined && (typeof s.district!=="string" || !s.district.length)) ||
        (s.includeUI !== undefined && typeof s.includeUI!=="boolean") ||
        (s.capture !== undefined && typeof s.capture !== "boolean") ||
        (s.checks !== undefined && !Array.isArray(s.checks))) throw Error("Invalid route step");
    if(s.distances!==undefined&&(!Array.isArray(s.distances)||s.distances.some(d=>
      !validPoint(d?.from)||!validPoint(d?.to)||Object.keys(d).some(k=>!["from","to","min","max"].includes(k))||
      (d.min===undefined&&d.max===undefined)||[d.min,d.max].some(v=>v!==undefined&&(!Number.isFinite(v)||v<0))||
      d.min>d.max)))throw Error("Invalid route distance");
    if (s.camera!=null) {
      const {eye,target,fov=50}=s.camera;
      if (![eye,target].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)) ||
          eye.every((v,i)=>v===target[i]) || !Number.isFinite(fov) || fov<1 || fov>=179)
        throw Error("Invalid route camera");
    }
    if ("walk" in s) {
      validateWalk(s.walk);
      if ("input" in s) throw Error("walk supplies input");
    }
    normalizeInput(s.input);
    for (const c of s.checks ?? []) {
      if (!Array.isArray(c.path) || !c.path.length || !c.path.every(k=>typeof k==="string" && k.length) ||
          Object.keys(c).some(k=>!["path","entity","equals","min","max"].includes(k)) ||
          ("entity" in c && (typeof c.entity!=="string" || !c.entity.length)) ||
          ("equals" in c ? "min" in c || "max" in c :
            (!("min" in c || "max" in c) || ("min" in c && !Number.isFinite(c.min)) ||
             ("max" in c && !Number.isFinite(c.max)) || c.min>c.max))) throw Error("Invalid route check");
    }
  }
}

export async function inspectRoute(session, steps, save, checkpoint) {
  validate(steps);
  const frames=[],walks=[],distances=[];
  const points={};
  steps.forEach((s,i)=>s.distances?.forEach((d,j)=>{
    points[i+"-"+j+"a"]=d.from;
    points[i+"-"+j+"b"]=d.to;
  }));
  if(Object.keys(points).length)await session.setPosePoints(points);
  let tick=0;
  for (const [index,s] of steps.entries()) {
    session.input(s.input ?? {});
    let state,failure=null;
    try {
      if (s.district) await session.changeDistrict(s.district);
      if ("camera" in s) await session.inspectCamera(s.camera);
      if (s.walk) {
        const result=await walk(session,s.walk,s.ticks,()=>tick++);
        state=result.state;
        failure=result.failure;
        walks.push({index,...result.summary});
      } else {
        state=await session.step(s.ticks);
        tick+=s.ticks;
      }
      if(!failure&&s.distances?.length){
        const positions=await session.posePoints();
        for(const [j,check] of s.distances.entries()){
          const from=positions?.[index+"-"+j+"a"]??null,to=positions?.[index+"-"+j+"b"]??null;
          const actual=from&&to?Math.hypot(...from.map((v,k)=>v-to[k])):null;
          const measurement={index,tick,check,from,to,actual};
          distances.push(measurement);
          if(!Number.isFinite(actual)||actual<(check.min??0)||actual>(check.max??Infinity)){
            failure={distance:measurement,missing:actual===null};
            break;
          }
        }
      }
      if (session.errors.length) failure={errors:session.errors.slice(0,5)};
    } catch (error) {
      if(Number.isInteger(error.completed)&&error.completed>0&&error.completed<=s.ticks)tick+=error.completed;
      failure={error:error.message,lastCompletedTick:tick};
    }
    await checkpoint?.({index,tick});
    for (const check of s.checks ?? []) {
      if (failure) break;
      let actual=check.entity ? state.entities?.find(e=>e.id===check.entity) : state;
      for (const key of check.path) {
        actual=actual && typeof actual==="object" && Object.hasOwn(actual,key) ? actual[key] : undefined;
      }
      const ok="equals" in check ? isDeepStrictEqual(actual,check.equals) :
        Number.isFinite(actual) && actual >= (check.min ?? -Infinity) && actual <= (check.max ?? Infinity);
      if (!ok) failure={check,actual,missing:actual===undefined};
    }
    if (failure || s.capture || index===steps.length-1)
      frames.push({index,tick,path:await save(index,await session.capture(s.includeUI ?? false))});
    if (failure) return {passed:false,index,tick,failure,frames,...(distances.length?{distances}:{}),...(walks.length?{walks}:{})};
  }
  return {passed:true,tick,frames,...(distances.length?{distances}:{}),...(walks.length?{walks}:{})};
}

export async function runRoute(root,steps,options={}) {
  validate(steps);
  const dir="captures/route-"+randomUUID();
  async function save(name,data) {
    const path=dir+"/"+name;
    await atomicWrite(await projectPath(root,path),data);
    return path;
  }
  if(options.renderer==="native"&&steps.some(s=>s.distances?.length))throw Error("Pose distance checks require a browser route");
  if(options.renderer==="native")return (await import("./native-route.mjs")).nativeRoute(root,steps,options,save,inspectRoute);
  const running=await builtRevision(root);
  const {renderer,width,height,trace=true}=options;
  const session=await preview(root,{renderer,width,height,trace});
  try {
    const replay=await save("steps.json",JSON.stringify(steps));
    const samples=[];
    const sample=async point=>{
      const memory=await session.memory();
      if (memory) samples.push({...point,...memory});
    };
    await sample({index:-1,tick:0});
    const result=await inspectRoute(session,steps,(i,png)=>save(i+".png",png),sample);
    const memory=samples.length ? {
      path:await save("memory.json",JSON.stringify(samples)),
      ...compareMemory(samples[0],samples.at(-1)),
    } : null;
    const timeline=await session.traceReport();
    const timing=timeline ? {path:await save("timeline.json",JSON.stringify(timeline)),
      longestMainSpan:timeline.longestMainSpan,dropped:timeline.dropped,gpuSamples:timeline.gpuTiming?.samples.length ?? null} : null;
    const environment=await session.environment();
    const report={...result,replay,environment,options:{renderer,width,height,trace},timing,memory,revision:await revisionStatus(root,running)};
    return {...report,report:await save("report.json",JSON.stringify(report))};
  } finally { await session.stop(); }
}

// Compare checkpoints from one session only. An unreferenced model may be
// deliberately cached. Report candidates without labelling them as leaks.
export function compareMemory(before,after) {
  const total=s=>s.assets.reduce((sum,a)=>sum+a.knownBytes,0);
  const initial=new Set(before.assets.map(a=>a.resource));
  const remaining=after.assets.filter(a=>!initial.has(a.resource));
  const unowned=after.assets.filter(a=>!a.builtin && !a.pinned && !a.owners.length);
  return {
    modelBytes:total(after),modelDelta:total(after)-total(before),
    instanceCacheDelta:after.instanceCacheCpuCapacityBytes-before.instanceCacheCpuCapacityBytes,
    addedCount:remaining.length,largestAdded:remaining.slice(0,5),
    unownedCount:unowned.length,largestUnowned:unowned.slice(0,5),
  };
}
