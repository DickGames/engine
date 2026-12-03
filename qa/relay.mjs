// A complete authored campaign, including a browser restart and a historical save.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm,writeFile,readFile,mkdir,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {serveRoots} from './http.mjs';
import {composeScene} from '../tools/compose.mjs';
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core');
const [project='examples/relay',out='qa/results/relay.json']=process.argv.slice(2);
const temp=await mkdtemp(join(tmpdir(),'relay-qa-'));
let server;
try {
  const copy=join(temp,'author');
  await mkdir(copy);
  for(const item of ['prefabs','scenes','scene.json'])await cp(join(project,item),join(copy,item),{recursive:true});
  const levels=['scene.json','scenes/inlet.json','scenes/ridge.json'];
  const inspect=async()=>Promise.all(levels.map(async file=>{
    const {entities}=await composeScene(copy,file);
    const relays=entities.filter(e=>e.components?.relay);
    for(const r of relays)assert.ok(entities.some(e=>e.id===r.components.bulb));
    assert.ok(entities.some(e=>e.id==='approach/jetty/deck'));
    return relays.map(r=>{
      const head=entities.find(e=>e.id===r.components.bulb);
      const hood=entities.find(e=>e.id===r.id.replace(/base$/,'hood'));
      return {scale:head.scale[1],color:hood.color};
    });
  }));
  const before=await inspect();
  const shared=join(copy,'prefabs/lantern.json');
  const model=JSON.parse(await readFile(shared)); model.entities.find(e=>e.id==='lamp').scale[1]=.66;
  await writeFile(shared,JSON.stringify(model));
  const after=await inspect();
  assert.deepEqual(after.map(l=>l.length),[1,2,3]);
  for(const [i,level] of after.entries())for(const [j,item] of level.entries()){
    assert.ok(Math.abs(before[i][j].scale-.43*.74)<1e-6);assert.ok(Math.abs(item.scale-.66*.74)<1e-6);
    assert.deepEqual(item.color,[(i===0?.76:.19),.5,.31,1]);
  }
  const host=await serveRoots({relay:join(project,'dist')});server=host.server;
  const v1=JSON.parse(await readFile(new URL('./fixtures/relay-v1.json',import.meta.url)));
  const report={sourceInstances:after.map(l=>l.length),sharedPrefabEditReached:6,backends:[]};
  await mkdir(dirname(out),{recursive:true});
  for(const expected of ['Gl','BrowserWebGpu']){
    const profile=join(temp,expected),errors=[];
    let context,page;
    async function open(){
      context=await chromium.launchPersistentContext(profile,{headless:true,
        executablePath:process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        viewport:expected==='Gl'?{width:375,height:650}:{width:960,height:640},hasTouch:expected==='Gl',isMobile:expected==='Gl',deviceScaleFactor:1,ignoreDefaultArgs:['--enable-unsafe-swiftshader']});
      page=context.pages()[0] || await context.newPage();page.on('pageerror',e=>errors.push(e.message));
      await page.goto('http://127.0.0.1:'+host.port+'/relay/?renderer='+(expected==='Gl'?'webgl2':'webgpu'));
      await page.waitForFunction(()=>window.engine||window.engineError);
      assert.equal(await page.evaluate(()=>window.engineError),undefined);
      assert.equal(await page.evaluate(()=>window.engine.backend()),expected);
    }
    const state=()=>page.evaluate(()=>window.engine.state().hud);
    async function move(x,z,n=1){
      await page.evaluate(({x,z,n})=>{
        const e=window.engine;e.pause();
        for(let i=0;i<n;i++){for(let k=0;k<9;k++)e.step(1/60,{x,z});}
        e.resume();
      },{x,z,n});
    }
    async function button(name){await page.getByRole('button',{name,exact:true}).click();}
    async function light(count){
      await button('Зажечь');await page.waitForFunction(n=>engine.state().hud.score===n,count);
    }
    async function level(n){
      await page.waitForFunction(i=>engine.state().hud.values.level===i,n);
    }
    try{
      await open();
      if(expected==='Gl'){
        const counts=await page.evaluate(()=>({shown:engine.stats().graphics.visibleInstances,authored:engine.state().entities.filter(e=>e.visible).length}));
        // The decorative sea extends beyond the camera; the finite central pier still fits portrait.
        assert.ok(counts.shown>=counts.authored-12,JSON.stringify(counts));
      }
      await button('Пауза');await page.getByRole('button',{name:'Продолжить'}).click();
      await button('Где фонарь?');
      await page.waitForFunction(()=>engine.state().hud.message.includes('Ближайший'));
      await move(1,0,2);await light(1);await move(1,0,2);
      assert.equal((await state()).status,'won');await button('Отплыть');await level(2);
      await move(1,0,2);await move(0,-1);await light(1);
      await button('Сохранить');
      await page.getByText('Маршрут сохранён',{exact:true}).waitFor();
      const checkpoint=await page.evaluate(()=>engine.state().entities.find(e=>e.id==='player').position);
      await context.close();context=null;
      await open();await level(1);await button('Загрузить');await level(2);
      assert.equal((await state()).score,1);
      assert.deepEqual(await page.evaluate(()=>engine.state().entities.find(e=>e.id==='player').position),checkpoint);
      assert.equal(await page.evaluate(()=>engine.state().entities.filter(e=>e.id.startsWith('signal-')).length),2);
      const checks=await page.evaluate(async legacy=>{
        const e=window.engine;e.pause();
        const quick=Object.keys(localStorage).find(k=>k.endsWith(':quick'));
        const saved=JSON.parse(localStorage.getItem(quick));
        const key=slot=>quick.slice(0,-5)+slot;
        if(saved.game!==legacy.game || saved.scene!==legacy.scene)throw Error('Released v1 slot no longer resolves');
        localStorage.setItem(key('legacy'),JSON.stringify(legacy));await e.load('legacy');
        if(e.state().hud.score!==1)throw Error('Legacy score');
        const snapshot=e.state();
        const rejected=[];
        for(const [slot,patch] of [['future',{version:999}],['bad',{state:{tile:[999,999],lit:[]}}],['foreign',{game:'another-game'}]]){
          localStorage.setItem(key(slot),JSON.stringify({...saved,...patch}));
          let failed=false;try{await e.load(slot);}catch{failed=true;}
          if(!failed||JSON.stringify(snapshot)!==JSON.stringify(e.state()))throw Error('Invalid load mutated game: '+slot);
          rejected.push(slot);e.deleteSave(slot);
        }
        e.save('converted');
        if(JSON.parse(localStorage.getItem(key('converted'))).version!==2)throw Error('Wrong migrated schema');
        if(JSON.parse(localStorage.getItem(key('legacy'))).version!==1)throw Error('Input slot overwritten');
        e.resume();return {version:saved.version,migratedFrom:legacy.version,rejected,slots:e.listSaves()};
      },v1);
      await move(0,1,2);await light(2);await move(0,-1);await move(1,0,2);
      assert.equal((await state()).status,'won');await button('Отплыть');await level(3);
      await move(0,-1);await light(1);await move(1,0,2);await move(0,1);await light(2);
      if(expected==='BrowserWebGpu'){
        await page.getByText('Маршрут восстановлен',{exact:true}).waitFor({state:'hidden'});
        await page.screenshot({path:join(dirname(out),'relay.png')});
      }
      await move(0,1);await move(1,0,2);await light(3);await move(0,-1,2);
      const end=await state();assert.equal(end.status,'won');assert.equal(end.score,3);
      await page.evaluate(async()=>{
        const e=window.engine;e.save('finished');await e.load('quick');
        if(e.state().hud.values.level!==2 || e.state().hud.score!==1)throw Error('Wrong quick slot');
        await e.load('finished');
        const final=e.state();
        if(final.hud.status!=='won'||final.entities.filter(obj=>obj.id.startsWith('signal-')).length!==6)throw Error('Final pennants were not reconstructed');
      });
      assert.deepEqual(errors,[]);report.backends.push({backend:expected,viewport:page.viewportSize(),completed:[1,2,3],checkpoint,...checks,restoredFinalPennants:3,final:end.message});
    } finally {await context?.close();}
  }
  await writeFile(out,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}finally{server?.close();await rm(temp,{recursive:true,force:true});}
