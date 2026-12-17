import {chromium} from 'playwright-core'
import {writeFileSync} from 'node:fs'
const browser=await chromium.launch({channel:'chrome'})
const result={}
try{
  for(const v of ['js','phaser','rust','phaser43']){
    const p=await browser.newPage({viewport:{width:1100,height:827}})
    await p.goto(new URL('dist/'+v+'-replay.html',import.meta.url).href)
    await p.waitForFunction(()=>window.tide?.ready)
    result[v]=await p.evaluate(async()=>{
      const modes={}
      for(const m of [0,3,1,2]){
        const play=window.record(m), us=[]
        for(let n=0;n<90;n++){
          await new Promise(requestAnimationFrame)
          const start=performance.now()
          play(n)
          if(n>=30)us.push(Math.round((performance.now()-start)*1000))
        }
        modes[m]=us
      }
      return modes
    })
    console.log(v,'replayed')
    await p.close()
  }
  writeFileSync('dist/replay.json',JSON.stringify(result))
}finally{await browser.close()}
