// Same deterministic pose sequence for every backend and policy. Keep raw
// samples so stalls, thermal drift and changes in frame pacing remain visible.
export const populations=[1,10,30,60,100];
export const policies=["full","cadence","cadence-and-shadows"];
export function summarize(values) {
  if (!values.length) return null;
  const sorted=values.slice().sort((a,b)=>a-b);
  const percentile=p=>sorted[Math.ceil(sorted.length*p)-1];
  return {count:values.length,p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),
    max:sorted.at(-1),over100:values.filter(v=>v>100).length};
}

export function crowdFrame(count) {
  const columns=Math.ceil(Math.sqrt(count)),rows=Math.ceil(count/columns);
  const depth=(rows-1)*1.6;
  const entities=Array.from({length:count},(_,i)=>{
    const row=Math.floor(i/columns);
    const width=Math.min(columns,count-row*columns);
    return {id:"actor-"+i,asset:"surveyor",position:[(i%columns-(width-1)/2)*1.1,0,-row*1.6],
      color:[0.45+(i%3)*.22,.55+(i%2)*.32,.85,1],
      animation_layers:[{clip:i%4===0?"Wave":"Idle",time:0,weight:1,looping:true}]};
  });
  return {
    camera:{eye:[0,5,7],target:[0,0.5,-depth/2],ortho_height:Math.max(4,depth*.6+3,columns*1.1)},
    lighting:{shadows:true},entities
  };
}

// Keep the pedestrian strip clear. Repeated storefronts share the box mesh.
export function streetBlocks(){
 const blocks=[];
 function box(position,scale,color){
   blocks.push({id:"street-"+blocks.length,shape:"box",position,scale,color:[...color,1]});
 }
 box([0,-.1,-7],[32,.2,36],[.45,.46,.48]);
 for(const side of [-1,1]){
   box([side*7,.08,-7],[2,.16,36],[.72,.68,.6]);
   for(let z=-22;z<=8;z+=5){
     box([side*10,2.5,z],[4,5,4.95],[.74,.56,.39]);
     box([side*7.6,2.6,z],[1,.15,4],[.15,.48,.46]);
     for(const y of [1.3,3.8])for(const dz of [-1,1])
       box([side*8,y,z+dz],[.08,1.6,1.5],[.18,.29,.4]);
   }
 }
 return blocks;
}

export function streetCamera(time){
 return {eye:[3*Math.sin(time*2),11,10+Math.cos(time*2)],target:[0,.8,-7],ortho_height:14};
}

// After timing, freeze pose and depth. Only one actor changes albedo in
// each comparison. Fully hidden geometry cannot change the final image.
export function auditVisibility(canvas,viewer,frame,time,subjects=frame.entities.length){
 const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
 ctx.canvas.width=canvas.width;ctx.canvas.height=canvas.height;
 const probe=structuredClone(frame);
 const black=[0,0,0,1];
 for(const e of probe.entities.slice(0,subjects))e.color=black;
 function read(){
  viewer.render(JSON.stringify(probe),time);
  ctx.drawImage(canvas,0,0);
  return ctx.getImageData(0,0,canvas.width,canvas.height).data;
 }
 const base=read(),pixels=[];
 for(const e of probe.entities.slice(0,subjects)){
  e.color=[1,1,1,1];
  const next=read();
  let changed=0;
  for(let i=0;i<base.length;i+=4)
   if(Math.max(Math.abs(next[i]-base[i]),Math.abs(next[i+1]-base[i+1]),Math.abs(next[i+2]-base[i+2]))>3)changed++;
  pixels.push(changed);
  e.color=black;
 }
 viewer.render(JSON.stringify(frame),time);
 return {visible:pixels.filter(n=>n>0).length,pixels};
}

export function verifyCost(cost,stats,count){
 const {forward,shadow}=cost;
 if(forward.entities!==count||shadow.entities!==stats.shadowActors||
    forward.instances!==stats.visibleInstances||forward.draws+shadow.draws!==stats.drawCalls||
    forward.triangles+shadow.triangles!==stats.triangles||cost.paletteUploadBytes!==stats.paletteUploadBytes)
  throw Error("Model counters disagree with the Surveyor frame");
}

