// Test the exact shipped HTML with file:// and all external access disabled.
// Keep readbacks and functional tests out of the timed benchmark.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {writeFileSync} from 'node:fs'
const browser=await chromium.launch({channel:'chrome'})
const variants=['js','rust','phaser','phaser43']
const evidence={}
try{
  for(const v of variants){
    const p=await browser.newPage({viewport:{width:1000,height:740},hasTouch:true,offline:true})
    const errors=[]
    p.on('pageerror',e=>errors.push(String(e)))
    p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url())})
    await p.addInitScript(()=>{
      let calls=0
      const draw=CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage=function(...args){
        if(this.canvas.width===960)calls++
        return draw.apply(this,args)
      }
      window.drawCalls=()=>calls
      if(location.pathname.endsWith('/js/index.html'))Object.defineProperty(window,'WebAssembly',{value:undefined})
    })
    p.setDefaultTimeout(7000)
    await p.goto(new URL('dist/'+v+'/index.html',import.meta.url).href)
    await p.waitForFunction(()=>window.tide?.ready)
    await p.screenshot({path:'dist/'+v+'-desktop.png'})
    const map=p.locator('#map')
    await map.focus()
    await p.keyboard.press('ArrowLeft')
    assert.equal(await p.evaluate(()=>tide.goal),13)
    await p.keyboard.press('Enter')
    await p.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('F2 → F2'))
    await p.click('#reset')
    await p.click('#auto')
    await p.waitForFunction(()=>tide.draws>10)
    await p.click('#auto')
    await p.click('#reset')
    for(const i of [3,1,2,0]){
      await p.selectOption('#mode',{index:i})
      await p.evaluate(()=>new Promise(requestAnimationFrame))
      assert.equal(await p.isDisabled('#go'),i===3)
    }
    await p.setViewportSize({width:390,height:844})
    await p.screenshot({path:'dist/'+v+'-mobile.png'})
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    const rect=await p.locator('canvas').boundingBox()
    const tap=(x,y)=>p.touchscreen.tap(rect.x+rect.width*(480+(x-y)*54)/960,
      rect.y+rect.height*(123+(x+y)*28)/640)
    await tap(2,0) // rock
    assert.equal(await p.evaluate(()=>tide.goal),14)
    await tap(0,0)
    assert(await p.evaluate(()=>tide.goal===0))
    await p.click('#reset')
    await p.evaluate(()=>new Promise(requestAnimationFrame))
    const calls=await p.evaluate(()=>drawCalls())
    await p.waitForTimeout(500)
    assert.equal(await p.evaluate(()=>drawCalls()),calls)
    const result=await p.evaluate(()=>{
      const ticks=[[0,0],[55,0],[120,0],[239,0],[240,0],[479,0],[555,1],[59999,2],[618,3]]
      return ticks.map(([n,m])=>{
        tide.frame(n,m)
        // Compare PNGs from the same browser instead of repeated getImageData,
        // which can switch individual canvases to software.
        const url=document.querySelector('canvas').toDataURL()
        let hash=2166136261
        for(let i=0;i<url.length;i++)hash=Math.imul(hash^url.charCodeAt(i),16777619)
        return {n,m,hash:hash>>>0}
      })
    })
    assert.deepEqual(errors,[])
    if(v!=='js')assert.deepEqual(result,evidence.js)
    evidence[v]=result
    console.log(v,'ok')
    await p.close()
  }
  writeFileSync('dist/frames.json',JSON.stringify(evidence,null,2))
}finally{await browser.close()}
