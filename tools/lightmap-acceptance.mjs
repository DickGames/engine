// Run on a daylight export created with --lightmap.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
const count=process.argv.includes("--lightmaps")?3:1;
await mkdir(out,{recursive:true});
const site=await serve(dist);
let browser;
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const results=[],images=[];
 for(const renderer of ["webgl2","webgpu"]){
  const page=await browser.newPage({viewport:{width:800,height:500}});
  const errors=[];
  page.on("pageerror",e=>{errors.push(e.message);console.error(e.message)});
  page.on("console",m=>{if(m.type()==="error")console.error(m.text().slice(0,400))});
  await page.goto(site.url+"/?paused&trace=1&renderer="+renderer);
  await page.waitForFunction(()=>!!(window.engine||window.engineError));
  await page.evaluate(async()=>{
   if(!window.engine)throw Error(window.engineError);
   await engine.changeDistrict("cafe");
   await engine.inspectCamera({eye:[0,1.92,.18],target:[.3,.12,-2.1],fov:70});
   for(let i=0;i<120;i++)engine.step(1/60,{});
  });
  const stats=()=>page.evaluate(()=>engine.stats().graphics);
  assert.equal((await stats()).backend,renderer==="webgl2"?"Gl":"BrowserWebGpu");
  for(const enabled of [false,true]){
   const timing=await page.evaluate(async enabled=>{
    engine.setLightmap(enabled);
    engine.setIncrementalUploads(true);
    for(let i=0;i<75;i++){
     await new Promise(requestAnimationFrame);
     engine.step(1/60,{});
    }
    const values=(engine.traceReport().gpuTiming?.samples??[]).slice(-60).map(s=>s.ms).sort((a,b)=>a-b);
    return {samples:values.length,gpuP95Ms:values[Math.ceil(.95*values.length)-1]??null};
   },enabled);
   const g=await stats();
   assert.equal(g.lightmapCount,enabled?count:0);
   assert.equal(g.lightmapTexels,enabled?256*count:0);
   const png=await page.screenshot({style:"body *{visibility:hidden!important}body canvas{visibility:visible!important}"});
   await writeFile(join(out,renderer+"-"+(enabled?"on":"off")+".png"),png);
   images.push("data:image/png;base64,"+png.toString("base64"));
   results.push({renderer,enabled,maps:g.lightmapCount,capacity:g.lightmapUniformCapacityBytes,...timing});
  }
  await page.evaluate(()=>engine.changeDistrict("terrace"));
  assert.equal((await stats()).lightmapTexels,0);
  await page.evaluate(()=>engine.changeDistrict("cafe"));
  assert.equal((await stats()).lightmapTexels,256*count);
  assert.deepEqual(errors,[]);
  await page.close();
 }
 const page=await browser.newPage();
 const diff=await page.evaluate(async urls=>{
  const ctx=document.createElement("canvas").getContext("2d");
  ctx.canvas.width=800;ctx.canvas.height=500;
  const frames=[];
  for(const src of urls){
   const img=new Image();img.src=src;await img.decode();ctx.drawImage(img,0,0);
   frames.push(ctx.getImageData(0,0,800,500).data);
  }
  const mean=(a,b)=>frames[a].reduce((s,v,i)=>s+Math.abs(v-frames[b][i]),0)/(800*500*3);
  // Fixed camera and viewport. Check interior patches away from seams.
  function patch(a,x,y,w,h){
   let sum=0;
   for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)for(let c=0;c<3;c++){
    const k=4*(j*800+i)+c;
    sum+=Math.abs(frames[a][k]-frames[a+1][k]);
   }
   return sum/(w*h*3);
  }
  const surfaces=[0,2].map(a=>({west:patch(a,3,60,33,90),back:patch(a,200,10,280,105),floor:patch(a,100,360,230,110)}));
  return {glChange:mean(0,1),gpuChange:mean(2,3),backendDifference:mean(1,3),surfaces};
 },images);
 console.log(diff);
 for(const area of diff.surfaces){
  assert.ok(area.floor>1);
  if(count===3)assert.ok(area.west>1&&area.back>1);
  else assert.ok(area.west<.1&&area.back<.1);
 }
 assert.ok(diff.glChange>.1&&diff.gpuChange>.1&&diff.backendDifference<2);
 await writeFile(join(out,"results.json"),JSON.stringify({browser:browser.version(),results,diff},null,2)+"\n");
}finally{await browser?.close();await site.stop()}
