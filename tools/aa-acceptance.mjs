// Run against a fresh qa/fixtures/daylight export.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
await mkdir(out,{recursive:true});
const site=await serve(dist);
let browser;
const results=[],references=new Map();
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu","--enable-unsafe-swiftshader"]});
 for(const renderer of ["webgl2","webgpu"])for(const samples of [1,4]){
  const page=await browser.newPage({viewport:{width:640,height:360},deviceScaleFactor:1});
  const errors=[];
  page.on("pageerror",e=>{errors.push(e.message);console.error(e.message)});
  page.on("console",m=>{if(m.type()==="error")console.error(m.text().slice(0,350))});
  await page.goto(site.url+"/?paused&trace=1&renderer="+renderer+"&samples="+samples);
  await page.waitForFunction(()=>!!(window.engine||window.engineError));
  const stats=await page.evaluate(()=>{if(!window.engine)throw Error(window.engineError);return engine.stats().graphics});
  console.log(renderer,samples,stats.backend,stats.samples);
  assert.equal(stats.backend,renderer==="webgl2"?"Gl":"BrowserWebGpu");
  assert.equal(stats.samples,samples);
  await page.evaluate(()=>{for(let i=0;i<90;i++)engine.step(1/60,{})});
  const frames=[];
  for(let i=0;i<25;i++){
   await page.evaluate(x=>engine.inspectCamera({eye:[4+x,2.3,8],target:[x,1,0],fov:48}),i*.004);
   const png=await page.screenshot({style:"body * {visibility:hidden!important} body canvas {visibility:visible!important}"});
   if(i===12)await writeFile(join(out,renderer+"-"+samples+".png"),png);
   frames.push("data:image/png;base64,"+png.toString("base64"));
  }
  const metric=await page.evaluate(async frames=>{
   const canvas=document.createElement("canvas");
   canvas.width=640;canvas.height=360;
   const ctx=canvas.getContext("2d",{willReadFrequently:true});
   let a,b,sum=0,large=0,motion=0;
   for(const src of frames){
    const img=new Image();img.src=src;await img.decode();ctx.drawImage(img,0,0);
    const rgb=ctx.getImageData(0,0,640,360).data;
    const c=new Float32Array(640*360);
    for(let j=0;j<c.length;j++){
     c[j]=.2126*rgb[4*j]+.7152*rgb[4*j+1]+.0722*rgb[4*j+2];
     if(a){
      const delta=Math.abs(c[j]-2*b[j]+a[j]);
      sum+=delta;large+=Number(delta>32);motion+=Math.abs(c[j]-b[j]);
     }
    }
    a=b;b=c;
   }
   const n=(frames.length-2)*640*360;
   return {meanSecondDifference:sum/n,largeFraction:large/n,meanMotion:motion/n};
  },frames);
  assert.ok(metric.meanMotion>0);
  const timing=await page.evaluate(async()=>{
   const cpu=[];
   for(let i=0;i<120;i++){
    await new Promise(requestAnimationFrame);
    const start=performance.now();
    engine.step(1/60,{});
    cpu.push(performance.now()-start);
   }
   const readings=engine.traceReport().gpuTiming?.samples.slice(-100)??[];
   const gpu=readings.map(s=>s.ms);
   const p95=a=>a.length?a.sort((x,y)=>x-y)[Math.ceil(.95*a.length)-1]:null;
   return {stepCpuP95Ms:p95(cpu.slice(20)),gpuP95Ms:p95(gpu),gpuSamples:gpu.length,shadowP95Ms:p95(readings.map(s=>s.shadowMs).filter(Number.isFinite)),forwardP95Ms:p95(readings.map(s=>s.forwardMs).filter(Number.isFinite))};
  });
  let backendMeanRgbDifference=null;
  if(renderer==="webgl2")references.set(samples,frames[12]);
  else{
   backendMeanRgbDifference=await page.evaluate(async pair=>{
    const ctx=document.createElement("canvas").getContext("2d");
    ctx.canvas.width=640;ctx.canvas.height=360;
    const [a,b]=await Promise.all(pair.map(async src=>{
     const img=new Image();img.src=src;await img.decode();ctx.drawImage(img,0,0);
     return ctx.getImageData(0,0,640,360).data;
    }));
    let sum=0;
    for(let i=0;i<a.length;i++)if(i%4!==3)sum+=Math.abs(a[i]-b[i]);
    return sum/(640*360*3);
   },[references.get(samples),frames[12]]);
   assert.ok(backendMeanRgbDifference<2);
  }
  await page.setViewportSize({width:720,height:400});
  await page.waitForFunction(w=>engine.stats().graphics.width!==w,stats.width);
  await page.evaluate(()=>engine.step(1/60,{}));
  assert.deepEqual(errors,[]);
  const result={renderer,samples,width:stats.width,height:stats.height,extraBytes:stats.extraAttachmentBytesEstimate,...metric,...timing,backendMeanRgbDifference};
  console.log(result);
  results.push(result);
  await page.close();
 }
 for(const i of [0,2])assert.ok(results[i+1].meanSecondDifference<results[i].meanSecondDifference);
 await writeFile(join(out,"results.json"),JSON.stringify({browser:browser.version(),results},null,2)+"\n");
}finally{await browser?.close();await site.stop()}
