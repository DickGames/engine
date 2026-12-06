import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {bakeDistricts} from "./districts.mjs";
import {districtRelease,verifyDistrictBytes,districtStream,planDistricts,validateDistricts} from "../web/districts.mjs";

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"districts-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const districts=["west","east"].map((id,i)=>({id,scene:id+".json",bounds:[i*10,0,i*10+10,10],
    entry:[i*10+5,0,5],required:["assets/floor.bin"]}));
  await writeFile(join(root,"districts.json"),JSON.stringify({version:1,id:"town",revision:1,start:"west",districts}));
  async function build(dir,model,prior) {
    const stage=join(root,dir);
    await mkdir(join(stage,"assets"),{recursive:true});
    for (const [file,bytes] of [["floor.bin","floor"],["lamp.glb",model],["far.glb","far"]])
      await writeFile(join(stage,"assets",file),bytes);
    for (const d of districts) await writeFile(join(stage,d.scene),JSON.stringify({
      entities:[{id:d.id,asset:"assets/lamp.glb",lod:{asset:"assets/far.glb"}}]}));
    await bakeDistricts(root,stage,districts.map(d=>d.scene),prior && join(root,prior));
    return JSON.parse(await readFile(join(stage,"districts/manifest.json")));
  }
  return {root,build};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test("deterministic district exports share payloads and retain the preceding release",async t=>{
  const {root,build}=await fixture(t);
  const a=await build("a","lamp");
  assert.deepEqual(await build("b","lamp"),a);
  const c=await build("c","changed","a");
  assert.equal(Object.keys(a.resources).length,5);
  for (let i=0;i<2;i++) assert.notEqual(a.districts[i].content,c.districts[i].content);
  const old=a.districts[0].detail[0];
  assert.equal(await readFile(join(root,"c/districts/objects",old),"utf8"),"lamp");
  assert.throws(()=>validateDistricts({...a,districts:[a.districts[0],a.districts[0]]}),/duplicate/);
});

test("protect support, require collision acknowledgement and unload only after last owner",async t=>{
  const {build}=await fixture(t);
  const world=await build("a","lamp");
  const demand=planDistricts(world,{position:[5,5],velocity:[10,0]});
  assert.deepEqual(demand.support,["west","east"]);
  let safe=false;
  const unloaded=[];
  const stream=districtStream(world,{budget:1,limit:10,installs:10,
    load:async k=>k,install:(_,k)=>k,unload:k=>unloaded.push(k),
    activate:()=>safe,deactivate:()=>{}});
  t.after(()=>stream.dispose());
  stream.update(demand);
  await flush();
  const report=stream.update(demand);
  assert.deepEqual(report.ready,[]);
  assert.ok(report.overBudget>0 && report.skipped.length);
  const shared=report.resources.find(r=>r.owners.length===2).key;
  safe=true;
  assert.deepEqual(stream.update(demand).ready,["west","east"]);
  stream.update({support:["east"]});
  assert.ok(!unloaded.includes(shared));
  stream.update({});
  assert.ok(unloaded.includes(shared));
  assert.equal(stream.canEnter("east"),false);
});

test("late transfers cannot install after departure and far models remain during detail load",async t=>{
  const {build}=await fixture(t);
  const world=await build("a","lamp");
  const detail=world.districts[0].detail[0], pending=[],installed=[];
  const stream=districtStream(world,{limit:10,installs:10,
    load:k=>k===detail?new Promise(resolve=>pending.push(resolve)):Promise.resolve(k),
    install:(k,v)=>{installed.push(v);return v},unload(){},activate:()=>true,deactivate(){}});
  t.after(()=>stream.dispose());
  const demand={detail:["west"]};
  stream.update(demand);
  await flush();
  assert.equal(stream.update(demand).visuals[0].level,"far");
  stream.update({});
  stream.update(demand);
  pending[0]("stale");
  pending[1]("fresh");
  await flush();
  assert.equal(stream.update(demand).visuals[0].level,"detail");
  assert.ok(installed.includes("fresh") && !installed.includes("stale"));
});

test("automatic rigid LOD reduces geometry and preserves explicit author choices",async t=>{
  const {importAsset}=await import("./assets.mjs");
  const {gridModel}=await import("./test-model.mjs");
  const {modelInfo}=await import("./cook.mjs");
  const {root}=await fixture(t);
  const source=join(root,"grid.gltf");
  await writeFile(source,JSON.stringify(gridModel(20)));
  await importAsset(root,source,"grid",{saveReceipt:false});
  const entity={id:"grid",asset:"assets/grid.glb"};
  await writeFile(join(root,"scene.json"),JSON.stringify({version:1,entities:[
    entity,{...entity,id:"manual",lod:{asset:entity.asset,distance:77}}
  ]}));
  await writeFile(join(root,"districts.json"),JSON.stringify({
    version:1,id:"world",revision:1,start:"a",autoLod:{ratio:0.4,distance:25},
    districts:[{id:"a",scene:"scene.json",bounds:[0,0,1,1],entry:[0,0,0]}]
  }));
  await bakeDistricts(root,root,["scene.json"]);
  const world=JSON.parse(await readFile(join(root,"districts/manifest.json")));
  const read=key=>readFile(join(root,"districts/objects",key));
  const [auto,manual]=JSON.parse(await read(world.districts[0].scene)).entities;
  assert.equal(auto.lod.distance,25);
  assert.equal(manual.lod.distance,77);
  assert.equal(manual.asset,manual.lod.asset);
  assert.ok(modelInfo(await read(auto.lod.asset)).triangles<modelInfo(await read(auto.asset)).triangles);
});


test("identical exports preserve the previous distinct district release and expire older ones",async t=>{
  const {root,build}=await fixture(t);
  const first=await build("one","original");
  const second=await build("two","updated","one");
  await build("repeat","updated","two");
  const key=(await districtRelease(first)).manifest;
  const lamp=first.districts[0].detail[0];
  const object=(dir,k)=>join(root,dir,"districts/objects",k);
  assert.deepEqual(JSON.parse(await readFile(object("repeat",key))),first);
  const bytes=await readFile(object("repeat",lamp));
  await verifyDistrictBytes(lamp,bytes);
  bytes[0]^=1;
  await assert.rejects(verifyDistrictBytes(lamp,bytes),/hash mismatch/);
  await build("three","third","repeat");
  for (const expired of [key,lamp]) await assert.rejects(readFile(object("three",expired)),{code:"ENOENT"});
  assert.deepEqual(JSON.parse(await readFile(object("three",(await districtRelease(second)).manifest))),second);
});

test("a corrupt retained manifest cannot silently advance the release window",async t=>{
  const {root,build}=await fixture(t);
  const first=await build("one","original");
  await build("two","updated","one");
  await writeFile(join(root,"two/districts/objects",(await districtRelease(first)).manifest),"{}");
  await assert.rejects(build("repeat","updated","two"),/Damaged previous district manifest/);
});
