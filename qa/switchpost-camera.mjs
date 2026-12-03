// Exercise the same interpolated frames that the browser animation loop presents.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {serveRoots} from './http.mjs';
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core');
const host=await serveRoots({game:resolve('examples/switchpost/dist')});
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,ignoreDefaultArgs:['--enable-unsafe-swiftshader']});
  for(const [renderer,backend] of [['webgpu','BrowserWebGpu'],['webgl2','Gl']]){
    const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+host.port+'/game/?renderer='+renderer);
    await page.waitForFunction(()=>window.engine||window.engineError);
    const result=await page.evaluate(()=>{
      engine.pause();
      engine.command('camera');engine.command('east');
      engine.step(1/60,{},true);
      const offsets=[[1.5,1.75,3.5],[0,.7,0]];
      let maxError=0,frames=0,id='ada';
      const previous=new Map(),distance={ada:0,lev:0};
      for(const hz of [144,120,75]){
        for(let i=0;i<hz;i++){
          if(hz===120 && i===0){engine.command('gate');engine.command('lev');engine.command('west');}
          const frame=engine.step(1/hz,{},true);
          id=frame.hud.values.selected;
          const p=frame.entities.find(entity=>entity.id===id).position;
          const last=previous.get(id);
          if(last)distance[id]+=Math.hypot(...p.map((n,k)=>n-last[k]));
          previous.set(id,p);
          for(const [j,point] of [frame.camera.eye,frame.camera.target].entries())
            for(let k=0;k<3;k++)maxError=Math.max(maxError,Math.abs(point[k]-p[k]-offsets[j][k]));
          frames++;
        }
      }
      engine.command('camera');
      const overview=engine.step(1.5/60,{},true).camera;
      return {backend:engine.backend(),frames,maxError,distance,id,overview:overview.ortho_height};
    });
    console.log(JSON.stringify(result));
    assert.equal(result.backend,backend);
    assert.equal(result.id,'lev');
    assert.ok(result.overview>6);
    assert.ok(result.distance.ada>1 && result.distance.lev>1,'both engineers must walk during the samples');
    assert.ok(result.maxError<1e-5,'camera and rendered character separated by '+result.maxError+' metres');
    await page.close();
  }
} finally {await browser?.close();host.server.close();}
