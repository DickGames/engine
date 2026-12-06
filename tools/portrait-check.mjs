import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFile,mkdir,writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {serveRoots} from "../qa/http.mjs";
const [dist,out]=process.argv.slice(2),site=join(out,"site");
await mkdir(site,{recursive:true});
for(const name of ["diagnostics.js","game_viewer.js","game_viewer_bg.wasm","scene.json"])
 await copyFile(join(dist,name),join(site,name));
for(const name of ["portrait.html","portrait.mjs"])
 await copyFile(new URL("../qa/"+name,import.meta.url),join(site,name.endsWith("html")?"index.html":name));
execFileSync("python3",[fileURLToPath(new URL("../examples/switchpost/sources/make_surveyor.py",import.meta.url)),"--portrait",join(site,"portrait.glb")]);
const {server,port}=await serveRoots({test:site});
let browser;
try{
 browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
 const results={};
 for(const renderer of ["webgl2","webgpu"]){
  const page=await browser.newPage();
  await page.goto("http://127.0.0.1:"+port+"/test/?capture&renderer="+renderer);
  await page.waitForFunction(()=>window.result||window.failure,null,{timeout:90000});
  const {frames,...result}=await page.evaluate(()=>{if(window.failure)throw Error(window.failure);return window.result});
  for(const [name,png] of Object.entries(frames))await writeFile(join(out,renderer+"-"+name+".png"),Buffer.from(png,"base64"));
  console.log(result.backend,result.still,result.walk[0],result.walk.at(-1),result.timings);
  assert.equal(result.backend,renderer==="webgl2"?"Gl":"BrowserWebGpu");
  const {legacy,room,window:lit,left,right}=result.still;
  assert.ok(Math.abs(legacy[1]-legacy[0])<3);
  assert.ok(lit[1]-lit[0]>12&&lit[1]>room[1]+10);
  assert.ok(left[1]-left[0]>right[1]-right[0]+5);
  assert.equal(result.walk.length,61);
  for(let k=0;k<2;k++){
   assert.ok(result.walk.at(-1)[k]>result.walk[0][k]+30);
   for(let i=1;i<result.walk.length;i++)assert.ok(Math.abs(result.walk[i][k]-result.walk[i-1][k])<10);
  }
  await page.setViewportSize({width:375,height:700});
  await page.locator('[data-mode="legacy"]').click();
  assert.equal(await page.locator('[data-mode="legacy"]').getAttribute("aria-pressed"),"true");
  await page.locator("#step").press("End");
  await page.locator("#yaw").press("Home");
  const download=page.waitForEvent("download");
  await page.locator("#save").click();
  assert.equal((await download).suggestedFilename(),"portrait-"+result.backend+".json");
  assert.deepEqual(await page.evaluate(()=>JSON.parse(document.querySelector("pre").textContent)),result);
  results[renderer]=result;
  await page.close();
 }
 const points=r=>[...Object.values(r.still),...r.walk].flat();
 const a=points(results.webgl2),b=points(results.webgpu);
 assert.ok(Math.max(...a.map((v,i)=>Math.abs(v-b[i])))<2);
 await writeFile(join(out,"results.json"),JSON.stringify(results)+"\n");
}finally{await browser?.close();server.close()}
