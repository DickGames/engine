// Browser-only companion to mixed-outfits. Measure model buffers separately
// from transfer bytes, JS allocations, driver overhead and delayed GPU frees.
import {resourceSwap} from "/stream.mjs";
export async function transition({viewer,canvas,costs,scene,planOutfits,auditVisibility}){
 const models=()=>JSON.parse(viewer.resource_stats()).models;
 const sizes=new Map();
 for(const [key,m] of Object.entries(models())){
  if(!/^[0-2](rigid|packed)$/.test(key))continue;
  sizes.set(key,m.vertexBytes+m.indexBytes+m.materialTextureBytes);
  viewer.unload_glb(key);
 }
 if(sizes.size!==6)throw Error("Missing calibration");
 const resident=()=>Object.keys(models()).filter(k=>sizes.has(k)).reduce((n,k)=>n+sizes.get(k),0);
 const route=[[34,33,33],[80,19,1],[1,80,19],[19,1,80],[34,33,33]];
 const plans=route.map(counts=>{
  const plan=planOutfits(costs.map((c,i)=>({...c,forward:counts[i],shadow:counts[i]})));
  return {counts,draws:plan.draws,keys:plan.choices.map(c=>c.id+c.variant)};
 });
 const budget=Math.max(...plans.map((p,i)=>[...new Set([...p.keys,...(plans[i-1]?.keys||[])])].reduce((n,k)=>n+sizes.get(k),0)));
 let peak=0,error,installs=[];
 const swap=resourceSwap({
  budget,cost:k=>sizes.get(k),installs:1,
  async load(key,signal){
   const response=await fetch("/"+key+".glb",{signal,cache:"no-store"});
   if(!response.ok)throw Error("Missing model");
   return new Uint8Array(await response.arrayBuffer());
  },
  install(key,data){
   const start=performance.now();
   viewer.install_glb(key,data);
   installs.push(performance.now()-start);
   peak=Math.max(peak,resident());
  },
  unload:key=>viewer.unload_glb(key),
  onError:(_,e)=>{error=e}
 });
 let current,frame=0;
 const steps=[];
 try{
  for(const next of plans){
   peak=resident();installs=[];
   const reservation=swap.request(next.keys);
   if(!reservation.accepted)throw Error("Unexpected rejection");
   const start=performance.now(),intervals=[];
   let waiting=0,last,shown,commitMs;
   for(let settled=0;settled<15;){
    const now=await new Promise(requestAnimationFrame);
    if(document.hidden||performance.now()-start>30000)throw Error("Interrupted transition");
    if(last!==undefined)intervals.push(now-last);
    last=now;
    const n=installs.length;
    const keys=swap.advance(now);
    if(error)throw error;
    if(installs.length-n>1)throw Error("Exceeded per-frame install limit");
    if(!swap.pending){
     if(!settled)commitMs=performance.now()-start;
     current=next;settled++;
    }else waiting++;
    if(!current)continue;
    if(keys.join()!==current.keys.join())throw Error("Partial outfit set");
    shown=scene(current.counts.flatMap((n,i)=>Array(n).fill(keys[i])));
    const time=++frame/60;
    for(const [i,e] of shown.entities.entries()){
     e.animation_layers[0].time+=time;
     e.position[0]+=.12*Math.sin(time*2+i);
    }
    viewer.render(JSON.stringify(shown),time);
    const stats=JSON.parse(viewer.stats());
    if(stats.drawCalls!==current.draws||stats.sampledActors+stats.reusedActors>100)throw Error("Unexpected transition draws");
    const submitted=Object.values(models()).reduce((n,m)=>n+m.frame.forward.entities,0);
    if(submitted!==100)throw Error("Missing actor during transition");
   }
   const visible=auditVisibility(canvas,viewer,shown,frame/60).visible;
   if(visible!==100||peak!==reservation.required||peak>budget||resident()!==swap.stats.cost)throw Error("Invalid residency or visibility");
   steps.push({...next,waiting,commitMs,installs,peak,resident:resident(),visible,maxInterval:Math.max(...intervals)});
  }
 }finally{swap.dispose()}
 if(resident())throw Error("Models retained after disposal");
 return {budget,steps};
}
