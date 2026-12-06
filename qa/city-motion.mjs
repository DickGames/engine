// Runs directly in a city export or via Playwright. Keep advancing the game
// while requests are pending, including ticks with zero permitted displacement.
export async function runCity({gl=true,ahead=1,last=15,root=document.baseURI}={}){
  if(!crypto.subtle)throw Error("Open the test over HTTPS or localhost for SHA-256");
  const url=path=>new URL(path,root).href;
  const {districtWorldStream,fetchDistrictResource,planDistricts,supportedStep}=await import(url("districts/districts.mjs"));
  const gm=await import(url("game.js")),vm=await import(url("game_viewer.js"));
  await gm.default();await vm.default();
  const canvas=document.createElement("canvas");
  canvas.width=480;canvas.height=270;
  canvas.style="position:fixed;inset:0;width:100%;height:100%;z-index:9999";
  document.body.append(canvas);
  const viewer=await vm.Viewer.createSampled(canvas,gl,1);
  const game=new gm.Game(await (await fetch(url("scene.json"))).text());
  const base=url("districts/manifest.json"),world=await (await fetch(base)).json();
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const slow=world.districts[9].scene,broken=world.districts[5].scene;
  let injected=false,failures=0,cancelled=0,blocked=0,partial=0,movingWithPending=0;
  let waitingSince=null,waitMs=0,frames=0,changes=0,dir=1,started=false,previous,peak=0,errors=[];
  const intervals=[],waits={},seen=new Set();
  const stream=districtWorldStream(world,game,viewer,{
    base,limit:6,installs:3,installMs:3,retryMs:120,budget:1024*1024,
    cacheBytes:524288,baseCacheBytes:98304,
    onError:(key,e)=>{if(key===broken&&e.message==="injected outage")failures++;else errors.push(String(e))},
    async load(key,signal){
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(resolve,key===slow?3200:key.endsWith(".glb")?190:90);
        signal.addEventListener("abort",()=>{clearTimeout(timer);cancelled++;reject(signal.reason)},{once:true});
      });
      if(key===broken&&!injected){injected=true;throw Error("injected outage")}
      return fetchDistrictResource(base,key,signal,world.resources[key].bytes);
    }
  });
  const position=()=>{const [x,,z]=JSON.parse(game.frame()).entities[0].position;return [x,z]};
  const start=performance.now();
  try{
    while(performance.now()-start<240000){
      const now=await new Promise(requestAnimationFrame);
      check(!document.hidden,"Page backgrounded");
      const p=position(),id="b"+Math.floor(p[0]/2);
      if(p[0]>=2*last+1)dir=-1;
      const demand=planDistricts(world,{position:p,velocity:[3*dir,0],ahead,
        supportRadius:.32,visibleRadius:3,detailRadius:1});
      const report=stream.update(demand);
      check(!errors.length,errors.join(","));
      peak=Math.max(peak,report.reserved);
      if(!started&&!stream.canEnter(id))continue;
      check(stream.standOn(id),"Missing current district "+id);
      if(previous!==undefined&&previous!==id)changes++;
      previous=id;seen.add(id);
      if(started)intervals.push(now-started);
      started=now;
      const safe=supportedStep(world,{position:p,delta:[dir*.05,0],radius:.21,ready:report.ready});
      // Leave a small margin for the f32 character transform at a clipped edge.
      const amount=safe.fraction===1?1:Math.max(0,safe.fraction-.002);
      check(safe.covered,"Uncovered starting footprint "+p);
      if(amount&&waitingSince!==null){waitMs+=now-waitingSince;waitingSince=null}
      if(!amount){waitingSince??=now;blocked++;waits[id]=(waits[id]??0)+1}
      else if(amount<1)partial++;
      if(amount&&report.pending)movingWithPending++;
      game.step_input(1/60,dir*amount,0,false,false);
      check(game.character_on_floor("player"),"Lost floor at "+p);
      const [x]=position();
      viewer.inspection_camera(JSON.stringify({eye:[x+1,3,5],target:[x,.5,0],fov:45}));
      viewer.apply_delta(game.frame_delta(false,frames===0));
      viewer.render_current([],[],frames++/60);
      if(dir<0&&x<=1.05){
        check(failures===1&&movingWithPending>0&&seen.size===last+1&&changes===2*last,"Incomplete motion coverage "+JSON.stringify({failures,blocked,movingWithPending,changes,seen:seen.size}));
        intervals.sort((a,b)=>a-b);
        return {browser:navigator.userAgent,backend:viewer.backend(),ahead,last,frames,changes,blocked,partial,
          movingWithPending,waitMs,waits,failures,cancelled,peak,cache:report.cache,
          p50:intervals[Math.floor(intervals.length*.5)],p95:intervals[Math.floor(intervals.length*.95)],
          p99:intervals[Math.floor(intervals.length*.99)],worst:intervals.at(-1)};
      }
    }
    throw Error("City motion timed out at "+position());
  }finally{stream.dispose();game.free();viewer.free();canvas.remove()}
}
