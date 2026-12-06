import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {composeScene} from "./compose.mjs";
import {sceneCompiler} from "./scene-cache.mjs";
import {importAsset} from "./assets.mjs";
import {gridModel} from "./test-model.mjs";

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"engine-light-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const light={sky:[1,1,1],ground:[1,1,1],exposure_ev:1};
  const zone={min:[-1,-1,-1],max:[1,1,1],fade:1,light,
    bake:{position:[0,0,0],occluders:[],samples:64}};
  const scene={version:1,lighting:{direction:[0,1,0],environment:{outside:light,zones:[zone]}},entities:[]};
  const save=()=>writeFile(join(root,"scene.json"),JSON.stringify(scene));
  return {root,scene,zone,save};
}
test("open sky, black ceiling, retained author recipe and invalid bounds",async t=>{
  const {root,scene,zone,save}=await fixture(t);
  await save();
  const open=(await composeScene(root)).lighting.environment.zones[0];
  assert.equal(open.bake,undefined);
  assert.deepEqual(open.light.sky,[1,1,1]);
  assert.equal(open.light.sun,1);
  scene.entities.push({id:"roof",position:[0,2,0],scale:[200,0.1,200],color:[0,0,0,1]});
  zone.bake.occluders.push("roof");
  await save();
  const covered=(await composeScene(root)).lighting.environment.zones[0].light;
  assert.deepEqual(covered.sky,[0,0,0]);
  assert.deepEqual(covered.ground,[1,1,1]);
  assert.equal(covered.sun,0);
  assert.equal(covered.exposure_ev,1);
  zone.max[0]=-2;
  await save();
  await assert.rejects(composeScene(root),/zone bounds/);
});
test("a changed GLB invalidates the baked probe cache",async t=>{
  const {root,scene,zone,save}=await fixture(t);
  const source=join(root,"roof.gltf");
  async function model(n) {
    await writeFile(source,JSON.stringify(gridModel(n)));
    await importAsset(root,source,"roof",{saveReceipt:false});
  }
  await model(2);
  scene.entities.push({id:"roof",shape:"mesh",asset:"assets/roof.glb",position:[0,2,0],scale:[20,1,20]});
  zone.bake.occluders.push("roof");
  await save();
  const build=async()=>(await sceneCompiler(root))("scene.json");
  const first=await build();
  assert.equal(first.scene.lighting.environment.zones[0].light.sun,0);
  assert.ok(first.dependencies.includes("assets/roof.glb"));
  assert.equal((await build()).reused,true);
  await model(4);
  assert.equal((await build()).reused,false);
});
