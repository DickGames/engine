import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {applyBatch} from "./scene-batch.mjs";
import {inspectScene,undoScene} from "./scenes.mjs";

test("linked rename validates consumers, previews, rejects stale undo and restores exact bytes",async t=>{
  const root=await mkdtemp(join(tmpdir(),"scene-batch-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const prefab="prefabs/item.json", path="scene.json";
  const instances=id=>[{id:"item",source:prefab,overrides:{[id]:{shape:"sphere"}}}];
  const originals=[JSON.stringify({version:1,entities:[{id:"old"}]}),
    JSON.stringify({version:1,entities:[],instances:instances("old")})];
  await mkdir(join(root,"prefabs"));
  await writeFile(join(root,prefab),originals[0]);
  await writeFile(join(root,path),originals[1]);
  const read=p=>readFile(join(root,p),"utf8");
  const rev=async p=>(await inspectScene(root,p)).revision;
  const edits=[
    {path:prefab,expectedRevision:await rev(prefab),operations:[{op:"remove",id:"old"},{op:"add",entity:{id:"new"}}]},
    {path,expectedRevision:await rev(path),operations:[{op:"scene",values:{instances:instances("new")}}]}
  ];
  await assert.rejects(applyBatch(root,{edits:edits.slice(0,1)}),/override target/);
  await applyBatch(root,{edits,dryRun:true});
  assert.deepEqual(await Promise.all([read(prefab),read(path)]),originals);
  const {checkpoint}=await applyBatch(root,{edits});
  const changed=await read(path),child=await read(prefab);
  await writeFile(join(root,path),changed+" ");
  await assert.rejects(undoScene(root,{checkpoint}),/Revision conflict/);
  assert.equal(await read(prefab),child);
  await writeFile(join(root,path),changed);
  const inverse=await undoScene(root,{checkpoint});
  assert.deepEqual(await Promise.all([read(prefab),read(path)]),originals);
  await undoScene(root,inverse);
  assert.equal(await read(path),changed);
});

test("repeat cafes, edit shared table, tint one instance, select by world bounds and undo",async t=>{
  const {queryScene,applyScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"spatial-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"prefabs"));
  const prefab="prefabs/cafe.json",path="scene.json";
  await writeFile(join(root,prefab),JSON.stringify({version:1,entities:[
    {id:"table",position:[0,1,0],scale:[2,.2,1]},{id:"cup",shape:"sphere",scale:[.2,.2,.2]}]}));
  await writeFile(join(root,path),JSON.stringify({version:1,entities:[],instances:[{id:"west",source:prefab}]}));
  const rev=async path=>(await inspectScene(root,path)).revision;
  const edits=[
    {path:prefab,expectedRevision:await rev(prefab),operations:[
      {op:"patch",id:"table",values:{scale:[3,.2,1]}},
      {op:"onTop",id:"cup",anchor:"table",offset:[1,0,0]}]},
    {path,expectedRevision:await rev(path),operations:[
      {op:"repeat",id:"west",ids:["east"],step:[10,0,0]},
      {op:"override",id:"east",entity:"table",values:{color:[1,0,0,1]}}]}
  ];
  const {checkpoint}=await applyBatch(root,{edits});
  const get=async id=>(await queryScene(root,{expanded:true,id})).entity;
  assert.deepEqual((await get("east/table")).color,[1,0,0,1]);
  assert.equal((await get("west/table")).color,undefined);
  assert.equal((await get("west/table")).scale[0],3);
  assert.ok(Math.abs((await get("east/cup")).position[1]-1.2)<1e-6);
  const area={min:[10.95,1.05,-.1],max:[11.05,1.3,.1]};
  const hit=await queryScene(root,{expanded:true,area,limit:1});
  const nearby=await queryScene(root,{expanded:true,near:"east/cup",limit:1});
  assert.equal(nearby.matches[0].id,"east/table");
  assert.equal(nearby.matches[0].possibleSupport,true);
  assert.equal(nearby.matches[0].boundsOverlap,false);
  assert.equal(hit.total,2);assert.equal(hit.truncated,true);
  await assert.rejects(applyScene(root,{path:prefab,expectedRevision:await rev(prefab),
    operations:[{op:"onTop",id:"cup",anchor:"table",offset:[2,0,0]}]}),/overhangs/);
  const reverted=await applyScene(root,{path,expectedRevision:await rev(path),
    operations:[{op:"revert",id:"east",entity:"table"}]});
  assert.equal((await get("east/table")).color,undefined);
  await undoScene(root,reverted);
  await undoScene(root,{checkpoint});
  assert.equal((await queryScene(root,{expanded:true,area})).total,0);
});

test("placement preserves floor support and reserved space or reports no solution",async t=>{
  const {queryScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"placement-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,"scene.json"),JSON.stringify({version:1,entities:[
    {id:"floor",position:[0,-.5,0],scale:[3,1,1]},
    {id:"seat",position:[0,.5,0]},
    {id:"wall",position:[-1,.5,0]}
  ]}));
  const plan=extra=>queryScene(root,{placement:{ids:["seat"],floor:"floor",gap:0,step:.25,
    reserved:[{min:[-.5,0,-1],max:[.5,1,1]}],...extra}});
  assert.deepEqual((await plan()).offset,[1,0,0]);
  assert.equal((await plan({radius:.9})).found,false);
  assert.deepEqual((await plan({reserved:[]})).offset,[0,0,0]);
  await assert.rejects(plan({ids:["missing"]}),/Unknown moving/);
  await assert.rejects(plan({step:0}),/steps/);
});

