// Builds examples/puzzle via mauri when no dist path is passed.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeBinary} from '../tools/fixtures/mauri.mjs';
import {serveRoots} from './http.mjs';
const {chromium,devices}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core');
const puzzle=fileURLToPath(new URL('../examples/puzzle',import.meta.url));
const root=process.argv[2]||join(puzzle,'dist');
if(!process.argv[2]){
  execFileSync(nativeBinary(),['build',puzzle],{stdio:'inherit'});
}
const browser=await chromium.launch({channel:'chrome',args:['--use-angle=metal']});
const {server,port}=await serveRoots({game:root});
try {
  for(const mobile of [false,true]){
    const page=await browser.newPage(mobile?devices['iPhone 13']:{viewport:{width:960,height:540}});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:'+port+'/game/?paused');
    await page.waitForFunction(()=>window.engine||window.engineError);
    assert.equal(await page.evaluate(()=>window.engineError),undefined);
    const result=await page.evaluate(()=>{
      const game=window.engine, canvas=document.querySelector('canvas');
      const before=game.state().tick;
      const levels=['low','high','normal','auto'].map(mode=>{
        game.setQuality(mode);
        return [game.stats().qualityTier,canvas.width,canvas.height];
      });
      return {before,after:game.state().tick,levels,backend:game.backend()};
    });
    assert.equal(result.before,result.after);
    assert.deepEqual(result.levels.map(x=>x[0]),[0,4,mobile?2:3,mobile?1:3]);
    assert(result.levels[1][1]>result.levels[0][1]);
    if(mobile)assert.equal(result.backend,'Gl');
    await page.evaluate(()=>window.engine.resume());
    await page.waitForFunction(t=>window.engine.state().tick>t+5,result.after);
    await page.evaluate(()=>window.engine.dispose());
    assert.deepEqual(errors,[]);
    console.log(result);
    await page.context().close();
  }
} finally {
  await browser.close();
  server.close();
}
