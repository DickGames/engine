// Requires a daylight export and a WebGPU adapter with timestamp-query.
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
const site=await serve(dist);
let browser;
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const page=await browser.newPage();
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 for(const trace of [0,1]){
  await page.goto(site.url+"/?paused&renderer=webgpu&trace="+trace);
  await page.waitForFunction(()=>!!(window.engine||window.engineError));
  assert.equal(await page.evaluate(()=>engine.stats().graphics.backend),"BrowserWebGpu");
  if(!trace)assert.equal(await page.evaluate(()=>engine.traceReport()),null);
 }
 const report=await page.evaluate(async()=>{
  for(const id of ["cafe","terrace"]){
   await engine.changeDistrict(id);
   // A synchronous burst fills the ring before any map callbacks can run.
   for(let i=0;i<24;i++)engine.step(1/60,{});
   for(let i=0;i<12;i++){
    await new Promise(requestAnimationFrame);
    engine.step(1/60,{});
   }
  }
  for(let i=0;i<120&&engine.traceReport().gpuTiming?.pending;i++)await new Promise(requestAnimationFrame);
  return engine.traceReport().gpuTiming;
 });
 assert.equal(report?.source,"pass-timestamps");
 assert.equal(report.invalid,0);
 assert.equal(report.pending,0);
 assert.ok(report.skipped>0);
 for(const district of ["cafe","terrace"]){
  const rows=report.samples.filter(s=>s.district===district);
  assert.ok(rows.length>0);
  for(const s of rows){
   assert.ok(s.ms>=s.forwardMs&&s.forwardMs>=0&&Number.isFinite(s.tick));
   if(district==="cafe")assert.ok(Number.isFinite(s.shadowMs)&&s.ms>=s.shadowMs);
   else assert.equal(s.shadowMs,null);
  }
 }
 assert.ok(report.samples.every((s,i,a)=>!i||a[i-1].frame<=s.frame));
 assert.deepEqual(errors,[]);
 await writeFile(out,JSON.stringify({browser:browser.version(),...report},null,2)+"\n");
}finally{await browser?.close();await site.stop()}
