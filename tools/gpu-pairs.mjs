// Counterbalance startup order. Keep each run separate so thermal drift stays visible.
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
const site=await serve(dist);
let browser;
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const runs=[];
 for(const renderer of ["webgpu","webgl2"])for(const samples of [1,4,4,1,1,4,4,1]){
  const page=await browser.newPage({viewport:{width:640,height:360},deviceScaleFactor:1});
  await page.goto(site.url+"/?paused&trace=1&renderer="+renderer+"&samples="+samples);
  await page.waitForFunction(()=>!!(window.engine||window.engineError));
  const run=await page.evaluate(async()=>{
   await engine.changeDistrict("cafe");
   await engine.inspectCamera({eye:[4,2.3,8],target:[0,1,0],fov:48});
   for(let i=0;i<160;i++){
    await new Promise(requestAnimationFrame);
    engine.step(1/60,{});
   }
   for(let i=0;i<60&&engine.traceReport().gpuTiming?.pending;i++)await new Promise(requestAnimationFrame);
   const report=engine.traceReport().gpuTiming;
   if(!report)throw Error("GPU timer unavailable");
   const rows=report.samples.filter(s=>s.district==="cafe").slice(-120);
   const stats=engine.stats().graphics;
   const summary=key=>{
    const a=rows.map(r=>r[key]).filter(Number.isFinite).sort((a,b)=>a-b);
    return a.length?{p50:a[Math.ceil(.5*a.length)-1],p95:a[Math.ceil(.95*a.length)-1]}:null;
   };
   return {backend:stats.backend,samples:stats.samples,width:stats.width,height:stats.height,
    count:rows.length,invalid:report.invalid,skipped:report.skipped,total:summary("ms"),
    shadow:summary("shadowMs"),forward:summary("forwardMs")};
  });
  assert.equal(run.backend,renderer==="webgpu"?"BrowserWebGpu":"Gl");
  assert.equal(run.samples,samples);
  assert.equal(run.count,120);
  assert.deepEqual([run.width,run.height],[640,360]);
  runs.push(run);
  await page.close();
 }
 await writeFile(out,JSON.stringify({browser:browser.version(),unit:"ms",runs},null,2)+"\n");
}finally{await browser?.close();await site.stop()}
