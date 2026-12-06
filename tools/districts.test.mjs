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
  async function build(dir,model,prior,report=false,move=false) {
    const stage=join(root,dir);
    await mkdir(join(stage,"assets"),{recursive:true});
    for (const [file,bytes] of [["floor.bin","floor"],["lamp.glb",model],["far.glb","far"]])
      await writeFile(join(stage,"assets",file),bytes);
    for (const d of districts) await writeFile(join(stage,d.scene),JSON.stringify({
      entities:[{id:d.id,...(move && d.id==="east"?{position:[1,0,0]}:{}),asset:"assets/lamp.glb",lod:{asset:"assets/far.glb"}}]}));
    const result=await bakeDistricts(root,stage,districts.map(d=>d.scene),prior && join(root,prior));
    if(report)return result;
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

test("swept support includes narrow crossings and excludes empty corners",()=>{
  const world={districts:[
    {id:"bridge",bounds:[4.9,4,5.1,6]},
    {id:"off",bounds:[0,8,1,9]},
    {id:"edge",bounds:[4,5,4.5,6]},
  ]};
  const demand=radius=>planDistricts(world,{position:[0,0],velocity:[10,10],supportRadius:radius});
  assert.deepEqual(demand(0).support,["bridge"]);
  assert.deepEqual(new Set(demand(0.36).support),new Set(["bridge","edge"]));
  assert.deepEqual(planDistricts(world,{position:[0,3],velocity:[10,0],supportRadius:0.99}).support,[]);
});

test("support preempts a slow optional transfer and discards its late result",async t=>{
  const {build}=await fixture(t),world=await build("a","lamp");
  const optional=world.districts[0].far.find(k=>k.endsWith(".glb"));
  let finish,signal;
  const discarded=[];
  const stream=districtStream(world,{limit:1,installs:1,
    load:(k,s)=>k===optional?new Promise(resolve=>{finish=resolve;signal=s;}):k,
    install:(_,v)=>v,discard:(_,v)=>discarded.push(v),unload(){},activate:()=>true,deactivate(){}});
  t.after(()=>stream.dispose());
  const view={support:["west"],visible:["west"]};
  for(let i=0;i<4;i++){stream.update(view);await flush();}
  assert.equal(stream.standOn("west"),true);
  const late=finish,old=signal;
  const next={support:["east"],visible:["west"]};
  stream.update(next);
  assert.equal(old.aborted,true);
  assert.equal(stream.standOn("east"),false);
  late("obsolete");
  await flush();
  stream.update(next);
  assert.deepEqual(discarded,["obsolete"]);
  assert.equal(stream.standOn("east"),true);
  assert.deepEqual(stream.update(next).ready,["east"]);
});

test("1000 reversals retain the current floor and balance every installation",async t=>{
  const {build}=await fixture(t),world=await build("a","lamp");
  const live=new Set(),active=new Set();
  let allow=true;
  const stream=districtStream(world,{limit:8,installs:8,budget:1,
    load:async k=>k,install(k){assert.ok(!live.has(k));live.add(k);return k;},
    unload(k){for(const d of active)assert.ok(!d.required.includes(k));assert.ok(live.delete(k));},
    activate(d,get){assert.ok(d.required.every(k=>get(k)===k));if(allow)active.add(d);return allow;},
    deactivate(d){assert.ok(active.delete(d));}});
  stream.update({support:["west"]});await flush();stream.update({support:["west"]});
  assert.ok(stream.standOn("west"));
  for(let i=0;i<1000;i++){
    const [from,to]=i%2?["east","west"]:["west","east"];
    allow=false;
    const demand={support:[to],detail:[to]};
    stream.update(demand);await flush();
    const waiting=stream.update(demand);
    assert.equal(waiting.standing,from);
    assert.deepEqual(waiting.ready,[from]);
    assert.equal(stream.standOn(to),false);
    assert.ok(waiting.overBudget>0);
    assert.equal(waiting.resources.length,3);
    allow=true;
    stream.update(demand);
    assert.ok(stream.standOn(to));
    assert.deepEqual(stream.update({}).ready,[to]);
    assert.equal(live.size,2);
  }
  stream.releaseSupport();
  stream.update({});
  assert.equal(live.size,0);
  stream.dispose();
});

test("decoded reservations charge shared support once and skip unaffordable detail",async t=>{
  const {build}=await fixture(t),world=await build("a","lamp");
  const stream=districtStream(world,{limit:8,installs:8,budget:400,
    estimateBytes:key=>key===world.districts[0].detail[0]?1000:100,
    load:async k=>k,install:k=>k,unload(){},activate:()=>true,deactivate(){}});
  t.after(()=>stream.dispose());
  const demand={support:["west","east"],detail:["west","east"]};
  stream.update(demand);await flush();
  const r=stream.update(demand);
  assert.equal(r.reserved,400);
  assert.equal(r.cost,400);
  assert.equal(r.transferBytes,r.resources.reduce((n,k)=>n+k.bytes,0));
  assert.deepEqual(r.visuals.map(v=>v.level),["far","far"]);
  assert.equal(r.skipped.length,2);
});

test("group hysteresis, full quality and live edits preserve the original entities",async()=>{
  const {districtGroups}=await import("../web/districts.mjs");
  const members=["a","b"].map((id,i)=>({id,asset:id+".glb",position:[i,0,0],
    rotation:[0,0,0,1],scale:[1,1,1],color:[1,1,1,1]}));
  const [group]=districtGroups({groups:[{members,distance:10,hysteresis:.1,asset:"group.glb"}]},"https://example.org/a/");
  const live=new Map(members.map(m=>[m.id,{...structuredClone(m),visible:true}]));
  const pick=(z,full=false)=>group.choose(live,[0,0,z],full);
  assert.equal(pick(12),"far");
  assert.equal(pick(9.5),"far");
  assert.equal(pick(8),"near");
  assert.equal(pick(10.5),"near");
  assert.equal(pick(20,true),"near");
  assert.equal(pick(20),"far");
  live.get("b").position[1]=1;
  assert.equal(pick(20),"invalid");
  live.get("b").position[1]=0;
  live.get("b").visible=false;
  assert.equal(pick(20),"invalid");
  live.delete("b");
  assert.equal(pick(20),"invalid");
});

test("group export is deterministic, survives corrupt cache and skips already instanced models",async t=>{
  const {importAsset}=await import("./assets.mjs");
  const {gridModel}=await import("./test-model.mjs");
  const {readdir}=await import("node:fs/promises");
  const {root}=await fixture(t);
  const entities=[];
  for(const n of [3,5]){
    const name="grid"+n,source=join(root,name+".gltf");
    await writeFile(source,JSON.stringify(gridModel(n)));
    await importAsset(root,source,name,{saveReceipt:false});
    entities.push({id:name,asset:"assets/"+name+".glb",components:{hlod:true},position:[n,0,0]});
  }
  await writeFile(join(root,"districts.json"),JSON.stringify({version:1,id:"town",revision:1,start:"west",
    autoHlod:{cellSize:10,distance:30},districts:[{id:"west",scene:"scene.json",bounds:[0,0,10,10],entry:[0,0,0]}]}));
  async function bake(){
    await writeFile(join(root,"scene.json"),JSON.stringify({version:1,entities}));
    await bakeDistricts(root,root,["scene.json"]);
    return JSON.parse(await readFile(join(root,"districts/manifest.json"))).districts[0];
  }
  const a=await bake();
  assert.equal(a.groups[0].before,2);
  assert.equal(a.groups[0].after,1);
  assert.equal(a.detail.length,2);
  assert.deepEqual(await bake(),a);
  const cache=join(root,".engine-cache/district-groups");
  await writeFile(join(cache,(await readdir(cache))[0]),"broken");
  assert.deepEqual(await bake(),a);
  entities[1].asset=entities[0].asset;
  assert.equal((await bake()).groups,undefined);
});

test("district byte pressure serializes oversized support without losing the standing floor",async t=>{
  const {build}=await fixture(t),world=await build("a","lamp");
  const stream=districtStream(world,{transferBudget:1,limit:8,installs:8,
    load:async k=>k,install:k=>k,unload(){},activate:()=>true,deactivate(){}});
  t.after(()=>stream.dispose());
  for(const id of ["west","east","west"]){
    const previous=id==="west"?"east":"west";
    const pinned=stream.canEnter(previous);
    for(let i=0;i<8&&!stream.canEnter(id);i++){
      const r=stream.update({support:[id]});
      if(pinned)assert.ok(stream.canEnter(previous));
      assert.ok(r.pressure.transfers<=1);
      if(r.pressure.inFlight>1){
        assert.equal(world.resources[r.pressure.oversizedTransfer].bytes,r.pressure.inFlight);
      }
      await flush();
    }
    assert.ok(stream.standOn(id));
    stream.update({});
  }
});

test("live scenery shows primitives before meshes and keeps far geometry until detail arrives",async t=>{
  const {districtWorldStream}=await import("../web/districts.mjs");
  const {build}=await fixture(t),world=await build("a","lamp");
  const d=world.districts[0],near=d.detail[0],far=d.far.find(k=>k.endsWith(".glb"));
  for(const page of world.districts)page.required=[page.scene];
  const pending=new Map(),models=new Set(),floors=new Set();
  let draws=[];
  const game={
    support_world_id:()=>"1",
    static_draws:()=>JSON.stringify([{id:"floor",visible:true},{id:"lamp",visible:true,asset:near,lod:{asset:far}}]),
    install_support:k=>floors.add(k),remove_support:k=>floors.delete(k)
  };
  const viewer={
    install_glb:k=>models.add(k),unload_glb:k=>models.delete(k),
    set_static_draws:json=>{draws=JSON.parse(json)}
  };
  const stream=districtWorldStream(world,game,viewer,{limit:4,installs:4,timeoutMs:0,
    load:k=>new Promise(resolve=>pending.set(k,()=>resolve(new Uint8Array())))});
  t.after(()=>stream.dispose());
  const demand={support:[d.id],detail:[d.id]};
  stream.update(demand);
  pending.get(d.scene)();await flush();
  assert.equal(stream.update(demand).drawCount,1);
  assert.ok(stream.standOn(d.id));
  pending.get(far)();await flush();
  assert.equal(stream.update(demand).visuals[0].level,"far");
  assert.equal(draws[1].asset,"@district/"+far);
  pending.get(near)();await flush();
  assert.equal(stream.update(demand).visuals[0].level,"detail");
  assert.equal(draws[1].asset,"@district/"+near);
  const rejected=new Set();
  assert.throws(()=>stream.replaceViewer({
    install_glb:k=>rejected.add(k),unload_glb:k=>rejected.delete(k),
    set_static_draws(){throw Error("lost again")}
  }),/lost again/);
  assert.equal(rejected.size,0);
  assert.ok(stream.canEnter(d.id));
  stream.update({});
  assert.equal(draws.length,0);
  assert.equal(models.size,0);
  assert.equal(floors.size,1);
  stream.releaseSupport();
  stream.update({visible:[d.id]});
  assert.equal(floors.size,0);
  assert.equal(draws.length,1);
});

test("base reservation borrows unused space and protects whole files during detail churn",async()=>{
  const {districtCache}=await import("../web/district-cache.mjs");
  const cache=districtCache(12,4,k=>k.startsWith("base"));
  const put=(k,n)=>cache.remember(k,new Uint8Array(n));
  put("detail",12);
  assert.equal(cache.stats.bytes,12);
  put("base1",4);
  put("detail2",8);
  put("detail3",8);
  assert.ok(cache.has("base1")&&cache.has("detail3")&&!cache.has("detail2"));
  put("base2",4);
  put("detail4",8);
  assert.ok(!cache.has("base1")&&cache.has("base2"));
  cache.resize(0);
  assert.equal(cache.stats.baseBytes,0);
  assert.equal(cache.stats.bytes,0);
  assert.throws(()=>districtCache(4,5),/reservation/);
});

test("custom cached loads reject corrupt bytes and reuse only verified payloads",async t=>{
  const {root,build}=await fixture(t),world=await build("a","lamp");
  const d=world.districts[0];
  d.required=[d.scene];
  const bytes=new Uint8Array(await readFile(join(root,"a/districts/objects",d.scene)));
  let calls=0;
  const errors=[];
  const stream=districtStream(world,{cacheBytes:bytes.length,retryMs:0,
    load:async()=>++calls===1?new Uint8Array(bytes.length):bytes,
    install:()=>true,unload(){},activate:()=>true,deactivate(){},onError:(_,e)=>errors.push(e)});
  t.after(()=>stream.dispose());
  const demand={support:[d.id]};
  stream.update(demand);await flush();
  for(let i=0;i<100&&!stream.canEnter(d.id);i++){
    await new Promise(r=>setTimeout(r,1));stream.update(demand);
  }
  assert.match(errors[0].message,/hash mismatch/);
  assert.ok(stream.canEnter(d.id));
  stream.update({});
  stream.update(demand);await flush();
  assert.equal(stream.update(demand).cache.hits,1);
  assert.equal(calls,2);
});

test("swept district coverage crosses shared seams but clips gaps, corners and fast reverse motion",async()=>{
  const {supportedStep}=await import("../web/districts.mjs");
  const world={districts:[[0,0,2,2],[2,0,4,2],[5,0,7,2],[0,2,2,4]].map((bounds,id)=>({bounds,id}))};
  const step=(position,delta,ready=[0,1,2,3])=>supportedStep(world,{position,delta,radius:.25,ready});
  assert.equal(step([1,1],[2,0]).fraction,1);
  assert.equal(step([1,1],[2,0],[0]).fraction,.375);
  assert.deepEqual(step([1,1],[5,0]).delta,[2.75,0]);
  assert.deepEqual(step([6,1],[-5,0]).delta,[-.75,0]);
  assert.deepEqual(step([1,1],[2,2]).delta,[.75,.75]);
  assert.equal(step([1,.25],[2,0]).fraction,1);
  assert.equal(step([1.75,1],[1,0],[0]).covered,true);
  assert.equal(step([1.75,1],[1,0],[0]).fraction,0);
  assert.equal(step([1.76,1],[0,0],[0]).covered,false);
  assert.equal(step([1,1],[0,0],[]).covered,false);
  assert.throws(()=>step([NaN,0],[0,0]),/Invalid/);
});

test("coverage handles narrow interior holes, tiled corners, overlaps and parallel edge motion",async()=>{
  const {supportedStep}=await import("../web/districts.mjs");
  const districts=[[0,0,2,2],[2,0,4,2],[0,2,2,4],[2,2,4,4],[1,1,3,3]].map((bounds,id)=>({bounds,id}));
  const ready=new Set(districts.map(d=>d.id));
  const move=(position,delta)=>supportedStep({districts},{position,delta,radius:.125,ready});
  assert.equal(move([1,1],[2,2]).fraction,1);
  ready.delete(3);
  assert.deepEqual(move([1,1],[2,2]).delta,[1.875,1.875]);
  assert.equal(move([.125,.125],[0,3.75]).fraction,1);
  districts[4].bounds=[2.00001,2.00001,4,4];
  assert.deepEqual(move([1,1],[2,2]).delta,[.875,.875]);
  assert.equal(move([3,3],[0,0]).covered,true);
});

test("one edit isolates east and an identical rebuild compares against installed content",async t=>{
  const {build}=await fixture(t);
  const a=await build("a","lamp",null,true);
  assert.deepEqual(a.changes.added,["west","east"]);
  assert.equal(a.changes.newBytes,a.uniqueBytes);
  const b=await build("b","lamp","a",true,true);
  assert.deepEqual(b.changes.changed,["east"]);
  assert.deepEqual(b.changes.unchanged,["west"]);
  assert.ok(b.changes.newBytes>0 && b.changes.sharedBytes>0);
  assert.equal(b.changes.newBytes+b.changes.sharedBytes,b.uniqueBytes);
  const c=await build("c","lamp","b",true,true);
  assert.deepEqual(c.changes.unchanged,["west","east"]);
  assert.equal(c.changes.newBytes,0);
  const rollback=await build("d","lamp","c",true);
  assert.deepEqual(rollback.changes.changed,["east"]);
});
