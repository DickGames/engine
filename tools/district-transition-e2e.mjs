import assert from "node:assert/strict";
import {census,growth} from "./heap-census.mjs";
import {preview} from "./preview.mjs";

export async function checkTransitions(root) {
  const trace=process.argv.includes("--trace");
  for(const renderer of ["webgl2","auto"]){
    const session=await preview(root,{renderer,trace,width:640,height:360});
    const watchdog=setTimeout(()=>void session.page.close().catch(()=>{}),480000);
    try {
      const cdp=await session.page.context().newCDPSession(session.page);
      const profile=process.argv.includes("--heap");
      const rounds=profile?240:60;
      const report=await session.page.evaluate(async()=>{
        const e=window.engine;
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
        window.runDistrictPair=async()=>{
          const pair=[];
          for(const id of ["jump","flight"]){
            await e.changeDistrict(id);
            pair.push(settle(id));
          }
          return pair;
        };
        return {backend:e.backend(),browser:navigator.userAgent};
      });
      const cacheBytes=process.argv.includes("--cache")?1024*1024:0;
      let requests=0;
      session.page.on("request",r=>{if(r.url().includes("/districts/objects/"))requests++});
      await session.page.evaluate(n=>window.engine.setDistrictCacheBytes(n),cacheBytes);
      const snapshots=[],heap=[];
      let expected;
      for(let round=1;round<=rounds;round++){
        const {result,exceptionDetails}=await cdp.send("Runtime.evaluate",{
          expression:"window.runDistrictPair()",awaitPromise:true,returnByValue:true
        });
        if(exceptionDetails)throw Error(result.description);
        expected??=result.value;
        assert.deepEqual(result.value,expected);
        if(round===1||round%10===0){
          await cdp.send("HeapProfiler.collectGarbage");
          const {usedSize,backingStorageSize}=await cdp.send("Runtime.getHeapUsage");
          heap.push({round,usedSize,backingStorageSize,...await cdp.send("Memory.getDOMCounters")});
        }
        if(profile && [40,140,240].includes(round))snapshots.push(await census(cdp));
      }
      assert.deepEqual(session.errors,[]);
      const changes=snapshots.slice(1).map((next,i)=>growth(snapshots[i],next).slice(0,20));
      const cache=await session.page.evaluate(()=>{
        const e=window.engine,before=e.stats().districtCache;
        e.setDistrictCacheBytes(1);
        const trimmed=e.stats().districtCache;
        e.setDistrictCacheBytes(0);
        return {before,trimmed};
      });
      assert.equal(cache.trimmed.bytes,0);
      if(cacheBytes){
        assert.equal(cache.before.entries,3);
        assert.equal(cache.before.hits,3*(rounds-1));
        assert.equal(cache.trimmed.evictions,3);
      }
      assert.equal(requests,cacheBytes?3:rounds*3);
      const measuredRequests=requests;
      await session.page.evaluate(async()=>{
        const e=window.engine,original=window.fetch;
        e.setDistrictCacheBytes(1024*1024);
        try{
          window.fetch=async(url,opts)=>{
            const response=await original(url,opts);
            if(!String(url).endsWith(".glb"))return response;
            const data=new Uint8Array(await response.arrayBuffer());
            data[0]^=1;
            return new Response(data);
          };
          const error=await e.changeDistrict("jump").then(()=>null,e=>e.message);
          if(!error?.includes("hash mismatch")||!e.characterOnFloor("player"))
            throw Error("Corrupt model did not preserve original support: "+error);
        }finally{window.fetch=original}
        if(e.stats().districtCache.entries!==1)throw Error("Corrupt bytes retained");
        await e.changeDistrict("jump");
        await e.changeDistrict("flight");
        const full=e.stats().districtCache;
        e.setDistrictCacheBytes(full.bytes-1);
        if(e.stats().districtCache.entries!==2)throw Error("Expected one eviction");
        // Jump JSON was least recently used. Returning needs only that file.
        const hits=e.stats().districtCache.hits;
        e.setDistrictCacheBytes(full.bytes);
        await e.changeDistrict("jump");
        if(e.stats().districtCache.hits!==hits+1)throw Error("Unexpected cache reuse");
      });
      console.log(JSON.stringify({...report,trace,rounds,expected,heap,changes,cache,measuredRequests}));
    }finally{clearTimeout(watchdog);await session.stop()}
  }
}
