import {preview} from "./preview.mjs";
import assert from "node:assert/strict";

export async function checkSupport(root){
  const session=await preview(root,{renderer:"webgl2"});
  try{
    const report=await session.page.evaluate(async()=>{
      const {districtSupportStream,fetchDistrictResource}=await import("/districts/districts.mjs");
      const mod=await import("/game.js");
      await mod.default();
      const base=new URL("/districts/manifest.json",location.href);
      const world=await (await fetch(base)).json();
      world.districts.push({...world.districts[0],id:"alias"});
      const source=await (await fetch("/scene.json")).text();
      const game=new mod.Game(source);
      const check=(ok,msg)=>{if(!ok)throw Error(msg)};
      let delayed,release,checks=0,peak=0,errors=[];
      const stream=districtSupportStream(world,game,{base,budget:1,timeoutMs:0,
        onError:(k,e)=>errors.push(String(e)),
        async load(k,signal){
          const bytes=await fetchDistrictResource(base,k,signal,world.resources[k].bytes);
          if(k===delayed)await new Promise(resolve=>{release=resolve});
          return bytes;
        }});
      const bodies=()=>JSON.parse(game.stats()).bodies;
      const wait=()=>new Promise(r=>setTimeout(r,1));
      async function ready(id){
        for(let i=0;i<500;i++){
          stream.update([id]);
          if(errors.length)throw Error(errors.join(","));
          if(stream.canEnter(id))return;
          await wait();
        }
        throw Error("Timed out "+id);
      }
      function walk(x,n){
        for(let i=0;i<n;i++){
          game.step_input(1/60,x,0,false,false);
          check(game.character_on_floor("player"),"Lost floor at "+checks);
          checks++;
        }
      }
      await ready("b0");
      check(stream.standOn("b0"),"No initial support");
      await ready("alias");
      check(bodies()===2,"Shared page duplicated");
      stream.update([]);
      walk(0,3);
      delayed=world.districts[1].scene;
      stream.update(["b1"]);
      for(let i=0;i<500&&!release;i++)await wait();
      check(release&&!stream.standOn("b1"),"Premature entry");
      stream.update([]);
      walk(0,10);
      delayed=null;
      release();
      await wait();
      stream.update([]);
      check(bodies()===2,"Late page installed");
      let crossings=0,maxTicks=0,maxError=0;
      for(const dir of [1,-1]){
        for(let i=dir===1?1:62;i>=0&&i<64;i+=dir){
          const id="b"+i;
          await ready(id);
          peak=Math.max(peak,bodies());
          check(bodies()===3,"Expected two floors");
          const target=2*i+1;
          const position=()=>JSON.parse(game.frame()).entities.find(e=>e.id==="player").position;
          let ticks=0;
          while(dir*(target-position()[0])>.025 && ticks<80){walk(dir,1);ticks++}
          const error=Math.abs(position()[0]-target);
          check(error<=.03,"Missed district "+id+" "+position());
          maxTicks=Math.max(maxTicks,ticks);
          maxError=Math.max(maxError,error);
          check(stream.standOn(id),"Cannot commit "+id);
          stream.update([]);
          check(bodies()===2,"Old floor retained");
          walk(0,1);
          crossings++;
        }
      }
      game.replace_scene(source);
      check(!stream.canEnter("b0"),"Stale world admission");
      stream.dispose();
      check(bodies()===1,"Reset leaked bodies");
      game.free();
      return {browser:navigator.userAgent,districts:64,crossings,checks,peak,maxTicks,maxError};
    });
    assert.deepEqual(session.errors,[]);
    console.log(JSON.stringify(report));
  }finally{await session.stop()}
}
