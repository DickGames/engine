import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {serveRoots} from '../../http.mjs'
import {summarize} from '../../crowd-runner.mjs'
const require=createRequire(new URL('../../../tools/package.json',import.meta.url))
const {chromium}=require('playwright-core'),sharp=require('sharp')
const [sdk,pc,godot,out]=process.argv.slice(2)
const test=import.meta.dirname,assets=resolve(test,'../../../examples/switchpost/assets')
const model=await readFile(join(assets,'surveyor.glb'))
assert.ok(model.equals(await readFile(join(godot,'../actor.bin'))))
const gltf=JSON.parse(model.toString('utf8',20,20+model.readUInt32LE(12)))
assert.equal(gltf.skins[0].joints.length,11)
assert.equal(gltf.animations.find(a=>a.name==='Wave').channels.length,3)
await mkdir(out,{recursive:true})
const hashes={}
for(const file of [join(assets,'surveyor.glb'),join(sdk,'game_viewer_bg.wasm'),join(sdk,'game_viewer.js'),join(pc,'playcanvas.min.mjs'),join(godot,'index.wasm'),join(godot,'index.pck'),join(test,'index.html'),join(test,'grid.gd')])
 hashes[file.split('/').pop()]=createHash('sha256').update(await readFile(file)).digest('hex')
const browser=await chromium.launch({channel:'chrome',ignoreDefaultArgs:['--enable-unsafe-swiftshader']})
const {server,port}=await serveRoots({sdk,pc,godot,test,assets})
try{
 const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
 const hardware=gpu.devices.map(d=>d.deviceString)
 assert.doesNotMatch(hardware.join(),/swiftshader|llvmpipe/i)
 const report={chrome:browser.version(),hardware,hashes,samples:[]}
 const names=process.env.ONLY?[process.env.ONLY]:['engine','pc','godot']
 for(let repeat=0;repeat<Number(process.env.REPEATS||1);repeat++)for(const n of (process.env.COUNTS||'1,30,100').split(',').map(Number))
 for(const name of names.map((_,i)=>names[(i+repeat)%names.length])){
   const page=await browser.newPage({viewport:{width:960,height:540}})
   const errors=[]
   page.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,200))})
   page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,180))})
   await page.goto('http://127.0.0.1:'+port+'/'+(name==='godot'?'godot':'test')+'/?engine='+name+'&n='+n)
   await page.waitForFunction(n=>window.actors===n,n)
   const times=await page.evaluate(()=>new Promise((ok,bad)=>{
     const samples=[]
     let i=0
     function step(now){
       try{
         if(window.done===window.frame){
           if(i>=30)samples.push(now)
           if(i===150)return ok(samples)
           window.draw((i++%66)/60)
         }
         requestAnimationFrame(step)
       }catch(e){bad(String(e))}
     }
     setTimeout(()=>bad('Animation timeout'),20000)
     requestAnimationFrame(step)
   }))
   const intervals=times.slice(1).map((t,i)=>t-times[i])
   const images=[]
   for(const t of [0,.45,.7]){
     await page.evaluate(t=>window.draw(t),t)
     await page.waitForFunction(()=>window.done===window.frame)
     await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))))
     const png=await page.screenshot()
     if(!repeat)await writeFile(join(out,name+'-'+n+'-'+t+'.png'),png)
     images.push(await sharp(png).removeAlpha().raw().toBuffer())
   }
   const cols=n===1?1:Math.ceil(Math.sqrt(n*1.6)),rows=Math.ceil(n/cols)
   const scale=540/Math.max(rows*2.5,cols*2*9/16)
   const changed=images.slice(1).map((image,k)=>Array.from({length:n},(_,i)=>{
     const cx=480+(i%cols-(cols-1)/2)*2*scale,cy=270+(Math.floor(i/cols)-(rows-1)/2)*2.5*scale
     let count=0
     for(let y=Math.ceil(cy-scale);y<cy+scale;y++)for(let x=Math.ceil(cx-.95*scale);x<cx+.95*scale;x++){
       const j=3*(y*960+x)
       if(Math.max(...[0,1,2].map(c=>Math.abs(image[j+c]-images[k][j+c])))>15)count++
     }
     return count
   }))
   const minimum=changed.map(c=>Math.min(...c))
   console.log(name,n,minimum,summarize(intervals).p95)
   assert.deepEqual(errors,[])
   assert.ok(minimum.every(x=>x>=3),'Stationary actor')
   report.samples.push({name,n,repeat,minimum,interval:summarize(intervals),intervals})
   await writeFile(join(out,'runs.json'),JSON.stringify(report)+'\n')
   await page.close()
 }
}finally{await browser.close();server.close()}
