import assert from "node:assert/strict";
import {preview} from "./preview.mjs";

const baseCacheBytes=Number(process.env.DISTRICT_BASE_BYTES??0);
const city=process.argv.includes("--city"),cacheBytes=Number(process.env.DISTRICT_CACHE_BYTES??0);
for(const renderer of ["webgl2","auto"]){
  const session=await preview(process.argv[2],{renderer,width:320,height:180});
  const {page}=session;
  const watchdog=setTimeout(()=>void page.close().catch(()=>{}),300000);
  try{
    const cdp=await page.context().newCDPSession(page);
    const samples=[];
    await page.exposeFunction("measure",async data=>{
      await cdp.send("HeapProfiler.collectGarbage");
      const {usedSize,backingStorageSize}=await cdp.send("Runtime.getHeapUsage");
      samples.push({...data,usedSize,backingStorageSize});
    });
    const report=await page.evaluate(async ({gl,city,cacheBytes,baseCacheBytes})=>{
      const {districtWorldStream,fetchDistrictResource}=await import("/districts/districts.mjs");
      const gm=await import("/game.js"),vm=await import("/game_viewer.js");
      const gameWasm=await gm.default(),viewerWasm=await vm.default();
      const canvas=document.createElement("canvas");
      canvas.width=320;canvas.height=180;
      canvas.style="position:fixed;inset:0;z-index:99999";
      document.body.append(canvas);
      let viewer=await vm.Viewer.createSampled(canvas,gl,1);
      const game=new gm.Game(await (await fetch("/scene.json")).text());
      const base=new URL("/districts/manifest.json",location.href);
      const world=await (await fetch(base)).json();
      const check=(ok,msg)=>{if(!ok)throw Error(msg)};
      const unique=new Set();
      let bytes=0,farFrames=0,loads=0,meshes=0,frames=0,crossings=0,peak=0,error;
      const stream=districtWorldStream(world,game,viewer,{base,cacheBytes,baseCacheBytes,installs:2,budget:512*1024,
        onError:(k,e)=>{error=k+" "+e},
        load(k,signal){
          loads++;unique.add(k);bytes+=world.resources[k].bytes;
          if(k.endsWith(".glb"))meshes++;
          return fetchDistrictResource(base,k,signal,world.resources[k].bytes);
        }});
      let cache;
      async function ready(ids,far=false){
        for(let i=0;i<1000;i++){
          const r=stream.update({support:ids,visible:ids,detail:far?[ids[0]]:ids});
          if(error)throw Error(error);
          peak=Math.max(peak,r.reserved);
          if(ids.every(id=>stream.canEnter(id))&&r.visuals.every(v=>v.level===(far&&v.id!==ids[0]?"far":"detail"))){
            cache=r.cache;
            check(r.drawCount===(city?3:2)*ids.length,"Wrong static draw count");
            check(JSON.parse(game.stats()).bodies===ids.length+1,"Wrong support count");
            return r;
          }
          await new Promise(resolve=>setTimeout(resolve,2));
        }
        throw Error("Timed out "+ids);
      }
      function step(x){
        game.step_input(1/60,x,0,false,false);
        check(game.character_on_floor("player"),"Lost floor "+frames);
        const p=JSON.parse(game.frame()).entities[0].position;
        viewer.inspection_camera(JSON.stringify({eye:[p[0]+1,3,5],target:[p[0],.5,0],fov:45}));
        viewer.apply_delta(game.frame_delta(false,frames===0));
        viewer.render_current([],[],frames++/60);
        return p[0];
      }
      let id="b0";
      await ready([id]);
      stream.standOn(id);
      let x=step(0);
      for(const dir of [1,-1,1,-1,1,-1]){
        for(let i=dir===1?1:62;i>=0&&i<64;i+=dir){
          const next="b"+i;
          if(city){
            await ready([id,next],true);
            x=step(0);
            farFrames++;
          }
          await ready([id,next]);
          if(crossings===126){
            const old=viewer;
            if(old.backend()==="Gl"){
              const ext=canvas.getContext("webgl2").getExtension("WEBGL_lose_context");
              await new Promise(resolve=>{
                canvas.addEventListener("webglcontextlost",event=>{
                  event.preventDefault();
                  setTimeout(()=>ext.restoreContext(),50);
                },{once:true});
                canvas.addEventListener("webglcontextrestored",resolve,{once:true});
                ext.loseContext();
              });
            }else{
              const device=canvas.getContext("webgpu").getConfiguration().device;
              device.destroy();
              await device.lost;
            }
            viewer=await vm.Viewer.createSampled(canvas,gl,1);
            stream.replaceViewer(viewer);
            viewer.apply_delta(game.frame_delta(false,true));
            old.free();
            check(stream.canEnter(id)&&stream.canEnter(next),"Recovery lost support");
          }
          for(let n=0;dir*(2*i+1-x)>.025&&n<80;n++)x=step(dir);
          check(Math.abs(x-(2*i+1))<.03&&stream.standOn(next),"Missed "+next);
          id=next;
          const r=await ready([id]);
          x=step(0);
          crossings++;
          if(crossings===1||crossings%16===0||i===63||i===0){
            const stats=JSON.parse(viewer.resource_stats());
            const gpu=JSON.parse(viewer.stats());
            check(gpu.visibleInstances>=3&&gpu.triangles>24,"Missing rendered geometry "+JSON.stringify(gpu));
            const models=Object.entries(stats.models);
            check(models.filter(([k])=>k.startsWith("@district/")).length===(city?3:1),"Wrong resident mesh count");
            await window.measure({crossings,meshSourceBytes:r.meshSourceBytes,visible:gpu.visibleInstances,triangles:gpu.triangles,skinBytes:gpu.skinUniformBytes,instances:gpu.instanceBufferBytes,resident:r.resident,gameBytes:gameWasm.memory.buffer.byteLength,
              viewerBytes:viewerWasm.memory.buffer.byteLength,capacity:stats.instanceCacheCpuCapacityBytes,
              modelBytes:models.reduce((n,[,m])=>n+m.vertexBytes+m.indexBytes+m.materialTextureBytes,0)});
          }
        }
      }
      stream.dispose();
      check(JSON.parse(game.stats()).bodies===1,"Leaked floor");
      check(!Object.keys(JSON.parse(viewer.resource_stats()).models).some(k=>k.startsWith("@district/")),"Leaked model");
      const backend=viewer.backend();
      viewer.free();game.free();
      return {backend,browser:navigator.userAgent,frames,crossings,loads,meshes,peak,replacedAfter:126,farFrames,bytes,unique:unique.size,cache};
    }, {gl:renderer==="webgl2",city,cacheBytes,baseCacheBytes});
    if(city){assert.equal(report.unique,137);assert.equal(report.farFrames,378)}
    else assert.equal(report.meshes,1);
    assert.equal(report.crossings,378);
    assert.deepEqual(session.errors,[]);
    console.log(JSON.stringify({...report,samples}));
  }finally{clearTimeout(watchdog);await session.stop()}
}
