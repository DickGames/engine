// Compare the same fixed tick, game, camera and resolution across real GPU backends.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {serveRoots} from './http.mjs';
const {chromium}=createRequire(new URL('../tools/package.json',import.meta.url))('playwright-core');
const [puzzle,arcade,out]=process.argv.slice(2);
if(!out)throw Error('Pass puzzle dist, arcade dist, output JSON');
const {server,port}=await serveRoots({puzzle,arcade});
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']});
const results=[];
try {
  for(const game of ['puzzle','arcade']){
    const frames=[];
    for(const backend of ['webgpu','webgl2']){
      const page=await browser.newPage({viewport:{width:960,height:540},deviceScaleFactor:1});
      try {
        await page.goto('http://127.0.0.1:'+port+'/'+game+'/?paused&renderer='+backend);
        await page.waitForFunction(()=>window.engine || window.engineError);
        const state=await page.evaluate(()=>{
          const e=window.engine;
          for(let i=0;i<90;i++)e.step(1/60,{x:i<7?1:0,interact:i===9});
          return {backend:e.backend(),tick:e.state().tick,score:e.state().hud.score};
        });
        assert.equal(state.backend,backend==='webgpu'?'BrowserWebGpu':'Gl');
        if(game==='puzzle' && backend==='webgpu')await page.screenshot({path:join(dirname(out),'puzzle-preview.png')});
        const rgba=await page.evaluate(async()=>{
          const bitmap=await createImageBitmap(await window.engine.capture());
          const c=new OffscreenCanvas(bitmap.width,bitmap.height);
          const ctx=c.getContext('2d',{willReadFrequently:true});
          ctx.drawImage(bitmap,0,0);bitmap.close();
          const data=ctx.getImageData(0,0,c.width,c.height).data;
          const chunks=[];
          for(let at=0;at<data.length;at+=8192)chunks.push(String.fromCharCode(...data.subarray(at,at+8192)));
          return btoa(chunks.join(''));
        });
        frames.push({state,pixels:Buffer.from(rgba,'base64')});
      }finally{await page.close();}
    }
    const [a,b]=frames.map(f=>f.pixels);
    assert.equal(a.length,b.length);assert.equal(a.length,960*540*4);
    const bg=p=>[p[0],p[1],p[2]];
    const foreground=(p,i,base)=>base.some((n,j)=>Math.abs(p[i+j]-n)>8);
    const [bgA,bgB]=[bg(a),bg(b)];
    let error=0,intersection=0,union=0,observed=0,large=0;
    for(let i=0;i<a.length;i+=4){
      const x=foreground(a,i,bgA),y=foreground(b,i,bgB);
      if(x||y){union++;if(x&&y)intersection++;}
      let delta=0;
      for(let j=0;j<3;j++){const d=Math.abs(a[i+j]-b[i+j]);error+=d;delta=Math.max(delta,d);}
      if(delta>16)large++;
      observed++;
    }
    assert.equal(frames[0].state.tick,frames[1].state.tick);assert.equal(frames[0].state.score,frames[1].state.score);
    assert.ok(union>observed*.02,'Expected visible geometry');
    const metrics={game,backgrounds:[bgA,bgB],states:frames.map(f=>f.state),foregroundPixels:union,maskIntersectionOverUnion:intersection/union,meanAbsoluteRgbError:error/(observed*3),fractionPixelsDifferingOver16:large/observed};
    assert.ok(metrics.maskIntersectionOverUnion>.98,JSON.stringify(metrics));
    assert.ok(metrics.meanAbsoluteRgbError<3,JSON.stringify(metrics));
    results.push(metrics);
  }
  await writeFile(out,JSON.stringify({browser:browser.version(),viewport:[960,540],method:'Matched authoritative tick on WebGPU and WebGL2. Full-image RGB error in 8-bit channels. Binary foreground differs from top-left background by >8 in any channel.',results},null,2)+'\n');
  console.log(results);
}finally{await browser.close();server.close();}
