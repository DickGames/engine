import test from "node:test";
import assert from "node:assert/strict";
import {inspectRoute} from "./route.mjs";

function fixture(){
  return {errors:[],tick:0,input(){},step(n){this.tick+=n;return {actor:{x:this.tick}}},capture(){return "png"}};
}
const save=i=>i+".png";
test("stops at first missing object and captures the failing checkpoint",async()=>{
  const s=fixture();
  const r=await inspectRoute(s,[
    {ticks:2,capture:true,checks:[{path:["actor","x"],min:2,max:2}]},
    {ticks:4,checks:[{path:["other"],equals:null}]},{ticks:5}
  ],save);
  assert.equal(s.tick,6);
  assert.equal(r.failure.missing,true);
  assert.deepEqual(r.frames.map(f=>f.path),["0.png","1.png"]);
});
test("rejects malformed later checks before moving",async()=>{
  const s=fixture();
  await assert.rejects(inspectRoute(s,[{ticks:1},{ticks:1,checks:[{path:["x"],min:3,max:1}]}],save));
  assert.equal(s.tick,0);
});
test("captures final success and fails on browser errors",async()=>{
  const s=fixture();
  const r=await inspectRoute(s,[{ticks:1,checks:[{path:["actor"],equals:{x:1}}]}],save);
  assert.equal(r.passed,true);
  assert.equal(r.frames.length,1);
  s.errors.push("render failed");
  assert.equal((await inspectRoute(s,[{ticks:1}],save)).passed,false);
});

test("memory separates new shared, pinned and unowned resources",async()=>{
  const {compareMemory}=await import("./route.mjs");
  const result=compareMemory({assets:[],instanceCacheCpuCapacityBytes:10},{
    assets:[{resource:1,knownBytes:6,owners:["a","b"]},
      {resource:2,knownBytes:3,owners:[],pinned:true},{resource:3,knownBytes:1,owners:[]}],
    instanceCacheCpuCapacityBytes:15});
  assert.equal(result.modelDelta,10);
  assert.equal(result.instanceCacheDelta,5);
  assert.deepEqual(result.largestUnowned.map(a=>a.resource),[3]);
});

test("district transition precedes entity checks by stable ID",async()=>{
  const s=fixture();
  s.changeDistrict=async id=>{s.district=id};
  s.step=()=>({entities:[{id:"other"},{id:s.district,position:[2,0,3]}]});
  const result=await inspectRoute(s,[{district:"east",ticks:1,
    checks:[{entity:"east",path:["position","2"],equals:3}]}],save);
  assert.equal(result.passed,true);
});

test("fixed viewpoints are validated before movement and can be cleared",async()=>{
  const s=fixture(),views=[];
  s.inspectCamera=async camera=>views.push(camera);
  const camera={eye:[1,2,3],target:[0,0,0]};
  await assert.rejects(inspectRoute(s,[{ticks:1,camera:{...camera,target:camera.eye}}],save));
  assert.equal(s.tick,0);
  await inspectRoute(s,[{ticks:1,camera},{ticks:1,camera:null}],save);
  assert.deepEqual(views,[camera,null]);
});
