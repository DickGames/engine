// Exercise player controls through DOM events and verify the same-origin saved record.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {serveRoots} from './http.mjs';
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core');
const site=process.argv[2];
if(!site)throw Error('Pass the puzzle export directory');
const {server,port}=await serveRoots({puzzle:site});
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
try{
  const page=await browser.newPage({viewport:{width:500,height:700},hasTouch:true,isMobile:true});
  await page.goto('http://127.0.0.1:'+port+'/puzzle/');
  await page.waitForFunction(()=>window.engine);
  await page.getByRole('button',{name:'Pause game'}).tap();
  const tick=await page.evaluate(()=>window.engine.state().tick);
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(()=>window.engine.state().tick),tick);
  await page.getByRole('button',{name:'Sound on'}).tap();
  await page.getByRole('button',{name:'Resume'}).tap();
  await page.waitForFunction(t=>window.engine.state().tick>t,tick);
  await page.evaluate(()=>{
    const e=window.engine;e.pause();
    for(const [x,z] of [[-1,0],[0,-1],[0,1],[1,0],[1,0],[0,-1]]){
      e.step(1/60,{x,z});for(let i=0;i<8;i++)e.step(1/60);
    }
  });
  await page.getByRole('button',{name:'Next level'}).tap();
  await page.waitForFunction(()=>window.engine.state().hud.title==='Switchyard II');
  await page.reload();
  await page.getByRole('button',{name:'Pause game'}).tap();
  await page.getByRole('button',{name:'Sound off'}).waitFor();
  assert.match(await page.locator('.stats').innerText(),/Best 2/);
  console.log('Touch pause/resume, next level, persisted mute and score passed.');
}finally{await browser.close();server.close();}
