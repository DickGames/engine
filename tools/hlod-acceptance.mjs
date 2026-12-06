// Run with a built daylight export. Build a temporary two-model district.
import assert from "node:assert/strict";
import {cp,mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium} from "playwright-core";
import {gridModel} from "./test-model.mjs";
import {importAsset} from "./assets.mjs";
import {bakeDistricts} from "./districts.mjs";
import {serve} from "./project.mjs";
const [dist,out]=process.argv.slice(2);
const root=await mkdtemp(join(tmpdir(),"hlod-"));
let site,browser;
try{
  await cp(dist,root,{recursive:true});
  const scene=JSON.parse(await readFile(join(root,"scene.json")));
  for(let i=0;i<2;i++){
    const name="tile"+i,path=join(root,name+".gltf");
    await writeFile(path,JSON.stringify(gridModel(4+i)));
    await importAsset(root,path,name,{saveReceipt:false});
    scene.entities.push({id:name,shape:"mesh",asset:"assets/"+name+".glb",
      components:{hlod:true},position:[.4+i*1.4,.18,2],scale:[1.2,1.2,1.2],
      rotation:[0,Math.sin(.2*i),0,Math.cos(.2*i)],color:[1,.1,.1,1]});
  }
  await writeFile(join(root,"scene.json"),JSON.stringify(scene));
  await writeFile(join(root,"districts.json"),JSON.stringify({version:1,id:"town",revision:1,start:"cafe",
    autoHlod:{cellSize:10,distance:3},districts:[{id:"cafe",scene:"scene.json",bounds:[-5,-5,5,5],entry:[0,0,0]}]}));
  await bakeDistricts(root,root,["scene.json"]);
  const d=JSON.parse(await readFile(join(root,"districts/manifest.json"))).districts[0];
  assert.equal(d.groups?.length,1);
  assert.equal(d.groups[0].after,1);
  site=await serve(root);
  browser=await chromium.launch({channel:"chrome",args:["--enable-unsafe-webgpu","--enable-unsafe-swiftshader"]});
  const results=[];
  for(const renderer of ["webgl2","webgpu"]){
    const page=await browser.newPage({viewport:{width:800,height:600}});
    await page.goto(site.url+"/?paused&trace=1&renderer="+renderer);
    await page.waitForFunction(()=>window.engine||window.engineError);
    await page.evaluate(()=>engine.changeDistrict("cafe"));
    const stats=()=>page.evaluate(()=>engine.stats());
    const far=await stats();
    assert.equal(far.activeGroups,1);
    assert.equal(far.loadedAssets,1);
    assert.equal(far.graphics.backend,renderer==="webgl2"?"Gl":"BrowserWebGpu");
    const owners=await page.evaluate(()=>engine.traceReport(true).assets.find(a=>!a.builtin).owners);
    assert.deepEqual(owners,["tile0","tile1"]);
    const capture=async()=>{
      await page.evaluate(async()=>{for(let i=0;i<50;i++)engine.step(1/60,{})});
      return page.screenshot({style:"body * {visibility:hidden!important} body canvas {visibility:visible!important}"});
    };
    const grouped=await capture();
    if(process.env.HLOD_CAPTURE)await writeFile(join(process.env.HLOD_CAPTURE,renderer+".png"),grouped);
    let release;
    const gate=new Promise(r=>release=r);
    await page.route("**/"+d.detail[0],async route=>{await gate;await route.continue()});
    await page.evaluate(()=>engine.setLodMode("full"));
    assert.equal((await stats()).activeGroups,1);
    release();
    await page.waitForFunction(()=>engine.stats().pendingAssets===0&&engine.stats().activeGroups===0);
    const full=await stats();
    assert.equal(full.loadedAssets,2);
    assert.ok(far.graphics.drawCalls<full.graphics.drawCalls);
    assert.equal(far.graphics.triangles,full.graphics.triangles);
    const individual=await capture();
    const diff=await page.evaluate(async images=>{
      const canvas=document.createElement("canvas");canvas.width=800;canvas.height=600;
      const ctx=canvas.getContext("2d",{willReadFrequently:true}),pixels=[];
      for(const src of images){
        const img=new Image();img.src=src;await img.decode();
        ctx.drawImage(img,0,0);pixels.push(ctx.getImageData(0,0,800,600).data);
      }
      let sum=0,red=0;
      for(let i=0;i<pixels[0].length;i+=4){
        if(pixels[0][i]>pixels[0][i+1]*1.5&&pixels[0][i]>80)red++;
        for(let j=0;j<3;j++)sum+=Math.abs(pixels[0][i+j]-pixels[1][i+j]);
      }
      return {red,mean:sum/(800*600*3)};
    },[grouped,individual].map(b=>"data:image/png;base64,"+b.toString("base64")));
    assert.ok(diff.red>500&&diff.mean<.5,JSON.stringify(diff));
    await page.evaluate(()=>engine.setLodMode("auto"));
    await page.waitForFunction(()=>engine.stats().activeGroups===1);
    await page.evaluate(()=>engine.inspectCamera({eye:[.4,1,2],target:[.4,0,1],fov:48}));
    assert.equal((await stats()).activeGroups,0);
    await page.evaluate(()=>engine.inspectCamera(null));
    assert.equal((await stats()).activeGroups,1);
    results.push({backend:await page.evaluate(()=>engine.backend()),diff,far:far.graphics,full:full.graphics});
    // Start from a fresh runtime with a damaged proxy. Both sources must load.
    await page.unrouteAll();
    await page.route("**/"+d.groups[0].asset,route=>route.fulfill({body:"broken"}));
    await page.reload();
    await page.waitForFunction(()=>window.engine||window.engineError);
    await page.evaluate(()=>engine.changeDistrict("cafe"));
    const fallback=await stats();
    assert.equal(fallback.activeGroups,0);
    assert.equal(fallback.loadedAssets,2);
    await page.close();
  }
  await writeFile(out,JSON.stringify(results,null,2)+"\n");
}finally{await browser?.close();await site?.stop();await rm(root,{recursive:true,force:true});}
