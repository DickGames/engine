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

test("planar irradiance tracks orientation, spatial occlusion and cache invalidation",async t=>{
  const {root,scene,save}=await fixture(t);
  const env=scene.lighting.environment;
  delete env.zones;
  env.lightmap={origin:[0,0,0],axis:"y",size:[10,1],thickness:.1,resolution:2,
    bake:{samples:128,occluders:["roof"]}};
  scene.entities.push({id:"roof",position:[0,.1,0],scale:[4,.05,4],color:[0,0,0,1]});
  await save();
  const build=async()=>(await sceneCompiler(root))("scene.json");
  const first=await build(),map=first.scene.lighting.environment.lightmap;
  assert.equal(map.bake,undefined);
  assert.equal(map.pixels.length,4);
  assert.ok(map.pixels[0][0]<.02&&map.pixels[1][0]>.98);
  assert.ok((await build()).reused);
  scene.entities[0].position[0]=10;
  await save();
  const next=await build();
  assert.equal(next.reused,false);
  assert.ok(next.scene.lighting.environment.lightmap.pixels[1][0]<.02);
  env.lightmap.axis="-y";
  await save();
  assert.ok((await build()).scene.lighting.environment.lightmap.pixels.every(p=>p[0]===1));
  delete env.lightmap.bake;
  await save();
  await assert.rejects(build(),/complete pixels/);
});

test("multiple projections share geometry, retain order and enforce the combined budget",async t=>{
  const {root,scene,save}=await fixture(t);
  const env=scene.lighting.environment;
  delete env.zones;
  scene.entities.push({id:"roof",position:[0,1,0],scale:[200,.1,200],color:[0,0,0,1]});
  const floor={origin:[0,0,0],axis:"y",size:[1,1],thickness:.1,resolution:2,
    bake:{samples:16,occluders:["roof"]}};
  env.lightmaps=[floor,{...floor,axis:"-y",resolution:3}];
  await save();
  const [a,b]=(await composeScene(root)).lighting.environment.lightmaps;
  assert.deepEqual(a.pixels,Array(4).fill([0,0,0]));
  assert.deepEqual(b.pixels,Array(9).fill([1,1,1]));
  env.lightmap=floor;
  await save();
  await assert.rejects(composeScene(root),/Choose lightmap/);
  delete env.lightmap;
  env.lightmaps=Array(4).fill({...floor,resolution:16});
  await save();
  await assert.rejects(composeScene(root),/768 texels/);
});

test("reflection cube preserves HDR, face order, roughness levels and cache inputs",async t=>{
  const {root,scene,save}=await fixture(t);
  const env=scene.lighting.environment;
  delete env.zones;
  env.outside.sky=[4,0,0];env.outside.ground=[0,0,1];
  env.reflection={position:[0,0,0],min:[-2,-2,-2],max:[2,2,2],fade:.25,
    resolution:4,bake:{occluders:[],samples:64}};
  await save();
  const build=async()=>(await sceneCompiler(root))("scene.json");
  const first=(await build()).scene.lighting.environment.reflection;
  assert.ok(first.scale>3);
  assert.equal(first.rgb.length,6*(16+4+1)*6);
  assert.equal(first.bake,undefined);
  const bytes=Buffer.from(first.rgb,"hex");
  const red=i=>first.scale*(bytes[3*i]/255)**2;
  assert.ok(red(2*16+5)>red(3*16+5)+3);
  assert.ok(red(120+2)-red(120+3)<red(2*16+5)-red(3*16+5));
  assert.equal((await build()).reused,true);
  scene.entities.push({id:"roof",position:[0,1,0],scale:[200,.1,200],color:[0,0,0,1]});
  env.reflection.bake.occluders.push("roof");
  await save();
  const covered=await build();
  assert.equal(covered.reused,false);
  assert.notEqual(covered.scene.lighting.environment.reflection.rgb,first.rgb);
  env.reflection.position[0]=3;
  await save();
  await assert.rejects(build(),/inside its box/);
});

test("two reflection recipes bake independently and reject ambiguous or oversized lists",async t=>{
  const {root,scene,save}=await fixture(t);
  const env=scene.lighting.environment;
  delete env.zones;
  const probe={position:[0,0,0],min:[-2,-2,-2],max:[2,2,2],fade:1,
    resolution:4,bake:{occluders:[],samples:16}};
  env.reflections=[probe,{...probe,resolution:8}];
  const build=async()=>{await save();return (await sceneCompiler(root))("scene.json")};
  const pair=(await build()).scene.lighting.environment.reflections;
  assert.deepEqual(pair.map(p=>p.rgb.length),[756,3060]);
  assert.ok(pair.every(p=>!p.bake&&p.scale>0));
  assert.ok((await build()).reused);
  env.reflections[1].resolution=4;
  assert.equal((await build()).reused,false);
  env.reflection=probe;
  await assert.rejects(build(),/Choose reflection/);
  delete env.reflection;
  env.reflections.push(probe);
  await assert.rejects(build());
});

test("atlas recipes compile per instance, cache GLB inputs and reject duplicate receivers",async t=>{
  const {root,scene,save}=await fixture(t);
  const {atlasFixture}=await import("./atlas-fixture.mjs");
  await atlasFixture(root,scene);
  await save();
  const build=async()=>(await sceneCompiler(root))("scene.json");
  const first=await build();
  assert.ok(first.dependencies.includes("assets/fold.glb"));
  const [a,b]=first.scene.lighting.environment.lightmaps;
  assert.equal(a.bake,undefined);
  assert.equal(a.pixels.length,256);
  assert.notDeepEqual(a.pixels,b.pixels);
  assert.equal((await build()).reused,true);
  scene.lighting.environment.lightmaps=[a,b];
  await save();
  assert.deepEqual((await build()).scene.lighting.environment.lightmaps,[a,b]);
  b.receiver=a.receiver;
  await save();
  await assert.rejects(build,/Duplicate atlas receiver/);
});

