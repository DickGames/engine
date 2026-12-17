// Separate responsiveness pass, outside the animation benchmark.
import {chromium} from 'playwright-core'
import {writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const variants=['js','rust','phaser','phaser43']
const b=await chromium.launch({channel:'chrome'})
try{
  const blank=await b.newPage()
  const baseline=await blank.evaluate(async()=>{
    const r=()=>new Promise(requestAnimationFrame)
    const a=await r()
    for(let i=0;i<60;i++)await r()
    return 61000/((await r())-a)
  })
  await blank.close()
  const pages=[]
  for(const v of variants){
    const p=await b.newPage({viewport:{width:1100,height:827}})
    await p.addInitScript(()=>{
      const original=CanvasRenderingContext2D.prototype.clearRect
      window.clears=0
      CanvasRenderingContext2D.prototype.clearRect=function(...args){
        if(this.canvas.width===960)window.clears++
        return original.apply(this,args)
      }
    })
    await p.goto(new URL('dist/'+v+'/index.html',import.meta.url).href)
    await p.waitForFunction(()=>window.tide?.ready)
    pages.push(p)
  }
  const idle=()=>Promise.all(pages.map(p=>p.evaluate(()=>[tide.draws,window.clears,document.visibilityState])))
  const a=await idle()
  await new Promise(resolve=>setTimeout(resolve,30000))
  const z=await idle()
  console.log({baseline,a,z})
  assert.deepEqual(a,z)
  const data={baseline,idleStart:a,idleEnd:z,inputs:{}}
  for(const [i,p] of pages.entries()){
    await p.bringToFront()
    data.inputs[variants[i]]=await p.evaluate(async()=>{
      const r=document.querySelector('canvas').getBoundingClientRect()
      const next=()=>new Promise(requestAnimationFrame)
      const times=[]
      await next()
      for(let n=0;n<500;n++){
        // Alternating actual cell centers A1 and G2. Timestamp before dispatch.
        const x=n%2?750:480, y=n%2?319:123
        const e=new PointerEvent('pointerdown',{clientX:r.x+x*r.width/960,clientY:r.y+y*r.height/640})
        const before=tide.draws, start=performance.now()
        document.querySelector('canvas').dispatchEvent(e)
        await next()
        times.push(Math.round((performance.now()-start)*1000))
        if(tide.draws!==before+1||tide.goal!==(n%2?14:0))throw Error('input lost')
      }
      return times
    })
    console.log(variants[i],data.inputs[variants[i]].length)
    await p.close()
  }
  writeFileSync('dist/interaction.json',JSON.stringify(data))
}finally{await b.close()}
