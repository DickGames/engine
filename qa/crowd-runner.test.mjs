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
