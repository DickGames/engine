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

const walk={actor:"player",pivotY:1,radius:.06,vertical:.15,path:[[0,0,0],[0,0,1],[1,0,1]]};
function walker(move){
  let position=[0,1,0],input;
  const frame=()=>({entities:[{id:"player",position}]});
  return {...fixture(),state:()=>({frame:frame()}),input(v){input=v},
    step(n){assert.equal(n,1);this.tick++;position=move(position,input);return frame()}};
}
test("walk follows corners with actual tick accounting and endpoint checks",async()=>{
  const s=walker(([x,y,z],v)=>[x+v.x*.1,y,z+v.z*.1]);
  const r=await inspectRoute(s,[{ticks:30,walk,checks:[{entity:"player",path:["position","0"],min:.95}]}],save);
  assert.equal(r.passed,true);
  assert.equal(r.tick,20);
  assert.equal(r.walks[0].reached,3);
});
test("walk catches a fall between endpoints and retains the first failing frame",async()=>{
  const s=walker(()=>[0,.1,.1]);
  const r=await inspectRoute(s,[{ticks:20,walk}],save);
  assert.equal(r.failure.reason,"height");
  assert.equal(r.tick,1);
  assert.equal(r.frames[0].tick,1);
});
test("walk diagnoses drift, blocked input, missing actor, wrong spawn and timeout",async()=>{
  for(const [move,options,ticks,reason] of [
    [()=>[.5,1,.1],{},5,"off_path"],[p=>p,{},80,"stalled"],
    [p=>p,{actor:"other"},5,"missing_position"],[p=>p,{path:[[1,0,0],[2,0,0]]},5,"wrong_start"],
    [p=>p,{},3,"timeout"]
  ]){
    const s=walker(move);
    const r=await inspectRoute(s,[{ticks,walk:{...walk,...options}}],save);
    assert.equal(r.failure.reason,reason);
    assert.equal(r.tick,s.tick);
  }
});
test("invalid walk fails before any step runs",async()=>{
  const s=fixture();
  for(const options of [{vertical:0},{path:[[0,0,0],[0,1,0]]},{radius:NaN},{actor:""}])
    await assert.rejects(inspectRoute(s,[{ticks:1},{ticks:1,walk:{...walk,...options}}],save));
  assert.equal(s.tick,0);
});

test("required support distinguishes unavailable physics from a gap before height drifts",async()=>{
  for(const [value,reason] of [[null,"floor_unavailable"],[false,"no_floor"]]){
    const s=walker(([x,y,z])=>[x,y,z+.1]);
    s.characterOnFloor=()=>s.tick===2?value:true;
    const result=await inspectRoute(s,[{ticks:30,walk:{...walk,requireFloor:true}}],save);
    assert.equal(result.failure.reason,reason);
    assert.equal(result.tick,2);
    assert.equal(result.walks[0].floorChecks,2);
    assert.equal(result.walks[0].maxVertical,0);
  }
});

test("reduced walking samples still check the complete arrival frame",async()=>{
  const s=walker(([x,y,z],v)=>[x+v.x*.1,y,z+v.z*.1]);
  const state=s.state;
  s.state=()=>({frame:{...state().frame,hud:{score:s.tick}}});
  s.stepActor=id=>{assert.equal(id,"player");return s.step(1)};
  const r=await inspectRoute(s,[{ticks:30,walk,checks:[{path:["hud","score"],equals:20}]}],save);
  assert.equal(r.passed,true);
});
test("native rejects unsupported route features before compiling or advancing",async()=>{
  const {runRoute}=await import("./route.mjs");
  for(const step of [{district:"east"},{includeUI:true}]){
    await assert.rejects(runRoute("missing",[{ticks:1,...step}],{renderer:"native"}),/one scene/);
  }
  await assert.rejects(runRoute("missing",[{ticks:1}],{renderer:"native",trace:true}),/traces/);
  await assert.rejects(runRoute("missing",[{ticks:1}],{renderer:"native",width:0}),/viewport/);
});

test("native host failures retain the completed part of a batch",async()=>{
  const s=fixture();
  s.step=()=>{throw Object.assign(Error("unsupported scene transition"),{completed:3})};
  const r=await inspectRoute(s,[{ticks:100}],save);
  assert.equal(r.failure.lastCompletedTick,3);
  assert.equal(r.frames[0].tick,3);
});

test("pose distances include depth, reject missing points and stop at the failed capture",async()=>{
  const check={from:{entity:"actor",node:9,offset:[0,-.2,0]},to:{entity:"handle"},max:.01};
  for(const z of [0,.12,null]){
    const s=fixture();
    s.setPosePoints=p=>assert.deepEqual(p,{"0-0a":check.from,"0-0b":check.to});
    s.posePoints=()=>({"0-0a":[1,2,0],"0-0b":z===null?null:[1,2,z]});
    const result=await inspectRoute(s,[{ticks:3,distances:[check]},{ticks:1}],save);
    assert.equal(result.passed,z===0);
    assert.equal(result.distances[0].actual,z);
    assert.equal(result.tick,z===0?4:3);
    if(z!==0)assert.equal(result.failure.missing,z===null);
  }
  await assert.rejects(inspectRoute(fixture(),[{ticks:1,distances:[{...check,max:-1}]}],save),/Invalid route distance/);
});
