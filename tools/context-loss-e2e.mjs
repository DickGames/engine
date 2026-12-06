import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {preview} from "./preview.mjs";

for(const renderer of ["webgl2","auto"]){
  const session=await preview(process.argv[2],{renderer,trace:true,width:640,height:360});
  const {page}=session;
  try{
    await page.evaluate(async()=>{
      const e=window.engine;
      e.setDistrictCacheBytes(1024*1024);
      await e.changeDistrict("jump");
      for(let i=0;i<30;i++)e.step(1/60,{});
      e.setLightmap(false);
      e.setReflections(false);
      await e.inspectCamera({eye:[6,4,8],target:[1,1,0],fov:45});
      const canvas=document.querySelector("canvas");
      window.loss=e.backend()==="Gl"?canvas.getContext("webgl2").getExtension("WEBGL_lose_context"):
        {loseContext:()=>canvas.getContext("webgpu").getConfiguration().device.destroy()};
      if(!window.loss)throw Error("Missing WEBGL_lose_context");
    });
    const state=()=>page.evaluate(()=>window.engine.state());
    const before=await state();
    const capture=()=>page.locator("canvas").first().screenshot();
    const image=await capture();
    for(let i=1;i<=3;i++){
      await page.evaluate(()=>window.loss.loseContext());
      if(renderer==="webgl2"){
        await page.waitForFunction(()=>window.engine.graphicsStatus().state==="lost",null,{timeout:5000});
        await session.step(3);
        assert.deepEqual(await state(),before);
        await page.evaluate(()=>window.loss.restoreContext());
      }
      await page.waitForFunction(i=>{const s=window.engine.graphicsStatus();return s.state==="failed"||s.restores===i},i,{timeout:15000});
      const status=await page.evaluate(()=>window.engine.graphicsStatus());
      assert.deepEqual(status,{state:"ready",restores:i,error:null,automatic:true});
      assert.deepEqual(await state(),before);
      assert.ok(await session.characterOnFloor("player"));
      assert.ok(image.equals(await capture()),"Restored canvas differs");
    }
    const cache=await page.evaluate(()=>window.engine.stats().districtCache);
    assert.equal(cache.hits,3);
    await page.evaluate(()=>{
      window.engine.setDistrictCacheBytes(0);
      const original=window.fetch;
      window.fetch=(url,opts)=>{
        if(!String(url).endsWith(".glb"))return original(url,opts);
        window.fetch=original;
        return Promise.reject(Error("deliberate model outage"));
      };
      window.loss.loseContext();
    });
    if(renderer==="webgl2"){
      await page.waitForFunction(()=>window.engine.graphicsStatus().state==="lost");
      await page.evaluate(()=>window.loss.restoreContext());
    }
    await page.waitForFunction(()=>window.engine.graphicsStatus().state==="failed");
    assert.match(await page.evaluate(()=>window.engine.graphicsStatus().error),/deliberate model outage/);
    assert.deepEqual(await state(),before);
    await page.evaluate(()=>window.engine.retryGraphics());
    assert.ok(image.equals(await capture()));
    assert.deepEqual(await state(),before);
    const expected=session.errors.findIndex(s=>s.includes("Graphics recovery failed")&&s.includes("deliberate model outage"));
    assert.ok(expected>=0);
    session.errors.splice(expected,1);
    await session.step(1);
    assert.ok((await state()).tick>before.tick);
    // Lose the device while an uncommitted district owns a pending model.
    await page.evaluate(async()=>{
      const e=window.engine;
      await e.changeDistrict("flight");
      for(let i=0;i<30;i++)e.step(1/60,{});
      const original=window.fetch;
      let started;
      const waiting=new Promise(resolve=>started=resolve);
      window.fetch=(url,opts)=>{
        if(!String(url).endsWith(".glb"))return original(url,opts);
        window.fetch=original;
        started();
        return new Promise((_,reject)=>opts.signal.addEventListener("abort",()=>reject(opts.signal.reason),{once:true}));
      };
      window.pendingDistrict=e.changeDistrict("jump").then(()=>"committed",err=>err.name);
      await waiting;
    });
    const flight=await state();
    const originalFlight=await capture();
    await page.evaluate(()=>window.loss.loseContext());
    if(renderer==="webgl2"){
      await page.waitForFunction(()=>window.engine.graphicsStatus().state==="lost");
      await page.evaluate(()=>window.loss.restoreContext());
    }
    await page.waitForFunction(()=>window.engine.graphicsStatus().restores===5);
    assert.equal(await page.evaluate(()=>window.pendingDistrict),"AbortError");
    assert.deepEqual(await state(),flight);
    assert.ok(await session.characterOnFloor("player"));
    assert.ok(originalFlight.equals(await capture()));
    await page.evaluate(()=>window.engine.changeDistrict("jump").then(()=>true));
    assert.deepEqual(session.errors,[]);
    console.log(JSON.stringify({backend:await page.evaluate(()=>window.engine.backend()),browser:await page.evaluate(()=>navigator.userAgent),tick:before.tick,
      sha256:createHash("sha256").update(image).digest("hex"),cachedRestores:3,retriedAfterOutage:true,cancelledCandidate:true,cache}));
  }finally{
    if(session.errors.length)console.error(session.errors.slice(0,3));
    await session.stop();
  }
}
