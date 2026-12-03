// Play the authored game through its browser host, recording the actual NPC paths.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {serveRoots} from './http.mjs';
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core');
const [project='examples/switchpost',out='qa/results/switchpost.json']=process.argv.slice(2);
const host=await serveRoots({game:join(project,'dist')});
const runs=[];
await mkdir(dirname(out),{recursive:true});
let browser;
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']});
  for(const [renderer,expected] of [['webgl2','Gl'],['webgpu','BrowserWebGpu']]){
    const viewport=renderer==='webgl2'?{width:390,height:700}:{width:900,height:590};
    const page=await browser.newPage({viewport});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+host.port+'/game/?renderer='+renderer);
    await page.waitForFunction(()=>window.engine||window.engineError);
    assert.equal(await page.evaluate(()=>window.engineError),undefined);
    assert.equal(await page.evaluate(()=>engine.backend()),expected);
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    await page.evaluate(()=>engine.pause());
    await click('Лазурь');
    await page.evaluate(()=>engine.step(3/60,{}));
    await page.waitForFunction(()=>engine.state().entities.find(e=>e.id==='ada').animation_state==='walk');
    await click('Заслонка');
    await page.evaluate(()=>engine.step(1/60,{}));
    await page.waitForFunction(()=>engine.state().hud.values.closed);
    await click('Лев');await click('Янтарь');
    await page.evaluate(()=>engine.pause());
    // Sample individual frames inside each batch of fixed ticks.
    async function travel(target){
      const log={clearance:20,maxCrossingZ:0,mixed:false,greet:false,frames:0};
      let last;
      for(let block=0;block<72;block++){
        const result=await page.evaluate(()=>{
          const batch=[];
          for(let k=0;k<6;k++){
            const f=engine.step(1/60,{});
            batch.push({actors:['ada','lev'].map(id=>{
              const a=f.entities.find(e=>e.id===id);
              return [a.position,a.animation_state,a.animation_layers];
            }),score:f.hud.score,values:f.hud.values,status:f.hud.status});
          }
          return batch;
        });
        for(const f of result){
          last=f;log.frames++;
          const [a,b]=f.actors.map(e=>e[0]);
          log.clearance=Math.min(log.clearance,Math.hypot(a[0]-b[0],a[2]-b[2]));
          for(const [p,state,layers] of f.actors){
            if(Math.abs(p[0])<.42)log.maxCrossingZ=Math.max(log.maxCrossingZ,Math.abs(p[2]));
            assert.ok(!(Math.abs(p[0])<.40 && Math.abs(Math.abs(p[2])-1.8)<.81),'entered bench');
            if(f.values.closed && Math.abs(p[0])<.18)assert.ok(Math.abs(p[2])>.95,'entered shut gate');
            if(layers?.length>1){
              assert.ok(Math.abs(layers.reduce((s,x)=>s+x.weight,0)-1)<.0001);
              log.mixed=true;
            }
            log.greet ||=state==='wave';
          }
        }
        if(last.score>=target)break;
      }
      assert.equal(last.score,target,JSON.stringify(last));
      assert.ok(log.clearance>.43,JSON.stringify(log));
      return {...log,adaReplans:last.values.adaReplans,levReplans:last.values.levReplans};
    }
    const closed=await travel(2);
    assert.ok(closed.maxCrossingZ>2.7 && closed.adaReplans>=2 && closed.greet,JSON.stringify(closed));
    await page.evaluate(()=>{engine.command('gate');engine.command('ada');engine.command('west');engine.command('lev');engine.command('east');});
    const open=await travel(4);
    assert.ok(open.mixed && open.greet,JSON.stringify(open));
    assert.equal(await page.evaluate(()=>engine.state().hud.status),'won');
    await click('Новая смена');await page.waitForFunction(()=>engine.state().hud.score===0);
    await page.evaluate(()=>{engine.pause();for(let i=0;i<3;i++){engine.command('west');engine.step(1/60,{});}});
    assert.equal(await page.evaluate(()=>engine.state().hud.status),'lost');
    await click('Повторить');await page.waitForFunction(()=>engine.state().hud.status==='playing');
    await page.evaluate(()=>{engine.resume();});
    if(renderer==='webgpu')await page.screenshot({path:join(dirname(out),'switchpost.png')});
    // Close-up is a player action in the same game, with the same shared model.
    await page.evaluate(()=>engine.pause());
    await click('Камера');await click('Лазурь');
    await page.evaluate(()=>{for(let i=0;i<18;i++)engine.step(1/60,{});});
    assert.ok(await page.evaluate(()=>engine.state().camera.ortho_height<3));
    if(renderer==='webgpu')await page.screenshot({path:join(dirname(out),'switchpost-character.png')});
    const occupied=await page.evaluate(()=>{
      for(let i=0;i<240;i++){
        const f=engine.step(1/60,{});
        if(Math.abs(f.entities.find(e=>e.id==='ada').position[0])<.2){
          engine.command('gate');
          const next=engine.step(1/60,{});
          return !next.hud.values.closed && next.hud.message.includes('занят');
        }
      }
      return false;
    });
    assert.ok(occupied,'gate stays open while a character occupies its swept volume');
    assert.deepEqual(errors,[]);
    runs.push({backend:expected,viewport,closed,open,occupiedGateProtected:occupied,characterCamera:true,victory:true,loss:true,restart:true});
    await page.close();
  }
  await writeFile(out,JSON.stringify({game:'Двор обсерватории',runs},null,2)+'\n');
  console.log(JSON.stringify(runs));
} finally {await browser?.close();host.server.close();}