export function gpuWindow(report,frames,source) {
  if(!report)return null;
  const seen=new Map();
  for(const row of report.samples){
    if(!Number.isInteger(row.frame)||row.frame<0||row.frame>=frames||!Number.isFinite(row.ms)||row.ms<0)continue;
    seen.set(row.frame,seen.has(row.frame)?null:row);
  }
  const samples=[...seen.values()].filter(Boolean);
  return {source,missing:frames-samples.length,duplicates:seen.size-samples.length,
    duration:summarize(samples.map(r=>r.ms)),samples};
}

export async function runCrowd(canvas,{backend="webgl2",count,policy,frames=240,warmup=45,split=false,smoothing=false,sync=false,profile=false,street=false}) {
  if (!populations.includes(count) || !policies.includes(policy) || !["webgl2","webgpu"].includes(backend) ||
      !Number.isInteger(frames) || frames<2 || !Number.isInteger(warmup) || warmup<1)
    throw Error("Invalid crowd benchmark settings");
  const {default:init,Viewer}=await import("/pkg/game_viewer.js");
  await init();
  const viewer=profile ? await Viewer.create_profiled(canvas,backend==="webgl2",1,true)
    : await Viewer.create(canvas,backend==="webgl2");
  const timer=profile && backend==="webgl2" ? (await import("/diagnostics.js")).gpuTimer(canvas.getContext("webgl2")) : null;
  try {
    const parts=split?["lower","upper"]:["surveyor"];
    for(const part of parts){
      const response=await fetch(split?"/"+part+".glb":"/assets/surveyor.glb");
      if (!response.ok) throw Error("Missing public character");
      viewer.install_glb(part,new Uint8Array(await response.arrayBuffer()));
    }
    const frame=crowdFrame(count);
    if(split)frame.entities=frame.entities.flatMap(e=>parts.map(asset=>({...structuredClone(e),asset,id:e.id+"-"+asset})));
    const actors=Object.fromEntries(frame.entities.map((e,i)=>[e.id,policy==="full" || i<parts.length]));
    if(split)frame.entities.forEach((e,i)=>{
      actors[e.id]={group:"actor-"+Math.floor(i/parts.length),important:actors[e.id]};
    });
    const people=frame.entities.slice();
    if(street)frame.entities.push(...streetBlocks());
    if(smoothing)viewer.set_pose_smoothing(true);
    viewer.set_crowd(JSON.stringify(actors),10,16,.1,24,10,policy!=="cadence-and-shadows");
    const samples=[];
    let previous,hidden=document.hidden;
    for (let i=-warmup;i<frames;i++) {
      const now=await new Promise(requestAnimationFrame);
      hidden ||= document.hidden;
      const time=(i+warmup)/60;
      if(street)frame.camera=streetCamera(time);
      people.forEach((e,index)=>{
        const j=Math.floor(index/parts.length);
        e.animation_layers[0].time=time+(sync?0:j*.137);
        e.position[1]=.02*Math.sin(time*2+j);
      });
      const encoded=JSON.stringify(frame);
      const end=timer?.begin({frame:i<0?frames-i:i,tick:i});
      if(profile && backend==="webgpu" && i>=0)viewer.tag_gpu_frame(i,i);
      const start=performance.now();
      viewer.render(encoded,time);
      const submit=performance.now()-start;
      end?.();
      const stats=JSON.parse(viewer.stats());
      if (stats.sampledActors+stats.reusedActors!==count*parts.length) throw Error("Incomplete actor part submission");
      if(split && (stats.sampledActors%2 || stats.reusedActors%2 || stats.shadowActors%2))
        throw Error("Outfit parts diverged");
      if (policy==="full" && stats.reusedActors) throw Error("Full-rate actor was throttled");
      if (i>=0) samples.push({interval:now-previous,submit,sampled:stats.sampledActors,
        reused:stats.reusedActors,shadowed:stats.shadowActors,paletteBytes:stats.paletteUploadBytes,
        draws:stats.drawCalls,triangles:stats.triangles});
      previous=now;
    }
    const stats=JSON.parse(viewer.stats());
    let gpu=null;
    if(profile)for(let attempt=0;attempt<10;attempt++){
      await new Promise(requestAnimationFrame);
      const report=timer?.report()??JSON.parse(viewer.gpu_report());
      gpu=gpuWindow(report,frames,timer?"elapsed":"pass-timestamps");
      if(!gpu || !gpu.missing)break;
    }
    const resources=JSON.parse(viewer.resource_stats());
    let outfits;
    if(split){
      const {appearanceCosts}=await import("/appearance-pool.mjs");
      outfits=appearanceCosts(resources,Array.from({length:count},()=>parts));
      if(!outfits.complete)throw Error("Missing outfit parts");
    }
    const cost=outfits?.total??resources.models.surveyor.frame;
    const scenery=street?resources.models.box.frame:null;
    const actorStats=scenery?{...stats,
      visibleInstances:stats.visibleInstances-scenery.forward.instances,
      drawCalls:stats.drawCalls-scenery.forward.draws-scenery.shadow.draws,
      triangles:stats.triangles-scenery.forward.triangles-scenery.shadow.triangles}:stats;
    verifyCost(cost,actorStats,count*parts.length);
    const visibility=auditVisibility(canvas,viewer,frame,(frames-1+warmup)/60,people.length);
    if(split){
      // Conservative: both independently recoloured parts must contribute pixels.
      visibility.partPixels=visibility.pixels;
      visibility.pixels=Array.from({length:count},(_,i)=>Math.min(...visibility.partPixels.slice(i*2,i*2+2)));
      visibility.visible=visibility.pixels.filter(n=>n>0).length;
    }
    const gl=backend==="webgl2" ? canvas.getContext("webgl2") : null;
    const debug=gl?.getExtension("WEBGL_debug_renderer_info");
    return {backend:viewer.backend(),requestedBackend:backend,count,policy,warmup,hidden,smoothing,sync,profile,gpu,street,scenery,
      renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):null,
      browser:navigator.userAgent,resolution:[canvas.width,canvas.height],devicePixelRatio,
      interval:summarize(samples.map(s=>s.interval)),submit:summarize(samples.map(s=>s.submit)),
      resources,outfits,visibility,stats,samples};
  } finally {timer?.dispose();viewer.free();}
}

