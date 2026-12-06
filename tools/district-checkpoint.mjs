// Run against a built qa/fixtures/daylight project. Only the temporary copy changes.
import assert from "node:assert/strict";
import {cp,mkdir,mkdtemp,readFile,rename,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {chromium} from "playwright-core";
import {serve} from "./project.mjs";
import {bakeDistricts} from "./districts.mjs";

const project=resolve(process.argv[2]),root=await mkdtemp(join(tmpdir(),"district-checkpoint-"));
const dist=join(root,"dist"),prior=join(root,"prior");
let browser,site;
try {
  await cp(join(project,"dist"),dist,{recursive:true});
  site=await serve(dist);
  browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-swiftshader"]});
  const page=await browser.newPage();
  const open=async()=>{
    await page.goto(site.url+"/?paused&renderer=webgl2&trace=1");
    await page.waitForFunction(()=>window.engine || window.engineError);
    assert.equal(await page.evaluate(()=>window.engineError),undefined);
  };
  await open();
  const old=await page.evaluate(async()=>{
    await engine.changeDistrict("cafe");
    for(let i=0;i<90;i++) engine.step(1/60,{z:-1});
    engine.step(1/60,{interact:true});
    engine.save("held");
    return engine.state().hud.message;
  });
  assert.equal(old,"Seated at indoor/seat");
  const migrated=await page.evaluate(async()=>{
    const key=Object.keys(localStorage).find(k=>k.endsWith(":held"));
    const legacy=JSON.parse(localStorage[key]);
    legacy.version=1;
    legacy.state=[legacy.state[0],"indoor/seat"];
    localStorage[key.slice(0,-4)+"legacy"]=JSON.stringify(legacy);
    await engine.load("legacy");
    const message=engine.state().hud.message;
    engine.save("migrated");
    engine.command("interact");
    engine.step(1/60,{});
    return {message,after:engine.state().hud.message,version:JSON.parse(localStorage[key.slice(0,-4)+"migrated"]).version};
  });
  assert.deepEqual(migrated,{message:old,after:"Standing",version:2});
  const spec=JSON.parse(await readFile(join(project,"districts.json")));
  spec.revision++;
  spec.districts[0].scene="renamed/cafe.json";
  await writeFile(join(root,"districts.json"),JSON.stringify(spec));
  await mkdir(prior);
  await rename(join(dist,"districts"),join(prior,"districts"));
  await mkdir(join(dist,"renamed"));
  const scene=JSON.parse(await readFile(join(dist,"scene.json")));
  await mkdir(join(dist,"assets"),{recursive:true});
  await cp(new URL("../examples/switchpost/assets/surveyor.glb",import.meta.url),join(dist,"assets/marker.glb"));
  scene.entities.push({id:"newReleaseMarker",shape:"mesh",asset:"../assets/marker.glb",position:[2,0,1]});
  await writeFile(join(dist,"renamed/cafe.json"),JSON.stringify(scene));
  await bakeDistricts(root,dist,spec.districts.map(d=>d.scene),prior);
  // A relative transition must use the pinned graph even without mutable source URLs.
  await rm(join(dist,"scenes/terrace.json"));
  const manifest=JSON.parse(await readFile(join(dist,"districts/manifest.json")));
  const model=manifest.districts[0].far.find(k=>k.endsWith(".glb"));
  const path=join(dist,"districts/objects",model);
  const original=await readFile(path),damaged=Buffer.from(original);
  damaged[damaged.length-1]^=1;
  await writeFile(path,damaged);
  await open();
  await page.evaluate(()=>engine.load("held"));
  await assert.rejects(page.evaluate(()=>engine.load("held",{latestDistrict:true})),/hash mismatch/);
  assert.equal(await page.evaluate(()=>engine.state().hud.message),old);
  await writeFile(path,original);
  const restored=await page.evaluate(async()=>{
    await engine.load("held");
    const message=engine.state().hud.message;
    await engine.changeScene("scenes/terrace.json");
    await engine.load("held",{latestDistrict:true});
    const install=engine.traceReport().events.find(e=>e.stage==="asset.install");
    engine.save("updated");
    await engine.changeScene("../scenes/terrace.json");
    const slots=Object.keys(localStorage).filter(k=>k.startsWith("engine-sdk.slots."));
    return {message,install,records:Object.fromEntries(slots.map(k=>[k.split(":").pop(),JSON.parse(localStorage[k])]))};
  });
  assert.equal(restored.message,old);
  assert.equal(restored.install.object,"newReleaseMarker");
  assert.equal(restored.install.district,"cafe");
  const {held,updated}=restored.records;
  assert.notEqual(held.scene,updated.scene);
  assert.notEqual(held.districtRelease.manifest,updated.districtRelease.manifest);
  assert.deepEqual(held.state[0],updated.state[0]);
  assert.deepEqual(held.state[1].holds,updated.state[1].holds);
  assert.ok(BigInt(updated.state[1].generation)>BigInt(held.state[1].generation));
  const archive=join(dist,"districts/objects",held.districtRelease.manifest);
  const bytes=await readFile(archive);
  bytes[0]^=1;
  await writeFile(archive,bytes);
  await assert.rejects(page.evaluate(()=>engine.load("held")),/hash mismatch/);
  await page.evaluate(()=>engine.save("afterfailure"));
  const current=await page.evaluate(()=>JSON.parse(localStorage[Object.keys(localStorage).find(k=>k.endsWith(":afterfailure"))]));
  assert.equal(current.districtRelease.id,"terrace");
  assert.equal(current.districtRelease.manifest,updated.districtRelease.manifest);
  console.log("PASS v1 seat migration, UI release, fresh generation, seated checkpoint, archived release, renamed scene migration, relative travel, corrupt model and archive rollback");
} finally {
  await browser?.close();
  await site?.stop();
  await rm(root,{recursive:true,force:true});
}
