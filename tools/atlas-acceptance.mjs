// Run on daylight --atlas. The two folded panels share geometry and UV0 is constant.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
await mkdir(out,{recursive:true});
const site=await serve(dist);
let browser;
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const results=[];
 for(const renderer of ["webgl2","webgpu"]){
  const page=await browser.newPage({viewport:{width:800,height:500}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(site.url+"/?paused&renderer="+renderer);
  await page.waitForFunction(()=>window.engine||window.engineError);
  await page.evaluate(async()=>{
   if(!window.engine)throw Error(String(window.engineError));
   await engine.changeDistrict("cafe");
   engine.setIncrementalUploads(true);
  });
  const samples={};
  for(const mode of ["off","on","return"]){
   const stats=await page.evaluate(async mode=>{
    if(mode==="return"){
     await engine.changeDistrict("terrace");
     if(engine.stats().graphics.lightmapCount)throw Error("Atlas retained");
     await engine.changeDistrict("cafe");
    }
    engine.setLightmap(mode!=="off");
    await engine.inspectCamera({eye:[0,2,1],target:[0,2,-1],fov:42});
    for(let i=0;i<10;i++){engine.step(1/60,{});await new Promise(requestAnimationFrame)}
    return engine.stats().graphics;
   },mode);
   assert.equal(stats.backend,renderer==="webgl2"?"Gl":"BrowserWebGpu");
   assert.equal(stats.lightmapTexels,mode==="off"?0:512);
   const png=await page.screenshot({style:"body *{visibility:hidden!important}body canvas{visibility:visible!important}"});
   await writeFile(join(out,renderer+"-"+mode+".png"),png);
   samples[mode]=await page.evaluate(async src=>{
    const img=new Image();img.src=src;await img.decode();
    const ctx=document.createElement("canvas").getContext("2d");
    ctx.canvas.width=800;ctx.canvas.height=500;ctx.drawImage(img,0,0);
    return [[220,160],[580,160],[220,340],[580,340]].map(([x,y])=>{
     const bytes=ctx.getImageData(x-5,y-5,10,10).data;
     return Math.round(bytes.reduce((s,v,i)=>s+(i%4===0?v:0),0)/100);
    });
   },"data:image/png;base64,"+png.toString("base64"));
  }
  console.log(renderer,samples);
  assert.deepEqual(errors,[]);
  assert.ok(Math.abs(samples.off[0]-samples.off[1])<5);
  assert.ok(samples.on[1]-samples.on[0]>10);
  assert.ok(samples.on[2]-samples.on[0]>10);
  assert.deepEqual(samples.return,samples.on);
  results.push({renderer,samples});
  await page.close();
 }
 for(const mode of ["off","on"])results[0].samples[mode].forEach((v,i)=>
  assert.ok(Math.abs(v-results[1].samples[mode][i])<=3));
 await writeFile(join(out,"results.json"),JSON.stringify({browser:browser.version(),results},null,2)+"\n");
}finally{await browser?.close();await site.stop()}