test("HDR input invalidates scene cache, respects occlusion and stays out of runtime JSON",async t=>{
  const {root,scene,save}=await fixture(t);
  const {addHDR,studioHDR}=await import("./hdr-fixture.mjs");
  const env=scene.lighting.environment;
  env.reflection={position:[0,0,0],min:[-2,-2,-2],max:[2,2,2],fade:.25,resolution:8};
  await addHDR(root,scene);await save();
  const build=async()=>(await sceneCompiler(root))("scene.json");
  const first=await build();
  assert.ok(first.dependencies.includes("sources/studio.hdr"));
  assert.ok(first.scene.lighting.environment.reflection.scale>6);
  assert.ok(!JSON.stringify(first.scene).includes("studio.hdr"));
  assert.equal((await build()).reused,true);
  const bytes=studioHDR();
  // Reverse horizontal scan order while retaining exactly the same file length.
  bytes[bytes.indexOf("+X")]=45;
  await writeFile(join(root,"sources/studio.hdr"),bytes);
  const flipped=await build();
  assert.equal(flipped.reused,false);
  assert.notEqual(flipped.scene.lighting.environment.reflection.rgb,first.scene.lighting.environment.reflection.rgb);
  scene.entities.push({id:"wall",position:[0,0,1],scale:[100,100,.1],color:[0,0,0,1]});
  env.reflection.bake.occluders.push("wall");
  await save();
  assert.ok((await build()).scene.lighting.environment.reflection.scale<2);
  env.reflection.bake.panorama.source="sources/../studio.hdr";
  await save();
  await assert.rejects(build,/under project sources/);
});

test("shared HDR lights both hemispheres, probes, planes and reflections with local overrides",async t=>{
 const {root,scene,save}=await fixture(t);
 const {addSharedHDR}=await import("./hdr-fixture.mjs");
 await addSharedHDR(root,scene);
 const env=scene.lighting.environment;
 env.outside={sun:.25,exposure_ev:-2};
 env.panorama.yawDegrees=0;
 env.lightmap={origin:[0,0,0],axis:"z",size:[1,1],thickness:.1,resolution:2,bake:{occluders:[],samples:512}};
 const probe={position:[0,0,0],min:[-2,-2,-2],max:[2,2,2],fade:.25,resolution:4,bake:{occluders:[],samples:32}};
 env.reflections=[probe,{...probe,bake:{...probe.bake,panorama:{...env.panorama}}}];
 const build=async()=>{await save();return (await composeScene(root)).lighting.environment};
 const front=await build();
 assert.equal(front.panorama,undefined);
 assert.equal(front.outside.sun,.25);
 assert.equal(front.outside.exposure_ev,-2);
 assert.deepEqual(front.reflections[0],front.reflections[1]);
 env.panorama.yawDegrees=180;
 const back=await build();
 assert.deepEqual(front.outside,back.outside);
 assert.ok(front.lightmap.pixels[0][0]>back.lightmap.pixels[0][0]+1);
 assert.notEqual(front.reflections[0].rgb,back.reflections[0].rgb);
 assert.deepEqual(front.reflections[1],back.reflections[1]);
 env.panorama.exposureEV++;
 const bright=await build();
 assert.equal(bright.zones[0].light.sky[0],2*back.zones[0].light.sky[0]);
 assert.equal(bright.outside.ground[2],2*back.outside.ground[2]);
 scene.lighting.environment={panorama:env.panorama};
 assert.deepEqual((await build()).outside.sky,bright.outside.sky);
 scene.lighting.environment={outside:{sun:1}};
 await assert.rejects(build);
});

test("UV receivers sample the directional HDR field",async t=>{
 const {root,scene,save}=await fixture(t);
 const {atlasFixture}=await import("./atlas-fixture.mjs");
 const {addSharedHDR}=await import("./hdr-fixture.mjs");
 await atlasFixture(root,scene);
 await addSharedHDR(root,scene);
 const env=scene.lighting.environment;
 env.lightmaps=[{receiver:"right",resolution:4,bake:{occluders:[],samples:128}}];
 async function red(yawDegrees){
  env.panorama.yawDegrees=yawDegrees;
  await save();
  return (await composeScene(root)).lighting.environment.lightmaps[0].pixels[5][0];
 }
 assert.ok(await red(0)>await red(180)+1);
});

test("directional diffuse tracks HDR yaw and local occlusion without changing legacy scenes",async t=>{
 const {root,scene,save}=await fixture(t);
 const {addSharedHDR}=await import("./hdr-fixture.mjs");
 await addSharedHDR(root,scene);
 const env=scene.lighting.environment;
 env.panorama.yawDegrees=0;
 const build=async()=>{await save();return (await composeScene(root)).lighting.environment};
 const old=await build();
 assert.equal(old.outside.sides,undefined);
 env.directional=true;
 const front=await build();
 assert.equal(front.directional,undefined);
 assert.deepEqual(front.outside.sky,old.outside.sky);
 assert.ok(front.outside.sides[2][0]>front.outside.sides[3][0]+1);
 env.panorama.yawDegrees=90;
 const right=await build();
 assert.ok(right.outside.sides[0][0]>right.outside.sides[1][0]+1);
 scene.entities.push({id:"wall",position:[1,0,0],scale:[.1,100,100],color:[0,0,0,1]});
 env.zones[0].bake.occluders.push("wall");
 const covered=await build();
 assert.ok(covered.zones[0].light.sides[0][0]<.01);
 assert.deepEqual(covered.outside.sides,right.outside.sides);
});