test("route sweeps diagonals and turns in travel order, ignoring floor contact",async t=>{
  const {queryScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"sweep-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,"scene.json"),JSON.stringify({version:1,entities:[
    {id:"actor",position:[0,.5,0]},
    {id:"floor",position:[0,-.5,0],scale:[20,1,20]},
    {id:"late",position:[4,.5,1]},
    {id:"outside",position:[0,.5,4]},
    {id:"early",position:[2,.5,2]},
    {id:"above",position:[2,2,2]}
  ]}));
  const route={actor:"actor",targets:[[4,.5,4],[4,.5,0]]};
  const {matches}=await queryScene(root,{route});
  assert.deepEqual(matches.map(e=>[e.id,e.segment]),[["early",0],["late",1]]);
  assert.ok(Math.abs(matches[0].distance-Math.SQRT2)<1e-5);
  const placement={ids:["early"],floor:"floor",route,step:.5};
  assert.equal((await queryScene(root,{placement:{...placement,radius:.5}})).found,false);
  assert.equal((await queryScene(root,{placement})).found,true);
  await assert.rejects(queryScene(root,{route:{...route,targets:[]}}),/targets/);
});

test("placement edit converts world motion to nested rotated scaled instance coordinates",async t=>{
  const {queryScene,applyScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"placement-edit-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"prefabs"));
  const save=(p,v)=>writeFile(join(root,p),JSON.stringify({version:1,entities:[],...v}));
  await save("prefabs/seat.json",{entities:[{id:"base",position:[0,.5,0]}]});
  await save("prefabs/room.json",{instances:[{id:"inner",source:"seat.json"}]});
  const q=Math.SQRT1_2;
  await save("scene.json",{entities:[{id:"floor",position:[0,-.5,0],scale:[20,1,20]}],
    instances:[{id:"west",source:"prefabs/room.json",position:[2,0,1],scale:2,rotation:[0,q,0,q]},
      {id:"east",source:"prefabs/room.json",position:[-6,0,0]}]});
  const id="west/inner/base";
  const placement={edit:true,ids:[id],floor:"floor",gap:0,step:.5,reserved:[{min:[1,0,0],max:[3,2,2]}]};
  const plan=()=>queryScene(root,{expanded:true,placement});
  const read=async id=>(await queryScene(root,{expanded:true,id})).entity.position;
  const other=await read("east/inner/base");
  const {edit,offset}=await plan();
  assert.equal(edit.operations[0].entity,"inner/base");
  await applyScene(root,edit);
  const actual=await read(id);
  assert.ok(actual.every((v,i)=>Math.abs(v-[2,1,1][i]-offset[i])<1e-6));
  assert.deepEqual(await read("east/inner/base"),other);
  assert.equal((await plan()).edit,null);
  await assert.rejects(applyScene(root,edit),/Revision conflict/);
});

test("placement edits move complete hierarchies once and refuse partial selections",async()=>{
  const {placementEdit}=await import("./spatial.mjs");
  const scene={entities:[{id:"seat"},{id:"back",parent:"seat",position:[0,1,0]}]};
  const edit=ids=>placementEdit(scene,scene,ids,[1,0,-1]);
  assert.throws(()=>edit(["seat"]),/full moving hierarchy/);
  assert.throws(()=>edit(["back"]),/full moving hierarchy/);
  assert.deepEqual(edit(["seat","back"]),[{op:"patch",id:"seat",values:{position:[1,0,-1]}}]);
});

test("placement checks changed prefab obstacles and the final batch before writing any file",async t=>{
  const {queryScene,applyScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"placement-conflict-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"prefabs"));
  const prefab="prefabs/wall.json",path="scene.json";
  const wall=position=>JSON.stringify({version:1,entities:[{id:"wall",position}]});
  const original=JSON.stringify({version:1,entities:[
    {id:"floor",position:[0,-.5,0],scale:[12,1,12]},
    {id:"seat",position:[0,.5,0]}],instances:[{id:"room",source:prefab}]});
  const far=wall([4,.5,4]);
  await writeFile(join(root,path),original);
  await writeFile(join(root,prefab),far);
  const {edit}=await queryScene(root,{expanded:true,placement:{edit:true,ids:["seat"],floor:"floor",
    reserved:[{min:[-.5,0,-.5],max:[.5,1,.5]}]}});
  const position=edit.operations[0].values.position;
  await applyScene(root,{...edit,dryRun:true});
  const other={path:prefab,expectedRevision:(await inspectScene(root,prefab)).revision,
    operations:[{op:"patch",id:"wall",values:{position}}]};
  for(const dryRun of [true,false])
    await assert.rejects(applyBatch(root,{edits:[edit,other],dryRun}),/Placement conflict/);
  assert.equal(await readFile(join(root,prefab),"utf8"),far);
  await writeFile(join(root,prefab),wall(position));
  for(const dryRun of [true,false])
    await assert.rejects(applyScene(root,{...edit,dryRun}),/Placement conflict/);
  assert.equal(await readFile(join(root,path),"utf8"),original);
  // A coordinated edit can clear the obstacle in the same transaction.
  other.expectedRevision=(await inspectScene(root,prefab)).revision;
  other.operations[0].values.position=[4,.5,4];
  const {checkpoint}=await applyBatch(root,{edits:[edit,other]});
  await undoScene(root,{checkpoint});
  assert.equal(await readFile(join(root,path),"utf8"),original);
  assert.equal(await readFile(join(root,prefab),"utf8"),wall(position));
});

test("placement re-reads replaced GLB geometry even with unchanged scene revision",async t=>{
  const {Document,NodeIO}=await import("@gltf-transform/core");
  const {queryScene,applyScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"placement-model-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"assets"));
  const asset="assets/panel.glb";
  async function panel(width){
    const d=new Document(),buffer=d.createBuffer();
    const positions=d.createAccessor().setType("VEC3").setBuffer(buffer)
      .setArray(new Float32Array([-width,0,-width,width,0,-width,0,1,width]));
    const primitive=d.createPrimitive().setAttribute("POSITION",positions);
    d.createScene().addChild(d.createNode().setMesh(d.createMesh().addPrimitive(primitive)));
    await writeFile(join(root,asset),await new NodeIO().writeBinary(d));
  }
  await panel(.1);
  const original=JSON.stringify({version:1,entities:[
    {id:"floor",position:[0,-.5,0],scale:[12,1,12]},
    {id:"seat",position:[0,.5,0]},{id:"panel",position:[3,0,3],asset}]});
  await writeFile(join(root,"scene.json"),original);
  const {edit}=await queryScene(root,{placement:{edit:true,ids:["seat"],floor:"floor",
    reserved:[{min:[-.5,0,-.5],max:[.5,1,.5]}]}});
  await applyScene(root,{...edit,dryRun:true});
  await panel(6);
  await assert.rejects(applyScene(root,edit),/Placement conflict/);
  assert.equal(await readFile(join(root,"scene.json"),"utf8"),original);
});

test("clearRoute reports stationary blockers even far from the proposed destination",async t=>{
  const {queryScene,applyScene}=await import("./scenes.mjs");
  const root=await mkdtemp(join(tmpdir(),"clear-route-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,"scene.json"),JSON.stringify({version:1,entities:[
    {id:"floor",position:[0,-.5,0],scale:[20,1,20]},
    {id:"actor",position:[0,.5,-4]},{id:"seat",position:[0,.5,0]},
    {id:"wall",position:[0,.5,4]}]}));
  const placement={ids:["seat"],floor:"floor",edit:true,route:{actor:"actor",targets:[[0,.5,6]]}};
  const {edit}=await queryScene(root,{placement});
  const blocked=await queryScene(root,{placement:{...placement,clearRoute:true}});
  assert.deepEqual(blocked.blockers,["wall"]);
  assert.equal(blocked.edit,null);
  await assert.rejects(applyScene(root,{...edit,requirePlacement:{...placement,clearRoute:true}}),/route blocked by wall/);
});
