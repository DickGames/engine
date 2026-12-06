// Run on daylight --reflections. Compare fixed views and unload the cube.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out,mode]=process.argv.slice(2);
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
  page.on("console",m=>{if(m.type()==="error")console.error(m.text().slice(0,500))});
  await page.goto(site.url+"/?paused&trace=1&renderer="+renderer);
  await page.waitForFunction(()=>!!(window.engine||window.engineError));
  await page.evaluate(async()=>{
   if(!window.engine)throw Error(window.engineError);
   await engine.changeDistrict("cafe");
  });
  const stats=()=>page.evaluate(()=>engine.stats().graphics);
  assert.equal((await stats()).backend,renderer==="webgl2"?"Gl":"BrowserWebGpu");
  for(const [name,x] of [["off",1.55],["on",1.55],["side",.9]]){
   const enabled=name!=="off";
   const timing=await page.evaluate(async({enabled,x})=>{
    engine.setReflections(enabled);
    await engine.inspectCamera({eye:[x,1.37,-.55],target:[1.55,1.135,-2],fov:43});
    for(let i=0;i<80;i++){
     await new Promise(requestAnimationFrame);
     engine.step(1/60,{});
    }
    const values=(engine.traceReport().gpuTiming?.samples??[]).slice(-60).map(s=>s.ms).sort((a,b)=>a-b);
    return {samples:values.length,gpuP95Ms:values[Math.ceil(.95*values.length)-1]??null};
   },{enabled,x});
   const g=await stats();
   assert.equal(g.reflectionActive,enabled);
   assert.equal(g.reflectionBytes,enabled?(mode==="pair"?40944:32760):24);
   assert.equal(g.reflectionCount,enabled?(mode==="pair"?2:1):0);
   const png=await page.screenshot({style:"body *{visibility:hidden!important}body canvas{visibility:visible!important}"});
   await writeFile(join(out,renderer+"-"+name+".png"),png);
   images.push("data:image/png;base64,"+png.toString("base64"));
   results.push({renderer,name,bytes:g.reflectionBytes,...timing});
  }
  await page.evaluate(()=>engine.changeDistrict("terrace"));
  assert.equal((await stats()).reflectionActive,false);
  await page.evaluate(()=>engine.changeDistrict("cafe"));
  assert.equal((await stats()).reflectionActive,true);
  assert.deepEqual(errors,[]);
  await page.close();
 }
 const page=await browser.newPage();
 const metrics=await page.evaluate(async urls=>{
  const ctx=document.createElement("canvas").getContext("2d");
  ctx.canvas.width=800;ctx.canvas.height=500;
  const frames=[];
  for(const src of urls){
   const img=new Image();img.src=src;await img.decode();ctx.drawImage(img,0,0);
   frames.push(ctx.getImageData(0,0,800,500).data);
  }
  const mean=(a,b)=>frames[a].reduce((s,v,i)=>s+Math.abs(v-frames[b][i]),0)/(800*500*3);
  const contrast=(frame,x)=>{
   let sum=0;
   for(let y=190;y<310;y++)for(let i=x-60;i<x+60;i++)for(let c=0;c<3;c++){
    const k=4*(y*800+i)+c;
    sum+=Math.abs(frame[k]-frame[k+4]);
   }
   return sum/(120*120*3);
  };
  return {backend:[mean(0,3),mean(1,4),mean(2,5)],views:[0,3].map(i=>({
   change:mean(i,i+1),turn:mean(i+1,i+2),polished:contrast(frames[i+1],250),rough:contrast(frames[i+1],550)
  }))};
 },images);
 console.log(metrics);
 assert.ok(metrics.backend.every(v=>v<2));
 for(const v of metrics.views)assert.ok(v.change>1&&v.turn>1&&v.polished>v.rough);
 await writeFile(join(out,"results.json"),JSON.stringify({browser:browser.version(),results,metrics},null,2)+"\n");
}finally{await browser?.close();await site.stop()}
