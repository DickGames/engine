import assert from "node:assert/strict";
import {preview} from "./preview.mjs";

export async function checkTransitions(root) {
  const trace=process.argv.includes("--trace");
  for(const renderer of ["webgl2","auto"]){
    const session=await preview(root,{renderer,trace,width:640,height:360});
    const watchdog=setTimeout(()=>void session.page.close().catch(()=>{}),180000);
    try {
      const cdp=await session.page.context().newCDPSession(session.page);
      await session.page.exposeFunction("sampleHeap",async()=>{
        await cdp.send("HeapProfiler.collectGarbage");
        const {usedSize,backingStorageSize}=await cdp.send("Runtime.getHeapUsage");
        return {usedSize,backingStorageSize};
      });
      const report=await session.page.evaluate(async()=>{
        const e=window.engine, samples=[];
        function check(ok,message){if(!ok)throw Error(message)}
        function settle(id){
          for(let i=0;i<30;i++)e.step(1/60,{});
          check(e.characterOnFloor("player"),"No floor in "+id);
          check(e.state().entities.some(x=>x.id==="surveyor")===(id==="jump"),"Wrong scene "+id);
          const {loadedAssets,pendingAssets}=e.stats();
          check(!pendingAssets,"Leaked pending asset");
          const memory=e.traceReport(true);
          return {loadedAssets,bytes:memory.assets.reduce((n,a)=>n+a.knownBytes,0),
            capacity:memory.instanceCacheCpuCapacityBytes};
        }
        await e.changeDistrict("flight");
        settle("flight");
        const original=window.fetch;
        for(const suffix of [".json",".glb"]){
          let started,aborted=false;
          const waiting=new Promise(resolve=>started=resolve);
          window.fetch=(url,opts)=>{
            if(!String(url).endsWith(suffix))return original(url,opts);
            started();
            return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>{
              aborted=true;
              reject(opts.signal.reason);
            },{once:true}));
          };
          let timer;
          try{
            const obsolete=e.changeDistrict("jump").then(()=>"committed",err=>err.name);
            const timeout=new Promise((_,reject)=>timer=setTimeout(()=>reject(Error("Timeout "+suffix)),10000));
            await Promise.race([waiting,timeout]);
            check(e.characterOnFloor("player"),"Lost original support during "+suffix);
            window.fetch=original;
            await Promise.race([e.changeDistrict("flight"),timeout]);
            check(aborted && await obsolete==="AbortError","Stale transition "+suffix);
            settle("flight");
          }finally{clearTimeout(timer);window.fetch=original}
        }
        // Simulate a transport that delivers a valid body even after cancellation.
        let deliver,started;
        const waiting=new Promise(resolve=>started=resolve);
        window.fetch=async(url,opts)=>{
          if(!String(url).endsWith(".json"))return original(url,opts);
          const response=await original(url);
          return new Promise(resolve=>{deliver=()=>resolve(response);started()});
        };
        const late=e.changeDistrict("jump").then(()=>"committed",err=>err.name);
        await waiting;
        window.fetch=original;
        await e.changeDistrict("flight");
        deliver();
        check(await late==="AbortError","Late response committed");
        settle("flight");
        const heap=[];
        for(let i=0;i<60;i++){
          const pair=[];
          for(const id of ["jump","flight"]){
            await e.changeDistrict(id);
            pair.push(settle(id));
          }
          samples.push(pair);
          heap.push(await window.sampleHeap());
        }
        return {backend:e.backend(),browser:navigator.userAgent,samples,heap};
      });
      assert.deepEqual(session.errors,[]);
      for(const pair of report.samples.slice(2))assert.deepEqual(pair,report.samples[1]);
      console.log(JSON.stringify({...report,trace}));
    }finally{clearTimeout(watchdog);await session.stop()}
  }
}
