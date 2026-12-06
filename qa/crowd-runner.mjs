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

export async function runCrowd(canvas,{backend="webgl2",count,policy,frames=240,warmup=45}) {
  if (!populations.includes(count) || !policies.includes(policy) || !["webgl2","webgpu"].includes(backend) ||
      !Number.isInteger(frames) || frames<2 || !Number.isInteger(warmup) || warmup<1)
    throw Error("Invalid crowd benchmark settings");
  const {default:init,Viewer}=await import("/pkg/game_viewer.js");
  await init();
  const viewer=await Viewer.create(canvas,backend==="webgl2");
  try {
    const response=await fetch("/assets/surveyor.glb");
    if (!response.ok) throw Error("Missing public character");
    viewer.install_glb("surveyor",new Uint8Array(await response.arrayBuffer()));
    const frame=crowdFrame(count);
    const actors=Object.fromEntries(frame.entities.map((e,i)=>[e.id,policy==="full" || i===0]));
    viewer.set_crowd(JSON.stringify(actors),10,16,.1,24,10,policy!=="cadence-and-shadows");
    const samples=[];
    let previous,hidden=document.hidden;
    for (let i=-warmup;i<frames;i++) {
      const now=await new Promise(requestAnimationFrame);
      hidden ||= document.hidden;
      const time=(i+warmup)/60;
      frame.entities.forEach((e,j)=>{
        e.animation_layers[0].time=time+j*.137;
        e.position[1]=.02*Math.sin(time*2+j);
      });
      const encoded=JSON.stringify(frame);
      const start=performance.now();
      viewer.render(encoded,time);
      const submit=performance.now()-start;
      const stats=JSON.parse(viewer.stats());
      if (stats.sampledActors+stats.reusedActors!==count) throw Error("Incomplete actor submission");
      if (policy==="full" && stats.reusedActors) throw Error("Full-rate actor was throttled");
      if (i>=0) samples.push({interval:now-previous,submit,sampled:stats.sampledActors,
        reused:stats.reusedActors,shadowed:stats.shadowActors,paletteBytes:stats.paletteUploadBytes,
        draws:stats.drawCalls,triangles:stats.triangles});
      previous=now;
    }
    const stats=JSON.parse(viewer.stats());
    const gl=backend==="webgl2" ? canvas.getContext("webgl2") : null;
    const debug=gl?.getExtension("WEBGL_debug_renderer_info");
    return {backend:viewer.backend(),requestedBackend:backend,count,policy,warmup,hidden,
      renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):null,
      browser:navigator.userAgent,resolution:[canvas.width,canvas.height],devicePixelRatio,
      interval:summarize(samples.map(s=>s.interval)),submit:summarize(samples.map(s=>s.submit)),
      resources:JSON.parse(viewer.resource_stats()),stats,samples};
  } finally {viewer.free();}
}
