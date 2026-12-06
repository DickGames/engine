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
