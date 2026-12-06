import test from "node:test";
import assert from "node:assert/strict";
import {createTimeline} from "../web/diagnostics.js";

test("overlapping waits do not mask CPU stalls, bounded history retains the peak",()=>{
  let clock=10;
  const trace=createTimeline(2,()=>clock);
  const end=trace.begin("frame.decode",{resource:7});
  clock+=180;
  end();
  trace.record("fetch",0,300,{lane:"wait"});
  trace.record("simulation",300,305);
  const report=trace.report();
  assert.equal(report.dropped,1);
  assert.equal(report.longestMainSpan.resource,7);
  assert.equal(report.longestMainSpan.duration,180);
  assert.deepEqual(report.events.map(e=>e.stage),["fetch","simulation"]);
  assert.equal(report.gpuMs,null);
  trace.record("simulation",310,600);
  assert.equal(trace.report().longestMainSpan.stage,"simulation");
});

test("GPU durations stay attached to their original frame and disjoint queries are discarded",async()=>{
  const {gpuTimer}=await import("../web/diagnostics.js");
  assert.equal(gpuTimer(null),null);
  let ready=false,disjoint=false,deleted=0;
  const gl={QUERY_RESULT_AVAILABLE:1,QUERY_RESULT:2,getExtension:()=>({}),
    isContextLost:()=>false,getParameter:()=>disjoint,getQuery:()=>null,
    createQuery:()=>({}),beginQuery(){},endQuery(){},deleteQuery(){deleted++},
    getQueryParameter:(_,key)=>key===1?ready:2500000};
  const timer=gpuTimer(gl);
  timer.begin({frame:7,tick:8})();
  assert.equal(timer.report().pending,1);
  ready=true;
  assert.deepEqual(timer.report().samples,[{frame:7,tick:8,ms:2.5}]);
  timer.begin({frame:8,tick:9,district:"cafe"})();
  assert.equal(timer.report().samples.at(-1).district,"cafe");
  timer.begin({frame:9})();
  disjoint=true;
  assert.equal(timer.report().invalid,1);
  assert.equal(deleted,3);
});
