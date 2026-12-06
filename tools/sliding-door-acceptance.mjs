// Run the exported game with real fixed ticks, render packets and Rapier geometry.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import sharp from 'sharp'
import {serve} from './project.mjs'
const [dist,out]=process.argv.slice(2)
await mkdir(out,{recursive:true})
const site=await serve(dist)
let browser
try{
 browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-webgpu']})
 const report={chrome:browser.version(),runs:[]}
 for(const renderer of ['webgl2','webgpu']){
   const page=await browser.newPage({viewport:{width:960,height:540}})
   const errors=[]
   page.on('pageerror',e=>errors.push(e.message))
   await page.goto(site.url+'/?paused&renderer='+renderer)
   await page.waitForFunction(()=>window.engine||window.engineError)
   const backend=await page.evaluate(()=>{
     if(!window.engine)throw Error(window.engineError)
     engine.setPhysicsDebug(true)
     return engine.stats().graphics.backend
   })
   assert.equal(backend,renderer==='webgl2'?'Gl':'BrowserWebGpu')
   const frames=[],shots=[]
   const advance=async(count,input={})=>{
     const samples=await page.evaluate(({count,input})=>{
       const samples=[]
       for(let i=0;i<count;i++){
         engine.step(1/60,{...input,interact:i===0&&!!input.interact})
         const frame=engine.state(),colliders=engine.physicsDebug().colliders
         const panel=frame.entities.find(e=>e.id==='panel')
         const x=colliders.find(c=>c.entity==='solid'&&c.part===0).position[0]
         const z=colliders.find(c=>c.entity==='visitor').position[2]
         samples.push({tick:frame.tick,time:panel.animation_layers[0].time,x,z})
       }
       return samples
     },{count,input})
     for(const s of samples){
       assert.ok(Math.abs(s.x-2.1*s.time)<1e-5,JSON.stringify(s))
       if(frames.length)assert.equal(s.tick,frames.at(-1).tick+1)
       frames.push(s)
     }
     return frames.at(-1)
   }
   const capture=async(label,state=frames.at(-1),debug=true)=>{
     if(debug)await page.evaluate(()=>engine.setPhysicsDebug(false))
     const png=await page.screenshot({style:'body *{visibility:hidden!important}body canvas{visibility:visible!important}'})
     if(debug)await page.evaluate(()=>engine.setPhysicsDebug(true))
     await writeFile(join(out,renderer+'-'+label+'.png'),png)
     const rgb=await sharp(png).removeAlpha().raw().toBuffer()
     let right=-1
     for(let y=130;y<390;y++)for(let x=0;x<960;x++){
       const i=(y*960+x)*3
       if(rgb[i+1]>rgb[i]+25&&rgb[i+2]>rgb[i]+25)right=Math.max(right,x)
     }
     assert.ok(right>0,'Missing panel pixels')
     // Right edge at x=1+translation, z=0. Allow perspective across panel height.
     const predicted=480+(1+state.x)*270/Math.tan(Math.PI/8)/7
     assert.ok(Math.abs(right-predicted)<8,label+' edge '+right+' expected '+predicted)
     shots.push({label,right,...state})
   }
   const closed=await advance(25,{z:-1})
   assert.ok(closed.z>0&&closed.z<.5&&closed.time===0)
   await capture('closed')
   await advance(5,{interact:true})
   await capture('half')
   assert.equal((await advance(5)).time,1)
   await capture('open')
   const inside=await advance(Math.round(closed.z*10),{z:-1})
   assert.ok(Math.abs(inside.z)<.01)
   const blocked=await advance(10,{interact:true})
   assert.ok(blocked.time>0&&blocked.time<1)
   await capture('blocked')
   assert.equal((await advance(30)).time,blocked.time)
   await capture('waiting')
   assert.equal(shots.at(-1).right,shots.at(-2).right)
   const passed=await advance(20,{z:-1})
   assert.ok(passed.z < -1.9&&passed.time===0)
   await capture('closed-again')
   assert.ok((await advance(25,{z:1})).z<0)
   // Exercise the live delta renderer between ticks without toggling overlays
   // or forcing a fresh snapshot before the screenshot.
   const between=await page.evaluate(()=>{
     engine.setPhysicsDebug(false)
     const shown=engine.step(1.5/60,{interact:true},true)
     const get=(frame,id)=>frame.entities.find(e=>e.id===id)
     return {tick:shown.tick,time:get(shown,'panel').animation_layers[0].time,
       x:get(shown,'solid').position[0],committed:get(engine.state(),'solid').position[0]}
   })
   assert.ok(Math.abs(between.time-.05)<1e-5&&Math.abs(between.x-.105)<1e-5)
   assert.ok(Math.abs(between.committed-.21)<1e-5)
   await capture('interpolated',between,false)
   assert.ok(shots.at(-1).right>shots[0].right&&shots.at(-1).right<shots[1].right)
   assert.deepEqual(errors,[])
   console.log(renderer,frames.length,shots.map(s=>[s.label,s.right]))
   report.runs.push({renderer,frames,shots})
   await page.close()
 }
 const tiles=[]
 for(const [i,label] of ['closed','open','blocked','closed-again'].entries()){
   const input=await sharp(join(out,'webgl2-'+label+'.png')).resize(384,216).png().toBuffer()
   tiles.push({input,left:i%2*384,top:Math.floor(i/2)*216})
 }
 await sharp({create:{width:768,height:432,channels:3,background:'white'}}).composite(tiles).png().toFile(join(out,'sequence.png'))
 await writeFile(join(out,'results.json'),JSON.stringify(report)+'\n')
}finally{await browser?.close();await site.stop()}