// Negative control: two aligned boxes batch into one forward draw. The back
// box is fully occluded and the third is outside the camera but casts a shadow.
export async function checkOcclusion(canvas,backend){
 const {default:init,Viewer}=await import("/pkg/game_viewer.js");
 await init();
 const viewer=await Viewer.create(canvas,backend==="webgl2");
 try{
  const frame={camera:{eye:[0,0,5],target:[0,0,0],fov:40},lighting:{shadows:true},
   entities:[[0,0,1],[0,0,-1],[20,0,0]].map((position,i)=>({id:"box"+i,shape:"box",position}))};
  const visibility=auditVisibility(canvas,viewer,frame,0);
  const cost=JSON.parse(viewer.resource_stats()).models.box.frame;
  if(visibility.visible!==1||!visibility.pixels[0]||cost.forward.entities!==2||
     cost.forward.draws!==1||cost.shadow.entities!==3||cost.shadow.instances!==3)
   throw Error("Occlusion control failed "+JSON.stringify({visibility,cost}));
  frame.entities=[];frame.lighting.shadows=false;
  viewer.render(JSON.stringify(frame),1);
  const empty=JSON.parse(viewer.resource_stats()).models.box.frame;
  if(empty.forward.entities||empty.shadow.draws)throw Error("Stale model counters");
  return {visibility,cost};
 }finally{viewer.free()}
}

export function passedTiers(results){
 return Object.fromEntries(policies.map(policy=>{
  const runs=results.filter(r=>r.policy===policy);
  const maximum=ms=>Math.max(0,...runs.filter(r=>r.visible===r.count&&r.interval.p95<=ms).map(r=>r.count))||null;
  return [policy,{p95Within17ms:maximum(17),p95Within34ms:maximum(34)}];
 }));
}
