// Inject stalls in intercepted test responses only. The exported runtime has no delay switch.
import assert from "node:assert/strict";
import {readFile,writeFile,readdir,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
if(!dist||!out)throw Error("Pass built daylight dist and output JSON");
const player=await readFile(join(dist,"player.js"));
const site=await serve(dist);
let browser;
try {
  browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-swiftshader"]});
  let exportBytes=0;
  for(const file of await readdir(dist,{recursive:true})){
    const info=await stat(join(dist,file));
    if(info.isFile())exportBytes+=info.size;
  }
  const report={exportBytes,traceToggleExtraBuildBytes:0,warmupFrames:45,browser:browser.version(),viewport:[960,540],playerBytes:player.length,
    playerSha256:createHash("sha256").update(player).digest("hex"),stalls:[],runs:[]};
  for(const [stage,needle] of [["simulation","game.step_input(dt,"],["frame.decode","const delta = decode(packet);"]]){
    const page=await browser.newPage({viewport:{width:960,height:540}});
    const code=player.toString();
    assert.equal(code.split(needle).length,2);
    await page.route("**/player.js",route=>route.fulfill({contentType:"text/javascript",
      body:code.replace(needle,'if(globalThis.injectOnce){globalThis.injectOnce=false;const until=performance.now()+180;while(performance.now()<until){}}\n'+needle)}));
    await page.goto(site.url+"/?paused&renderer=webgl2&trace=1");
    await page.waitForFunction(()=>window.engine||window.engineError);
    const peak=await page.evaluate(async()=>{
      await engine.changeDistrict("cafe");
      globalThis.injectOnce=true;
      engine.step(1/60,{z:-1});
      return engine.traceReport().longestMainSpan;
    });
    assert.equal(peak.stage,stage);assert.equal(peak.district,"cafe");assert.ok(peak.duration>=179);
    report.stalls.push(peak);
    await page.close();
  }
  for(const trace of [false,true,true,false]){
    const page=await browser.newPage({viewport:{width:960,height:540}});
    await page.goto(site.url+"/?paused&renderer=webgl2&trace="+Number(trace));
    await page.waitForFunction(()=>window.engine||window.engineError);
    const run=await page.evaluate(async()=>{
      await engine.changeDistrict("cafe");
      const frame=[],cpu=[];
      let previous;
      for(let i=0;i<225;i++){
        const now=await new Promise(requestAnimationFrame),start=performance.now();
        engine.step(1/60,{x:i%120<60?1:-1});
        const duration=performance.now()-start;
        if(i>=45){frame.push(now-previous);cpu.push(duration)}
        previous=now;
      }
      const stats=a=>{a.sort((x,y)=>x-y);const p=q=>a[Math.ceil(a.length*q)-1];
        return {p50:p(.5),p95:p(.95),p99:p(.99),mean:a.reduce((x,y)=>x+y,0)/a.length}};
      const trace=engine.traceReport();
      return {trace:!!trace,events:trace?.events.length??0,backend:engine.backend(),frames:frame.length,
        intervalMs:stats(frame),stepWallMs:stats(cpu)};
    });
    assert.equal(run.trace,trace);report.runs.push(run);await page.close();
  }
  await writeFile(out,JSON.stringify(report,null,2)+"\n");
  console.log("PASS injected stalls and paired trace runs");
}finally{await browser?.close();await site.stop();}
