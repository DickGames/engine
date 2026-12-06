// Exercise the portable page through the same controls and JSON download as a phone.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const {chromium}=createRequire(new URL("../tools/package.json",import.meta.url))("playwright-core");
const browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu"]});
try{
 const page=await browser.newPage({viewport:{width:375,height:700}});
 await page.goto(process.argv[2]);
 for(const [backend,tier] of [["webgl2","all"],["webgpu","10"]]){
  await page.selectOption("#backend",backend);
  await page.selectOption("#tier",tier);
  await page.locator("form button").click();
  await page.waitForFunction(()=>!document.querySelector("#save").disabled,null,{timeout:180000});
  const pending=page.waitForEvent("download");
  await page.locator("#save").click();
  const report=JSON.parse(await readFile(await (await pending).path(),"utf8"));
  assert.equal(report.error,undefined);
  assert.equal(report.backend,backend);
  assert.equal(report.control.visibility.visible,1);
  assert.deepEqual(report.results.map(r=>r.visible),tier==="all"?[1,10,30,60,100]:[10]);
  assert.equal(await page.locator("tbody tr").count(),report.results.length);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log(backend,report.passed);
 }
}finally{await browser.close()}
