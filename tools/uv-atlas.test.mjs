import test from "node:test";
import assert from "node:assert/strict";
import {rasterAtlas,shadeAtlas} from "./uv-atlas.mjs";
const f={a:[2,0,1],u:[4,0,0],v:[0,0,2],n:[0,1,0],uv:[[0,0],[1,0],[0,1]]};
test("shared diagonal, opposite winding and world interpolation",()=>{
 const g={...f,a:[6,0,3],u:[0,0,-2],v:[-4,0,0],uv:[[1,1],[1,0],[0,1]]};
 const pixels=shadeAtlas([f,g],2,(p,n)=>[p[0],n[1],p[2]]);
 assert.deepEqual(pixels.map(p=>p.map(x=>+x.toFixed(5))),[[3,1,1.5],[5,1,1.5],[3,1,2.5],[5,1,2.5]]);
});
test("thin island receives light and one ring of padding without wrapping",()=>{
 const pixels=shadeAtlas([{...f,uv:[[0,0],[.01,0],[0,.01]]}],4,()=>[2,1,3]);
 assert.equal(pixels.filter(p=>p[0]).length,4);
 assert.equal(pixels[3][0],0);
});
test("reject missing, invalid, collapsed and overlapping secondary UVs",()=>{
 for(const uv of [null,[[0,0],[1,0],[0,2]],[[0,0],[1,0],[0,0]]])
  assert.throws(()=>rasterAtlas([{...f,uv}],4),/TEXCOORD_1/);
 assert.throws(()=>rasterAtlas([f,{...f,uv:[[.01,.01],[.02,.01],[.01,.02]]}],4),/Overlapping/);
});

test("GLB secondary UVs follow world rotation and record source dependencies",async t=>{
 const {Document,NodeIO}=await import("@gltf-transform/core");
 const {mkdtemp,mkdir,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {bakeMeshAtlas}=await import("./probe-bake.mjs");
 const root=await mkdtemp(join(tmpdir(),"atlas-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,"assets"));
 const doc=new Document(),buffer=doc.createBuffer();
 const attr=(type,data)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(Float32Array.from(data));
 const prim=doc.createPrimitive().setAttribute("POSITION",attr("VEC3",[0,0,0,0,0,1,1,0,0]))
  .setAttribute("TEXCOORD_0",attr("VEC2",[0,0,0,0,0,0]))
  .setAttribute("TEXCOORD_1",attr("VEC2",[0,0,0,1,1,0]));
 const node=doc.createNode().setMesh(doc.createMesh().addPrimitive(prim));
 doc.createScene().addChild(node);
 const io=new NodeIO(),asset="assets/triangle.glb",deps=new Map();
 const scene={entities:[{id:"floor",asset,shape:"mesh"}],lighting:{environment:{
  outside:{sky:[1,1,1],ground:[0,0,0]}}}};
 const run=async()=>{
  await io.write(join(root,asset),doc);
  return bakeMeshAtlas(root,"scene.json",scene,{receiver:"floor",resolution:4,samples:64},deps);
 };
 assert.ok((await run())[0][0]>.8);
 assert.ok(deps.get(asset).length>0);
 node.setRotation([1,0,0,0]);
 assert.ok((await run())[0][0]<.2);
 prim.setAttribute("TEXCOORD_1",null);
 await assert.rejects(run,/Missing TEXCOORD_1/);
});

test("shared UV edges require matching world endpoints and point contacts stay separate",async()=>{
 const {atlasQuality}=await import("./uv-atlas.mjs");
 const g={...f,a:[6,0,3],u:[0,0,-2],v:[-4,0,0],uv:[[1,1],[1,0],[0,1]]};
 assert.equal(atlasQuality([f,g],4).islands,1);
 const split=atlasQuality([f,{...g,a:[6,1,3]}],4);
 assert.equal(split.islands,2);
 assert.equal(split.mixed.length,4);
 assert.ok(split.bleed.length>split.mixed.length);
 const touching=[{...f,uv:[[0,0],[.5,0],[.5,.5]]},{...f,uv:[[.5,.5],[1,.5],[1,1]]}];
 assert.equal(atlasQuality(touching,4).islands,2);
});

test("scene inspection detects filtering across gutters before baking",async t=>{
 const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {atlasFixture}=await import("./atlas-fixture.mjs");
 const {queryScene}=await import("./scenes.mjs");
 const root=await mkdtemp(join(tmpdir(),"atlas-query-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const scene={version:1,entities:[]};
 await atlasFixture(root,scene,true);
 // This would fail if inspection tried to bake unrelated lighting.
 scene.lighting.environment.lightmaps[1].bake.occluders=["missing"];
 await writeFile(join(root,"scene.json"),JSON.stringify(scene));
 const inspect=async resolution=>(await queryScene(root,{atlas:{receiver:"left",resolution}})).atlas;
 const fine=await inspect();
 assert.deepEqual(fine,{receiver:"left",resolution:16,triangles:2592,islands:9,occupied:144,mixed:[],bleed:[]});
 const coarse=await inspect(4);
 assert.deepEqual(coarse.mixed,[]);
 assert.equal(coarse.bleed.length,12);
 await assert.rejects(inspect(17),/resolution/);
});
