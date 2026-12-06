import test from "node:test";
import assert from "node:assert/strict";
import {crowdFrame,populations,summarize} from "./crowd-runner.mjs";
test("every tier uses distinct stable actors and identical replay inputs",()=>{
  for(const n of populations){
    const frame=crowdFrame(n);
    assert.deepEqual(frame,crowdFrame(n));
    assert.equal(new Set(frame.entities.map(e=>e.id)).size,n);
    assert.equal(frame.entities[0].animation_layers[0].clip,"Wave");
  }
});
test("isolated stalls remain visible even when p99 misses them",()=>{
  const result=summarize([...Array(100).fill(16),180]);
  assert.equal(result.p99,16);
  assert.equal(result.over100,1);
  assert.equal(result.max,180);
  assert.equal(summarize([]),null);
});
test("tiers exclude hidden actors, slow runs and missing measurements",async()=>{
 const {passedTiers}=await import("./crowd-runner.mjs");
 const run=(count,visible,p95)=>({policy:"full",count,visible,interval:{p95}});
 const result=passedTiers([run(1,1,16),run(10,9,16),run(30,30,32),run(60,60,35),{error:"failed"}]);
 assert.deepEqual(result.full,{p95Within17ms:1,p95Within34ms:30});
 assert.equal(result.cadence.p95Within17ms,null);
});

test("two independently skinned Surveyor parts partition the original triangles",async()=>{
 const {readFile}=await import("node:fs/promises");
 const {splitSurveyor}=await import("./split-surveyor.mjs");
 const source=await readFile(new URL("../examples/switchpost/assets/surveyor.glb",import.meta.url));
 const parts=splitSurveyor(source);
 function triangles(bytes){
  assert.equal(bytes.readUInt32LE(8),bytes.length);
  const end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.subarray(20,end));
  assert.ok(doc.skins.length&&doc.animations.length);
  const a=doc.accessors[doc.meshes[0].primitives[0].indices];
  const start=end+8+(doc.bufferViews[a.bufferView].byteOffset||0)+(a.byteOffset||0);
  assert.ok(a.count>0&&a.count%3===0);
  return Array.from({length:a.count/3},(_,i)=>bytes.subarray(start+6*i,start+6*i+6).toString("hex"));
 }
 assert.deepEqual(parts.flatMap(triangles).sort(),triangles(source).sort());
});
import {gpuWindow} from "./crowd-runner.mjs";
test("GPU window excludes warmup, duplicate tags and invalid durations",()=>{
  assert.equal(gpuWindow(null,3,"elapsed"),null);
  const result=gpuWindow({samples:[[-1,4],[0,0],[1,2],[1,3],[2,-1],[3,8]].map(([frame,ms])=>({frame,ms}))},3,"elapsed");
  assert.equal(result.duration.count,1);
  assert.equal(result.duration.p50,0);
  assert.equal(result.missing,2);
  assert.equal(result.duplicates,1);
});

import {streetBlocks,streetCamera} from "./crowd-runner.mjs";
test("street route moves reproducibly and leaves the pedestrian strip clear",()=>{
  const blocks=streetBlocks();
  assert.equal(blocks.length,87);
  assert.equal(new Set(blocks.map(b=>b.id)).size,blocks.length);
  for(const b of blocks.slice(1))
    assert.ok(Math.abs(b.position[0])-b.scale[0]/2>=6);
  assert.deepEqual(streetCamera(.5),streetCamera(.5));
  assert.notDeepEqual(streetCamera(0).eye,streetCamera(1).eye);
});
