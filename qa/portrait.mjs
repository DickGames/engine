async function run(){
 const vm=await import("./game_viewer.js");await vm.default();
 const canvas=document.querySelector("canvas"),params=new URLSearchParams(location.search);
 const gl=params.get("renderer")!=="webgpu";
 const viewer=await vm.Viewer.create_profiled(canvas,gl,1,true);
 const timer=gl?(await import("./diagnostics.js")).gpuTimer(canvas.getContext("webgl2")):null;
 viewer.install_glb("actor",new Uint8Array(await (await fetch("./portrait.glb")).arrayBuffer()));
 const scene=await (await fetch("./scene.json")).json();
 const env=scene.lighting.environment;
 if(!env.outside.sides||!env.zones[1]?.light.sides)throw Error("Build daylight with --shared-hdr --directional --window-probe");
 const legacy=structuredClone(env);
 for(const light of [legacy.outside,...legacy.zones.map(z=>z.light)])delete light.sides;
 const actor={id:"walker",shape:"mesh",asset:"actor",animation:"Walk"};
 const entities=scene.entities.filter(e=>!["player","indoor/seat"].includes(e.id)).concat(actor);
 const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
 ctx.canvas.width=640;ctx.canvas.height=480;
 const frames={},capture=params.has("capture");
 function draw(environment,x,z,yaw,time){
  actor.position=[x,.04,z];actor.rotation=[0,Math.sin(yaw/2),0,Math.cos(yaw/2)];
  // Isolate indirect light. Keep exposure fixed and the camera attached to the walk.
  viewer.render(JSON.stringify({camera:{eye:[x,1.23,z+1.06],target:[x,1.17,z],fov:36},
   lighting:{direction:[0,1,0],intensity:0,shadows:false,environment},entities}),time);
 }
 function read(name){
  ctx.drawImage(canvas,0,0);
  if(name&&capture)frames[name]=ctx.canvas.toDataURL().split(",")[1];
  function patch(x,y){
   const data=ctx.getImageData(x-5,y-5,10,10).data;
   let sum=0;
   for(let k=0;k<data.length;k+=4)sum+=.2126*data[k]+.7152*data[k+1]+.0722*data[k+2];
   return Math.round(sum/100*10)/10;
  }
  return [patch(258,253),patch(382,253)];
 }
 const still={},room={...env,zones:env.zones.slice(0,1)};
 for(const [name,light,yaw] of [["room",room,0],["legacy",legacy,0],["window",env,0],["left",env,-.45],["right",env,.45]]){
  draw(light,2.25,-.95,yaw,.17);
  still[name]=read(name);
 }
 const walk=[];
 for(let i=0;i<=60;i++){
  draw(env,0,-.5+i*.025,0,i/60);
  walk.push(read(i%30===0?"walk-"+i:null));
 }
 // No readback during timing. Alternate order to reduce warmup bias.
 const timings={legacy:[],directional:[]};
 let frame=0;
 const raf=()=>new Promise(requestAnimationFrame);
 for(const mode of ["legacy","directional","directional","legacy"]){
  let last=await raf();
  for(let i=0;i<90;i++){
   const tag={frame:++frame,tick:i,district:i>=15?mode:"warmup"};
   if(!gl)viewer.tag_gpu_frame(tag.frame,i,tag.district);
   const end=timer?.begin(tag);
   try{draw(mode==="legacy"?legacy:env,0,-.5+i/60,0,i/60)}finally{end?.()}
   const now=await raf();
   if(i>=15)timings[mode].push(now-last);
   last=now;
  }
 }
 const gpu=timer?.report()??JSON.parse(viewer.gpu_report()||"null");
 timer?.dispose();
 for(const [mode,values] of Object.entries(timings)){
  values.sort((a,b)=>a-b);
  const q=p=>+(values[Math.ceil(values.length*p)-1]).toFixed(2);
  const ms=(gpu?.samples??[]).filter(s=>s.district===mode).map(s=>s.ms).sort((a,b)=>a-b);
  timings[mode]={gpuSamples:ms.length,gpuMedianMs:ms[Math.floor(ms.length/2)]??null,
   gpuP95Ms:ms[Math.ceil(ms.length*.95)-1]??null,frames:values.length,p50:q(.5),p95:q(.95),p99:q(.99),over50:values.filter(v=>v>50).length};
 }
 draw(env,2.25,-.95,0,.17);
 const result={gpuSource:timer?"EXT_disjoint_timer_query_webgl2":gpu?.source??null,backend:viewer.backend(),agent:navigator.userAgent,still,walk,timings};
 document.querySelector("p").textContent="Готово. Интервалы между кадрами указаны в миллисекундах.";
 document.querySelector("pre").textContent=JSON.stringify(result,null,2);
 const panel=document.querySelector("section"),yaw=document.querySelector("#yaw"),step=document.querySelector("#step");
 let mode="window",walking=false;
 function show(){
  const light={legacy,room,window:env}[mode];
  if(walking)draw(light,0,-.5+Number(step.value)*.025,0,Number(step.value)/60);
  else draw(light,2.25,-.95,Number(yaw.value)*Math.PI/180,.17);
  for(const button of panel.querySelectorAll("[data-mode]"))
   button.setAttribute("aria-pressed",String(button.dataset.mode===mode));
 }
 for(const button of panel.querySelectorAll("[data-mode]"))
  button.onclick=()=>{mode=button.dataset.mode;show()};
 yaw.oninput=()=>{walking=false;show()};
 step.oninput=()=>{walking=true;show()};
 document.querySelector("#save").onclick=()=>{
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:"application/json"}));
  a.download="portrait-"+result.backend+".json";a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
 };
 panel.hidden=false;show();
 window.result={...result,frames};
}
run().catch(e=>{window.failure=String(e);document.querySelector("p").textContent=window.failure});
