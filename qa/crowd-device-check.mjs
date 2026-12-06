// Exercise the portable page through the same controls and JSON download as a phone.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const {chromium}=createRequire(new URL("../tools/package.json",import.meta.url))("playwright-core");
const browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
try{
 const page=await browser.newPage({viewport:{width:375,height:700}});
 await page.goto(process.argv[2]);
 for(const [backend,tier,model] of [["webgl2","all","whole"],["webgpu","10","whole"],["webgl2","10","split"],["webgpu","10","split"]]){
  await page.locator("#smooth").setChecked(model==="split");
  await page.selectOption("#model",model);
  await page.selectOption("#backend",backend);
  await page.selectOption("#tier",tier);
  await page.locator("form button").click();
  await page.waitForFunction(()=>!document.querySelector("#save").disabled,null,{timeout:180000});
  const pending=page.waitForEvent("download");
  await page.locator("#save").click();
  const report=JSON.parse(await readFile(await (await pending).path(),"utf8"));
  assert.equal(report.error,undefined);
  assert.equal(report.split,model==="split");
  assert.equal(report.smoothing,model==="split");
  assert.equal(report.raw[0].smoothing,report.smoothing);
  assert.deepEqual(await page.evaluate(()=>window.readCrowdReport().results),report.results);
  assert.match(report.inputs["pkg/game_viewer_bg.wasm"],/^[a-f0-9]{64}$/);
  if(report.split)assert.equal(report.raw[0].outfits.total.models,2);
  assert.equal(report.backend,backend);
  assert.equal(report.control.visibility.visible,1);
  assert.deepEqual(report.results.map(r=>r.visible),tier==="all"?[1,10,30,60,100]:[10]);
  assert.equal(await page.locator("tbody tr").count(),report.results.length);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log(backend,report.passed);
 }
}finally{await browser.close()}
